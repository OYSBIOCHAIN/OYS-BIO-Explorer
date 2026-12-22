// OysBio Chat on the explorer server (lib/chat.js) against a real EVM (anvil) with the real contract (contracts/src/OysBioChat.sol),
// and messages locked by the app's own code (web/src/lib/chat-crypto.js). ANVIL names the program when it is not on the path;
// without anvil the test is skipped. Keys of tests only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import * as cc from '../web/src/lib/chat-crypto.js';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const { encodeFunctionData, parseAbi } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { createChat, ENVELOPE, KEY_BYTES, BATCH_LIMIT, TX_DATA_MAX, netOf } = require('../lib/chat.js');
// the build of the contract is beside the explorer in the main repository; without it (the explorer's own repository) the tests are skipped like without anvil
const ART_FILE = path.join(import.meta.dirname, '..', '..', 'contracts', 'artifacts', 'OysBioChat.json');
const ART = fs.existsSync(ART_FILE) ? JSON.parse(fs.readFileSync(ART_FILE, 'utf8')) : null;
const ABI = parseAbi(['function setKey(bytes)', 'function send(address,bytes) payable', 'function post(bytes32,bytes)', 'function postMany(bytes32[],bytes[])']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const SECRETS = { alice: '0x' + '11'.repeat(32), bob: '0x' + '22'.repeat(32), carol: '0x' + '33'.repeat(32), relay: '0x' + '44'.repeat(32) };
const ACC = Object.fromEntries(Object.entries(SECRETS).map(([k, v]) => [k, privateKeyToAccount(v)]));
const A = (who) => ACC[who].address.toLowerCase();

function personalSign(who, text) {
  const m = new TextEncoder().encode(text);
  const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
  const s = secp256k1.sign(h, SECRETS[who].slice(2));
  return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
}

let anvil = null;
let url;
let id = 0;
async function rpc(method, params = []) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
}
async function sendTx(who, { to, data, value = 0n }) {
  const acc = ACC[who];
  const nonce = Number(BigInt(await rpc('eth_getTransactionCount', [acc.address, 'pending'])));
  const raw = await acc.signTransaction({ chainId: 31337, type: 'eip1559', to, data, value, gas: 3_000_000n, nonce, maxFeePerGas: 10n ** 10n, maxPriorityFeePerGas: 10n ** 9n });
  return rpc('eth_sendRawTransaction', [raw]);
}
async function mined(hash) {
  for (;;) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await sleep(50); }
}

let chatAddr, deployBlock, chat;
const httpError = (status, message) => Object.assign(new Error(message), { status });
const hits = new Map();
const rateLimit = (req, bucket, max) => { const k = bucket + req.ip; const n = (hits.get(k) || 0) + 1; hits.set(k, n); if (n > max) throw httpError(429, 'Too many requests.'); };
const params = (o) => new URLSearchParams(o);

test.before(async () => {
  if (!ART) return;
  const port = await freePort();
  url = `http://127.0.0.1:${port}`;
  const prog = process.env.ANVIL || 'anvil';
  anvil = spawn(prog, ['--port', String(port), '--hardfork', 'paris', '--silent'], { stdio: 'ignore' });
  let gone = null;
  anvil.on('error', (e) => { gone = e; });
  for (let i = 0; ; i++) { if (gone) break; try { await rpc('eth_chainId'); break; } catch (e) { if (i > 100) throw e; await sleep(100); } }
  if (gone) { anvil = null; return; }
  for (const who of Object.keys(ACC)) await rpc('anvil_setBalance', [ACC[who].address, '0x' + (10n ** 22n).toString(16)]);
  const hash = await rpc('eth_sendTransaction', [{ from: ACC.alice.address, data: ART.bytecode, gas: '0x2dc6c0' }]).catch(async () => {
    const nonce = Number(BigInt(await rpc('eth_getTransactionCount', [ACC.alice.address, 'pending'])));
    return rpc('eth_sendRawTransaction', [await ACC.alice.signTransaction({ chainId: 31337, type: 'eip1559', data: ART.bytecode, gas: 3_000_000n, nonce, maxFeePerGas: 10n ** 10n, maxPriorityFeePerGas: 10n ** 9n })]);
  });
  const r = await mined(hash);
  chatAddr = r.contractAddress.toLowerCase();
  deployBlock = Number(BigInt(r.blockNumber));
  chat = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock, version: '1.0.0' } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
});
test.after(() => { if (anvil) anvil.kill('SIGKILL'); });

const keysOf = (who) => cc.keysFrom(personalSign(who, cc.keyText(A(who))));
const call = (to, fn, args, value) => ({ to, data: encodeFunctionData({ abi: ABI, functionName: fn, args }), value });

test('info, keys and their history', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const info = await chat.apiInfo();
  assert.equal(info.available, true);
  assert.equal(info.address, chatAddr);
  assert.equal(info.envelope, ENVELOPE);
  assert.equal(info.relay.on, true);
  assert.equal((await chat.get('/key', params({ addr: A('alice') }))).key, null);
  const old = '0x' + '01'.repeat(40);
  await mined(await sendTx('alice', call(chatAddr, 'setKey', [old])));
  const k = keysOf('alice');
  await mined(await sendTx('alice', call(chatAddr, 'setKey', [k.bundleHex])));
  const got = await chat.get('/key', params({ addr: A('alice'), all: '1' }));
  assert.equal(got.key, k.bundleHex);
  assert.equal(got.valid, true);
  assert.deepEqual(got.keys.map((x) => x.key), [k.bundleHex, old]);
  await mined(await sendTx('bob', call(chatAddr, 'setKey', [keysOf('bob').bundleHex])));
  assert.equal((await chat.get('/key', params({ addr: A('bob') }))).key, keysOf('bob').bundleHex);
  await assert.rejects(chat.get('/key', params({ addr: 'nope' })), /Give an address/);
});

test('messages to and from an address, newest first, also several in one block, with coins', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const ka = keysOf('alice'), kb = keysOf('bob');
  const msg = (text) => cc.toHex(cc.seal({ me: ka, from: A('alice'), to: A('bob'), toBundle: kb.bundleHex, text }));
  await mined(await sendTx('alice', call(chatAddr, 'send', [A('bob'), msg('one')])));
  // two in one block
  await rpc('evm_setAutomine', [false]);
  const h2 = await sendTx('alice', call(chatAddr, 'send', [A('bob'), msg('two')]));
  const h3 = await sendTx('alice', call(chatAddr, 'send', [A('bob'), msg('three')], 5n * 10n ** 18n));
  await rpc('evm_mine', []);
  await rpc('evm_setAutomine', [true]);
  const r2 = await mined(h2), r3 = await mined(h3);
  assert.equal(r2.blockNumber, r3.blockNumber);
  await mined(await sendTx('bob', call(chatAddr, 'send', [A('alice'), cc.toHex(cc.seal({ me: kb, from: A('bob'), to: A('alice'), toBundle: ka.bundleHex, text: 'answer' }))])));

  const inbox = await chat.get('/messages', params({ addr: A('bob'), dir: 'in' }));
  assert.deepEqual(inbox.messages.map((m) => cc.open(m.data, kb).body.m), ['three', 'two', 'one']);
  assert.equal(inbox.messages[0].value, (5n * 10n ** 18n).toString());
  assert.equal(inbox.next, 0);
  for (const m of inbox.messages) assert.equal(cc.checkFrom(cc.open(m.data, kb), { onChain: m, me: A('bob'), senderKeys: [ka.bundleHex] }), 'ok');
  const sent = await chat.get('/messages', params({ addr: A('alice'), dir: 'out' }));
  assert.deepEqual(sent.messages.map((m) => cc.open(m.data, ka).body.m), ['three', 'two', 'one']);
  const aliceIn = await chat.get('/messages', params({ addr: A('alice'), dir: 'in' }));
  assert.deepEqual(aliceIn.messages.map((m) => cc.open(m.data, ka).body.m), ['answer']);
  // carol reads nothing of it
  const kc = keysOf('carol');
  assert.ok(inbox.messages.every((m) => cc.open(m.data, kc) === null));
  // paging: starting from an older block gives only what is older
  const older = await chat.get('/messages', params({ addr: A('bob'), dir: 'in', before: String(Number(BigInt(r2.blockNumber)) - 1) }));
  assert.deepEqual(older.messages.map((m) => cc.open(m.data, kb).body.m), ['one']);
});

test('the relay puts sealed messages on the chain in batches; only their receiver and sender find them', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const ka = keysOf('alice'), kb = keysOf('bob'), kc = keysOf('carol');
  const ids = [];
  for (const [from, to, me, toK, text] of [['alice', 'bob', ka, kb, 'secret one'], ['bob', 'alice', kb, ka, 'secret two'], ['alice', 'bob', ka, kb, 'secret three']]) {
    const data = cc.toHex(cc.seal({ me, from: A(from), to: A(to), toBundle: toK.bundleHex, text }));
    ids.push((await chat.apiRelay({ ip: '1', body: { data } })).id);
  }
  assert.equal((await chat.get('/relay', params({ id: ids[0] }))).state, 'queued');
  await chat._test.flush();
  const st = await chat.get('/relay', params({ id: ids[2] }));
  assert.equal(st.state, 'done');
  assert.match(st.tx, /^0x[0-9a-f]{64}$/);
  const tx = await rpc('eth_getTransactionByHash', [st.tx]);
  assert.equal(tx.from.toLowerCase(), A('relay'));
  const sealed = await chat.get('/sealed', params({}));
  assert.equal(sealed.messages.length, 3);
  assert.ok(sealed.messages.every((m) => m.tx === st.tx));
  const forBob = sealed.messages.map((m) => cc.open(m.data, kb)).filter(Boolean).map((o) => o.body.m).sort();
  assert.deepEqual(forBob, ['secret one', 'secret three', 'secret two']);
  assert.ok(sealed.messages.every((m) => cc.open(m.data, kc) === null));
  // nothing in the chain names alice or bob
  const receipt = await rpc('eth_getTransactionReceipt', [st.tx]);
  const all = JSON.stringify(receipt).toLowerCase() + tx.input.toLowerCase();
  assert.ok(!all.includes(A('alice').slice(2)) && !all.includes(A('bob').slice(2)));
});

test('the relay takes only sealed messages of the one size, within its limits', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const good = cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'x' }));
  await assert.rejects(chat.apiRelay({ ip: '2', body: { data: good.slice(0, -2) } }), /not a sealed/);
  await assert.rejects(chat.apiRelay({ ip: '2', body: { data: '0x03' + good.slice(4) } }), /not a sealed/);
  await assert.rejects(chat.apiRelay({ ip: '2', body: { data: good.slice(0, -2) + 'zz' } }), /not a sealed/);
  await assert.rejects(chat.apiRelay({ ip: '2', body: {} }), /not a sealed/);
  assert.equal(KEY_BYTES, cc.KEY_BYTES);
  assert.equal(ENVELOPE, cc.ENVELOPE);
  await assert.rejects(chat.get('/relay', params({ id: 'f'.repeat(32) })), /Unknown/);
  const fresh = () => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'x' }));
  for (let i = 0; i < 60; i++) await chat.apiRelay({ ip: '3', body: { data: fresh() } });
  await assert.rejects(chat.apiRelay({ ip: '3', body: { data: fresh() } }), /Too many/);
  chat._test.queue.length = 0;
});

// final audit 21 Dec 2026, M1: a geth node takes no transaction above 128 KiB
test('a full relay batch stays under the size a node takes, and a batch that is too large goes in halves', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const kb = keysOf('bob');
  const envs = Array.from({ length: BATCH_LIMIT }, (_, i) => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: kb.bundleHex, text: 'm' + i })));
  const data = encodeFunctionData({ abi: ABI, functionName: 'postMany', args: [envs.map(() => '0x' + 'ab'.repeat(32)), envs] });
  assert.ok((data.length - 2) / 2 <= TX_DATA_MAX, `call data ${(data.length - 2) / 2}`);
  const raw = await ACC.relay.signTransaction({ type: 'eip1559', chainId: 69797, nonce: 123456, to: chatAddr, value: 0n, data, gas: 30_000_000n, maxFeePerGas: 10n ** 12n, maxPriorityFeePerGas: 10n ** 12n });
  assert.ok((raw.length - 2) / 2 < 131072, `signed ${(raw.length - 2) / 2} bytes`);
  // a node that refuses large transactions (as geth does with "oversized data"): the batch is sent in halves, nothing fails
  let refused = 0;
  const strict = async (method, p) => {
    if (method === 'eth_sendRawTransaction' && (p[0].length - 2) / 2 > 3 * 4600) { refused++; throw new Error('oversized data'); }
    return rpc(method, p);
  };
  const c2 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc: strict,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_BATCH_MAX: '4' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await c2.apiRelay({ ip: 'h' + i, body: { data: envs[i] } })).id);
  for (let i = 0; i < 4 && c2._test.queue.length; i++) await c2._test.flush();
  assert.equal(refused, 1);
  for (const id of ids) assert.equal((await c2.get('/relay', params({ id }))).state, 'done');
});

// final audit 21 Dec 2026, M2: the relay does not post a copy of a message for free
test('the relay refuses an envelope it carries or carried in the last 24 hours', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const data = cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'once' }));
  await chat.apiRelay({ ip: 'c1', body: { data } });
  await assert.rejects(chat.apiRelay({ ip: 'c2', body: { data } }), (e) => e.status === 409 && /on its way or on the chain/.test(e.message));
  await chat._test.flush();
  await assert.rejects(chat.apiRelay({ ip: 'c3', body: { data: data.toUpperCase().replace('0X', '0x') } }), (e) => e.status === 409);
});

// final audit 21 Dec 2026, M3: anyone can post to the contract for a few wei
test('the sealed list holds only envelopes of the one size that a relay put on the chain', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const before = (await chat.get('/sealed', params({}))).messages.length;
  const lookalike = '0x0102' + 'cd'.repeat(ENVELOPE - 2);
  await mined(await sendTx('carol', call(chatAddr, 'post', ['0x' + '01'.repeat(32), lookalike])));
  await mined(await sendTx('carol', call(chatAddr, 'post', ['0x' + '02'.repeat(32), '0x' + 'ee'.repeat(8192)])));
  const listed = await chat.get('/sealed', params({}));
  assert.equal(listed.messages.length, before, 'nothing of carol');
  assert.ok(listed.messages.every((m) => m.data.length === 2 + ENVELOPE * 2));
  // another relay of the network, named in CHAT_RELAY_ADDRESSES: its envelopes count, junk of another size never does
  const c3 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_RELAY_ADDRESSES: ` ${ACC.carol.address}, nope ` })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const both = await c3.get('/sealed', params({}));
  assert.equal(both.messages.length, before + 1);
  assert.equal(both.messages[0].data, lookalike);
});

// final audit 21 Dec 2026, L3
test('a few addresses of one network cannot use up the relay for everybody', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  assert.equal(netOf('203.0.113.77'), '203.0.113.0/24');
  assert.equal(netOf('2001:db8:aa:bb::/64'), '2001:db8:aa::/48');
  assert.equal(netOf('?'), '?');
  let who = '198.51.100.1';
  const c4 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_RELAY_PER_NET: '3' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
    clientKey: () => who,
  });
  const env = () => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'n' }));
  for (let i = 1; i <= 3; i++) { who = '198.51.100.' + i; await c4.apiRelay({ ip: 'n' + i, body: { data: env() } }); }
  who = '198.51.100.9';
  await assert.rejects(c4.apiRelay({ ip: 'n9', body: { data: env() } }), (e) => e.status === 429 && /busy/.test(e.message));
  who = '192.0.2.1';
  await c4.apiRelay({ ip: 'n10', body: { data: env() } });
  assert.equal((await c4.apiInfo()).chainId, 31337);
});

// internal review 21 Dec 2026: a copy handed in while its batch waits for a block, and a batch that is not mined in time
test('the relay refuses a copy while its batch waits for a block, and sends a slow batch only once', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  let hold = false, sends = 0;
  const slow = async (method, p) => {
    if (method === 'eth_sendRawTransaction') sends++;
    if (method === 'eth_getTransactionReceipt' && hold) return null;
    return rpc(method, p);
  };
  const c5 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc: slow,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_MINED_SECONDS: '2' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const env = (text) => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text }));
  const x = env('slow one'), y = env('slow two');
  // the batch is on its way (state sent): the same envelope is refused
  const { id } = await c5.apiRelay({ ip: 's1', body: { data: x } });
  const going = c5._test.flush();
  for (let i = 0; i < 100 && (await c5.get('/relay', params({ id }))).state !== 'sent'; i++) await sleep(20);
  await assert.rejects(c5.apiRelay({ ip: 's2', body: { data: x } }), (e) => e.status === 409);
  await going;
  assert.equal((await c5.get('/relay', params({ id }))).state, 'done');
  // a batch whose block is not seen in time waits: no second transaction, the copy still refused, the next message waits behind it
  hold = true;
  const second = (await c5.apiRelay({ ip: 's3', body: { data: y } })).id;
  await c5._test.flush();
  assert.ok(c5._test.state().waiting, 'the slow batch is kept');
  assert.equal((await c5.get('/relay', params({ id: second }))).state, 'sent');
  await assert.rejects(c5.apiRelay({ ip: 's4', body: { data: y } }), (e) => e.status === 409);
  const before = sends;
  await c5._test.flush();
  assert.equal(sends, before, 'nothing sent while its fate is open');
  hold = false;
  await c5._test.flush();
  const st = await c5.get('/relay', params({ id: second }));
  assert.equal(st.state, 'done');
  assert.equal(sends, before, 'the slow batch was not sent again');
  const listed = (await c5.get('/sealed', params({}))).messages.filter((m) => m.data === y.toLowerCase());
  assert.equal(listed.length, 1);
  assert.equal(c5._test.state().flying, 0);
});

// internal review 21 Dec 2026 (second reading): a batch whose sending lost its answer, and one that left the relay's node and was
// mined elsewhere, may each be signed again only with the same nonce
test('a batch sent without an answer, or gone from the node, goes on the chain once: every signing of it has one nonce', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const { parseTransaction } = require('viem');
  const nonces = [];
  let lose = false, hide = null;
  const flaky = async (method, p) => {
    if (method === 'eth_sendRawTransaction') {
      nonces.push(parseTransaction(p[0]).nonce);
      if (lose) { lose = false; await rpc(method, p); throw new Error('fetch failed'); } // the node took it; its answer was lost
    }
    if (hide && (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash')) return null; // mined elsewhere, unseen here
    if (hide && method === 'eth_getTransactionCount' && p[1] === 'latest') return hide;
    return rpc(method, p);
  };
  const c7 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc: flaky,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_MINED_SECONDS: '2', CHAT_RESEND_SECONDS: '1' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const env = (text) => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text }));
  const onChain = async (d) => (await c7.get('/sealed', params({}))).messages.filter((m) => m.data === d.toLowerCase()).length;
  // the answer to the sending is lost: the batch waits for its fate instead of going again with the next nonce
  const x = env('no answer');
  const a = (await c7.apiRelay({ ip: 'f1', body: { data: x } })).id;
  lose = true;
  await c7._test.flush();
  assert.ok(c7._test.state().waiting, 'kept while its fate is open');
  assert.equal((await c7.get('/relay', params({ id: a }))).state, 'sent');
  await c7._test.flush();
  assert.equal((await c7.get('/relay', params({ id: a }))).state, 'done');
  assert.equal(nonces.length, 1, 'signed and sent once');
  assert.equal(await onChain(x), 1);
  // mined, but this node does not see it and has lost it: signed again with the same nonce only, at most once a second here
  const before = Number(BigInt(await rpc('eth_getTransactionCount', [ACC.relay.address, 'latest'])));
  hide = '0x' + before.toString(16);
  const y = env('gone from the node');
  const b = (await c7.apiRelay({ ip: 'f2', body: { data: y } })).id;
  await c7._test.flush();
  assert.equal(c7._test.state().nonce, before);
  await c7._test.flush();
  assert.equal(c7._test.state().signed, 2, 'signed again');
  await c7._test.flush();
  assert.equal(c7._test.state().signed, 2, 'not again within the minute (a second here)');
  assert.deepEqual(nonces.slice(1).map(Number), [before, before], 'both signings with one nonce');
  hide = null;
  await c7._test.flush();
  assert.equal((await c7.get('/relay', params({ id: b }))).state, 'done');
  assert.equal(c7._test.state().waiting, null);
  assert.equal(await onChain(y), 1, 'on the chain once');
  assert.equal(c7._test.state().flying, 0);
});

test('above its price limit the relay waits instead of paying, and the last part of the hour stays open for quiet networks', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  let price = null, who = '198.51.100.1';
  const pricey = async (method, p) => (method === 'eth_gasPrice' && price ? price : rpc(method, p));
  const c6 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc: pricey,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_RELAY_PER_HOUR: '8', CHAT_RELAY_PER_NET: '4' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
    clientKey: () => who,
  });
  const env = () => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'p' }));
  const w = () => { const d = env(); return { data: d, pow: work(d) }; };
  const { id } = await c6.apiRelay({ ip: 'p1', body: w()  });
  price = '0x' + (20n * 10n ** 9n).toString(16); // 20 gwei, above the limit of 10 gwei
  await c6._test.flush();
  assert.equal((await c6.get('/relay', params({ id }))).state, 'queued');
  assert.equal(c6._test.queue.length, 1);
  price = null;
  await c6._test.flush();
  assert.equal((await c6.get('/relay', params({ id }))).state, 'done');
  // 8 an hour, 4 a network: one network sends its 4, another 1 more (6 of 8); the last 2 are for networks that sent nothing yet
  for (let i = 2; i <= 4; i++) await c6.apiRelay({ ip: 'p' + i, body: w()  });
  who = '203.0.113.5';
  await c6.apiRelay({ ip: 'q1', body: w()  });
  await c6.apiRelay({ ip: 'q2', body: w()  });
  await assert.rejects(c6.apiRelay({ ip: 'q3', body: w()  }), (e) => e.status === 429);
  who = '192.0.2.44';
  await c6.apiRelay({ ip: 'r1', body: w()  });
  who = '192.0.2.200';
  await assert.rejects(c6.apiRelay({ ip: 'r2', body: w()  }), (e) => e.status === 429, 'the network 192.0.2.0/24 sent one already');
  who = '198.18.0.1';
  await c6.apiRelay({ ip: 'r3', body: w()  });
  who = '198.18.9.1';
  await assert.rejects(c6.apiRelay({ ip: 'r4', body: w()  }), (e) => e.status === 429, 'the hour is full');
  c6._test.queue.length = 0;
});

// OYS-791: a small proof of work per relayed message
function work(hex, bits = 16) {
  for (let i = 0; ; i++) {
    const n = i.toString(36);
    const d = createHash('sha256').update(hex.toLowerCase() + ':' + n).digest();
    let z = 0;
    for (const x of d) { if (x === 0) { z += 8; continue; } z += Math.clz32(x) - 24; break; }
    if (z >= bits) return n;
  }
}

test('the relay checks the small proof of work; messages without it only use the first half of the hour', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  const mk = (extra) => createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_RELAY_PER_HOUR: '4', CHAT_RELAY_PER_NET: '100', CHAT_RELAY_PER_IP: '100', ...extra })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const env = () => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'w' }));
  const c = mk({});
  assert.equal((await c.apiInfo()).relay.powBits, 16);
  const d1 = env();
  await assert.rejects(c.apiRelay({ ip: 'w1', body: { data: d1, pow: 'zzzz' } }), /proof of work/);
  await c.apiRelay({ ip: 'w1', body: { data: d1, pow: work(d1) } });
  await c.apiRelay({ ip: 'w2', body: { data: env() } }); // old page, grace window
  await assert.rejects(c.apiRelay({ ip: 'w4', body: { data: env() } }), (e) => e.status === 429, 'no work: only the first half of the hour');
  const d2 = env();
  await c.apiRelay({ ip: 'w5', body: { data: d2, pow: work(d2) } }); // with work there is still room
  c._test.queue.length = 0;
  const c2 = mk({ CHAT_POW_REQUIRED: '1' });
  await assert.rejects(c2.apiRelay({ ip: 'x1', body: { data: env() } }), /out of date/);
  c2._test.queue.length = 0;
});

// groups (22 Dec 2026): several sealed messages in one request, one proof of work over all of them
test('relay-many: several sealed messages at once, within their own limits, sent again without harm', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  let who = '198.51.100.1';
  const c8 = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_BATCH_MAX: '4', CHAT_POW_BITS: '8', CHAT_MANY_PER_IP: '6', CHAT_MANY_PER_NET: '20' })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
    clientKey: () => who,
  });
  const many = (await c8.apiInfo()).relay.many;
  assert.deepEqual(many, { max: BATCH_LIMIT, powBits: 8, powPerCount: 'log2' });
  // the work grows with the count (review 22 Dec 2026, GC6): 8 bits for one, 8 + ceil(log2(n)) for n, never less per message
  const bitsFor = (n) => many.powBits + Math.ceil(Math.log2(n));
  assert.deepEqual([1, 2, 5, 24].map(bitsFor), [8, 9, 11, 13]);
  const env = () => cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'g' }));
  const body = (data, pow) => ({ data, pow: pow === undefined ? work(data.map((d) => d.toLowerCase()).join(''), bitsFor(data.length)) : pow });
  // a nonce with exactly the bits of one message (8 to 10 zero bits) does not carry five
  const zeros = (hex, n) => { const d = createHash('sha256').update(hex + ':' + n).digest(); let z = 0; for (const x of d) { if (x === 0) { z += 8; continue; } z += Math.clz32(x) - 24; break; } return z; };
  const weak = (data) => { const hex = data.map((d) => d.toLowerCase()).join(''); for (let i = 0; ; i++) { const n = i.toString(36); const z = zeros(hex, n); if (z >= 8 && z < bitsFor(data.length)) return n; } };
  let ip = 0;
  const ask = (b) => c8.apiRelayMany({ ip: 'm' + ++ip, body: b });
  // what it refuses
  await assert.rejects(ask({ data: [] }), (e) => e.status === 400 && /1 to 24/.test(e.message));
  await assert.rejects(ask({ data: Array.from({ length: BATCH_LIMIT + 1 }, env) }), /1 to 24/);
  await assert.rejects(ask({ data: 'nope' }), /1 to 24/);
  const one = env();
  await assert.rejects(ask(body([one, one.slice(0, -2)])), /not a sealed/);
  await assert.rejects(ask(body([one, one])), /twice/);
  await assert.rejects(ask(body([one], 'zzzz')), /proof of work/);
  await assert.rejects(ask({ data: [one] }), /proof of work/);
  const fiveWeak = Array.from({ length: 5 }, env);
  await assert.rejects(ask({ data: fiveWeak, pow: weak(fiveWeak) }), /proof of work/);
  // five go in one request, one job: done when the last of its batches is on the chain
  const five = Array.from({ length: 5 }, env);
  const r1 = await ask(body(five));
  assert.equal(r1.n, 5);
  assert.equal(r1.skipped, 0);
  assert.match(r1.id, /^[0-9a-f]{32}$/);
  // the same request again (an answer that got lost): nothing new, nothing counted
  assert.deepEqual(await ask(body(five)), { id: null, wait: 0, n: 0, skipped: 5 });
  // three old ones and two new ones: only the new go
  const two = [env(), env()];
  const r2 = await ask(body([...five.slice(0, 3), ...two]));
  assert.equal(r2.n, 2);
  assert.equal(r2.skipped, 3);
  // a single one of them again through /relay: refused as before
  await assert.rejects(c8.apiRelay({ ip: 'single', body: { data: five[0], pow: work(five[0], 8) } }), (e) => e.status === 409);
  await c8._test.flush(); // 4 of the first 5
  assert.equal((await c8.get('/relay', params({ id: r1.id }))).state, 'sent');
  await c8._test.flush(); // the 5th and the two
  const s1 = await c8.get('/relay', params({ id: r1.id }));
  assert.equal(s1.state, 'done');
  assert.equal((await c8.get('/relay', params({ id: r2.id }))).state, 'done');
  const sealed = await c8.get('/sealed', params({}));
  const seen = new Set(sealed.messages.map((m) => m.data.toLowerCase()));
  assert.ok([...five, ...two].every((d) => seen.has(d.toLowerCase())));
  // per network: 7 of 20 used; 13 more fit, then the network is full and another one is not
  who = '198.51.100.2';
  await ask(body(Array.from({ length: 13 }, env)));
  await assert.rejects(ask(body([env()])), (e) => e.status === 429 && /busy/.test(e.message));
  who = '192.0.2.7';
  assert.equal((await ask(body([env()]))).n, 1);
  // group sends have their own count per network (re-review 22 Dec 2026, GC16): the network 198.51.100.x has used all 20 of
  // it, yet its single messages still go; and single messages do not use up the count of group sends
  who = '198.51.100.9';
  { const d = env(); assert.match((await c8.apiRelay({ ip: 'single-2', body: { data: d, pow: work(d, 8) } })).id, /^[0-9a-f]{32}$/); }
  who = '203.0.113.5';
  for (const d of [env(), env()]) await c8.apiRelay({ ip: 's' + d.slice(10, 20), body: { data: d, pow: work(d, 8) } });
  assert.equal((await ask(body(Array.from({ length: 20 }, env)))).n, 20);
  await assert.rejects(ask(body([env()])), (e) => e.status === 429);
  // per address: CHAT_MANY_PER_IP requests an hour
  const fixed = { ip: 'one-ip' };
  for (let i = 0; i < 6; i++) await c8.apiRelayMany({ ...fixed, body: { data: [] } }).catch(() => {});
  await assert.rejects(c8.apiRelayMany({ ...fixed, body: body([env()]) }), /Too many/);
  c8._test.queue.length = 0;
  // the server never asks for more work than a page does (GC14): 24 bits gives one message a request, above 24 none, and
  // /chat says so (max 0), so pages send one by one
  const at = (bits) => createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: (n) => ({ CHAT_BATCH_MS: '600000', CHAT_POW_BITS: String(bits) })[n] || '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
    clientKey: () => '192.0.2.99',
  });
  const c20 = at(20);
  const c24 = at(24);
  const c25 = at(25);
  assert.equal((await c20.apiInfo()).relay.many.max, 16);
  assert.equal((await c24.apiInfo()).relay.many.max, 1);
  assert.equal((await c25.apiInfo()).relay.many.max, 0);
  await assert.rejects(c25.apiRelayMany({ ip: 'x25', body: { data: [env()] } }), (e) => e.status === 404 && /one by one/.test(e.message));
  for (const c of [c20, c24, c25]) c._test.queue.length = 0;
});

test('a relay without gas refuses and says why', async (t) => {
  if (!anvil) return t.skip('anvil or the build of OysBioChat not found');
  await rpc('anvil_setBalance', [ACC.relay.address, '0x0']);
  const poor = createChat({
    NETWORK: 'testnet', network: { name: 'Test', chainId: 31337, testnet: true }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: chatAddr, block: deployBlock } } }),
    envFor: () => '', httpError, rateLimit, readJson: async (req) => req.body, log: () => {}, relayAccount: ACC.relay,
  });
  const info = await poor.apiInfo();
  assert.equal(info.relay.ready, false);
  assert.match(info.relay.reason, /no gas/);
  const good = cc.toHex(cc.seal({ me: keysOf('alice'), from: A('alice'), to: A('bob'), toBundle: keysOf('bob').bundleHex, text: 'x' }));
  await assert.rejects(poor.apiRelay({ ip: '9', body: { data: good } }), /no gas/);
});

