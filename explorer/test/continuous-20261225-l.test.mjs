// Continuous audit 25 Dec 2026, round 2 (L): the testnet faucet records a drip before it sends, so a send whose answer
// is lost cannot be asked for again (L1); the bridge's remote RPCs must serve the configured chain and answer within a
// size cap (L2). Fake node, fake signer and fake fetch only; no chain and no key needed.
//   node --test test/continuous-20261225-l.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { keccak256, concat, bytesToHex, parseTransaction } = require('viem');
const { createFaucet } = require('../lib/faucet.js');
const { createBridge } = require('../lib/bridge.js');

// ---------------------------------------------------------------- L1: faucet
const KEY = '0x' + '11'.repeat(32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'faucet-l-'));
function keystore(dir) {
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from('pw'), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(KEY.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: {
    cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') },
    kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac,
  } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), 'pw');
}
const REG = { testTokens: { TUSD: { address: '0x1a1c6343038afcc526ff5a187e2b31d1e967e313', symbol: 'tUSD', name: 'OysBio Test USD', decimals: 6 } } };
const httpError = (status, message) => Object.assign(new Error(message), { status });

// node: { onSend(raw, n) -> hash or throws, lookup(hash) -> tx or null or throws, gasPrice() }
function faucetWith(node = {}, env = {}) {
  const dir = tmp();
  keystore(dir);
  const db = new DatabaseSync(':memory:');
  const sent = [];
  const lookups = [];
  const rpc = async (method, params) => {
    // the people asking (0x…0a…) hold nothing; the faucet (its own key or the signer's address) holds plenty
    if (method === 'eth_getBalance') return /^0x0{35}a/.test(params[0].toLowerCase()) ? '0x0' : '0x' + (10n ** 21n).toString(16);
    if (method === 'eth_getTransactionCount') return '0x' + sent.length.toString(16);
    if (method === 'eth_gasPrice') return node.gasPrice ? node.gasPrice() : '0x7';
    if (method === 'eth_estimateGas') return '0xc350';
    if (method === 'eth_sendRawTransaction') {
      const n = sent.length;
      sent.push({ raw: params[0], tx: parseTransaction(params[0]) });
      return node.onSend ? node.onSend(params[0], n) : keccak256(params[0]);
    }
    if (method === 'eth_getTransactionByHash') { lookups.push(params[0]); return node.lookup ? node.lookup(params[0]) : null; }
    throw new Error('unexpected ' + method);
  };
  const faucet = createFaucet({
    NETWORK: 'testnet', network: { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS' }, ROOT: dir, DATA_DIR: dir,
    db, rpc, systemContracts: () => REG, httpError, envFor: (k) => ({ FAUCET_KEY_DIR: dir, ...env })[k], rateLimit: () => {},
    readJson: async (req) => req.body, clientIp: (req) => req.ip, log: () => {},
  });
  const rows = () => db.prepare('SELECT address, tx, token_tx FROM faucet_drips ORDER BY id').all().map((r) => ({ ...r }));
  const native = () => sent.filter((s) => s.tx.value > 0n);
  return { faucet, sent, native, lookups, rows };
}
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
const A1 = '0x00000000000000000000000000000000000a11a1';

// (set up before the first test: node:test does not wait for tests declared after a top-level await once the earlier ones are done)
// the same through oysbio-keysigner (SIGNER_SOCKET), whose answers are faked on a unix socket
const run = tmp();
const SOCK = path.join(run, 'signer.sock');
fs.writeFileSync(path.join(run, 'addresses.json'), JSON.stringify({ roles: { faucet: { address: '0x00000000000000000000000000000000000fa0ce', chainId: 69798 } } }));
const H = '0x' + 'cd'.repeat(32);
let reply = () => ({ status: 200, body: { hash: H, nonce: 0, gas: '21000', maxFeePerGas: '1' } });
const asked = [];
const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  asked.push(body);
  const r = reply(body);
  if (r === 'drop') return res.socket.destroy();
  res.writeHead(r.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(r.body));
});
await new Promise((ok) => fake.listen(SOCK, ok));
after(() => new Promise((ok) => fake.close(() => ok())));
const isNative = (b) => b.value !== '0';

test('L1: a coin transfer whose answer is lost (the node cannot be asked either) counts as given; asking again is refused', async () => {
  const f = faucetWith({ onSend: (raw, n) => { if (n === 0) throw timeout(); return keccak256(raw); }, lookup: () => { throw new Error('fetch failed'); } });
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.1' }), (e) => e.status === 503 && /could not confirm the transfer/.test(e.message));
  assert.equal(f.native().length, 1);
  assert.deepEqual(f.rows(), [{ address: A1, tx: keccak256(f.native()[0].raw), token_tx: null }], 'the drip is kept, with the hash of what was signed');
  // the old code wrote nothing here, so this second request (another connection) sent the coin a second time
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '198.51.100.2' }), /already received/);
  assert.equal(f.native().length, 1, 'never sent twice');
});

test('L1: a lost answer for a transfer the node has is a normal drip (its hash, the tokens, one record)', async () => {
  const f = faucetWith({ onSend: (raw, n) => { if (n === 0) throw timeout(); return keccak256(raw); }, lookup: (h) => ({ hash: h }) });
  const r = await f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.3' });
  assert.equal(r.ok, true);
  assert.equal(r.txHash, keccak256(f.native()[0].raw));
  assert.equal(r.tokens.length, 1);
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].tx, r.txHash);
  assert.equal(f.rows()[0].token_tx, r.tokens[0].txHash);
});

test('L1: a transfer the node refused (and does not have) is taken back, so the address may ask again', async () => {
  let refuse = true;
  const f = faucetWith({ onSend: (raw) => { if (refuse) throw Object.assign(new Error('eth_sendRawTransaction: nonce too low'), { code: -32000 }); return keccak256(raw); } });
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.4' }), (e) => e.sent === false && /nonce too low/.test(e.message));
  assert.equal(f.rows().length, 0, 'nothing recorded for a refused transfer');
  refuse = false;
  const r = await f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.4' });
  assert.equal(r.ok, true);
  assert.equal(f.rows().length, 1);
});

test('L1: a failure before signing or a refused connection is taken back too; a timeout the node does not know stays', async () => {
  let fail = 'price';
  const f = faucetWith({
    gasPrice: () => { if (fail === 'price') throw new Error('eth_gasPrice: busy'); return '0x7'; },
    onSend: (raw) => {
      if (fail === 'refused') throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8545'), { code: 'ECONNREFUSED' }) });
      if (fail === 'timeout') throw timeout();
      return keccak256(raw);
    },
  });
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.5' }), /busy/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.rows().length, 0);
  fail = 'refused';
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.5' }), /fetch failed/);
  assert.equal(f.rows().length, 0);
  assert.equal(f.lookups.length, 0, 'a refused connection is not looked up');
  // no answer and the node does not list it (yet): it may still arrive, so it counts
  fail = 'timeout';
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.5' }), (e) => e.status === 503);
  assert.equal(f.rows().length, 1);
  assert.equal(f.rows()[0].tx, keccak256(f.sent.at(-1).raw));
});

test('L1 (signer): a policy refusal is taken back; a node error with a hash the node does not have, or a dropped answer, stays', async () => {
  const f = faucetWith({ lookup: () => null }, { SIGNER_SOCKET: SOCK });
  asked.length = 0;
  reply = () => ({ status: 429, body: { error: 'more than 5 transactions a minute', code: 'rate-limit' } });
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.6' }), (e) => e.sent === false && e.signer === 'rate-limit');
  assert.equal(f.rows().length, 0);
  // signed, then the node failed: the hash comes back; the node does not list it, so it stays counted with that hash
  reply = () => ({ status: 502, body: { error: 'eth_sendRawTransaction: timeout', code: 'rpc', hash: H, nonce: 3, gas: '21000' } });
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.6' }), (e) => e.status === 503);
  assert.deepEqual(f.rows().map((r) => r.tx), [H]);
  await assert.rejects(f.faucet.apiDrip({ body: { address: A1 }, ip: '198.51.100.6' }), /already received/);
  assert.equal(asked.filter(isNative).length, 2, 'the refused one and the one that may have gone out; no third');
  // a dropped connection (no answer at all): counted, without a hash
  const A2 = '0x00000000000000000000000000000000000a22a2';
  reply = () => 'drop';
  await assert.rejects(f.faucet.apiDrip({ body: { address: A2 }, ip: '203.0.113.7' }), (e) => e.status === 503);
  assert.deepEqual(f.rows().at(-1), { address: A2, tx: null, token_tx: null });
});

test('L1 (signer): signed and the node has it = a normal drip; an unreachable signer is taken back', async () => {
  const f = faucetWith({ lookup: (h) => ({ hash: h }) }, { SIGNER_SOCKET: SOCK });
  reply = (b) => (isNative(b) ? { status: 502, body: { error: 'eth_sendRawTransaction: timeout', code: 'rpc', hash: H, nonce: 3, gas: '21000' } } : { status: 200, body: { hash: '0x' + 'ee'.repeat(32), nonce: 4, gas: '60000', maxFeePerGas: '1' } });
  const r = await f.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.8' });
  assert.equal(r.txHash, H);
  assert.equal(f.rows()[0].tx, H);
  // a signer socket that does not exist: nothing can have been sent
  const gone = tmp();
  fs.copyFileSync(path.join(run, 'addresses.json'), path.join(gone, 'addresses.json'));
  const g = faucetWith({}, { SIGNER_SOCKET: path.join(gone, 'signer.sock') });
  await assert.rejects(g.faucet.apiDrip({ body: { address: A1 }, ip: '203.0.113.9' }), (e) => e.sent === false);
  assert.equal(g.rows().length, 0);
});

// ---------------------------------------------------------------- L2: bridge remote RPCs
const A = (n) => '0x' + n.repeat(40).slice(0, 40);
const SEPOLIA = 11155111;
function bridgeWith(rpcs, answer) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);');
  const reg = { bridge: {
    status: 'live', name: 'test bridge', local: { mailbox: A('1'), deployBlock: 900 },
    remote: { chainId: SEPOLIA, name: 'Sepolia', symbol: 'ETH', rpc: rpcs, mailbox: A('3'), deployBlock: 900 },
    routes: [{ symbol: 'sepETH', remoteSymbol: 'ETH', kind: 'native', decimals: 18, local: A('2'), remote: A('4') }],
  } };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const q = JSON.parse(init.body);
    calls.push([url, q.method]);
    return answer(url, q);
  };
  const bridge = createBridge({ db, rpc: async () => { throw new Error('no local node'); }, systemContracts: () => reg, network: { chainId: 69798, name: 'OysBio Chain Testnet', symbol: 'tOYS', testnet: true }, httpError, log: () => {} });
  return { bridge, calls };
}
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const json = (o, headers = {}) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

test('L2: a remote RPC that serves another chain is skipped; the next one that serves the bridge chain answers', async () => {
  const { bridge, calls } = bridgeWith(['https://wrong.example', 'https://right.example'], (url, q) => {
    if (q.method === 'eth_chainId') return json({ jsonrpc: '2.0', id: 1, result: url.includes('wrong') ? '0x1' : '0x' + SEPOLIA.toString(16) });
    return json({ jsonrpc: '2.0', id: 1, result: url.includes('wrong') ? '0xffffffffffffffff' : '0x5' });
  });
  assert.equal(await bridge.remoteRpc('eth_getBalance', [A('a'), 'latest']), '0x5');
  assert.ok(!calls.some(([u, m]) => u.includes('wrong') && m !== 'eth_chainId'), 'the wrong-chain RPC is never asked anything else');
  // the chain ID is asked once, not before every call
  await bridge.remoteRpc('eth_blockNumber');
  assert.equal(calls.filter(([u, m]) => u.includes('right') && m === 'eth_chainId').length, 1);
  // only wrong-chain RPCs: no answer at all
  const only = bridgeWith(['https://wrong.example'], (url, q) => json({ jsonrpc: '2.0', id: 1, result: q.method === 'eth_chainId' ? '0x1' : '0x9' }));
  await assert.rejects(only.bridge.remoteRpc('eth_getBalance', [A('a'), 'latest']), /serves chain 1, not 11155111/);
});

test('L2: a remote answer larger than 8 MB is dropped, with or without a content-length', async () => {
  const big = JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' + 'a'.repeat(9 * 1024 * 1024) });
  for (const withLength of [true, false]) {
    let pulled = 0;
    const { bridge } = bridgeWith(['https://big.example'], (url, q) => {
      if (q.method === 'eth_chainId') return json({ jsonrpc: '2.0', id: 1, result: '0x' + SEPOLIA.toString(16) });
      const bytes = Buffer.from(big);
      const stream = new ReadableStream({
        pull(ctl) {
          if (pulled >= bytes.length) return ctl.close();
          ctl.enqueue(new Uint8Array(bytes.subarray(pulled, pulled + 65536)));
          pulled += 65536;
        },
      });
      return new Response(stream, { status: 200, headers: withLength ? { 'content-length': String(bytes.length) } : {} });
    });
    await assert.rejects(bridge.remoteRpc('eth_getLogs', [{}]), /too large/);
    assert.ok(pulled <= 8 * 1024 * 1024 + 2 * 65536, `read ${pulled} bytes`);
    if (withLength) assert.ok(pulled <= 65536 * 2, 'a declared length above the cap is not read at all');
  }
  // a normal answer still passes
  const ok = bridgeWith(['https://ok.example'], (url, q) => json({ jsonrpc: '2.0', id: 1, result: q.method === 'eth_chainId' ? '0x' + SEPOLIA.toString(16) : '0x10' }));
  assert.equal(await ok.bridge.remoteRpc('eth_blockNumber'), '0x10');
});

test('bridge scan: the remote side asks for logs only up to two blocks below the head it read (main session, 25 Dec)', async () => {
  const HEAD = 5000;
  const ranges = [];
  const { bridge } = bridgeWith(['https://lag.example'], (url, q) => {
    if (q.method === 'eth_chainId') return json({ jsonrpc: '2.0', id: 1, result: '0x' + SEPOLIA.toString(16) });
    if (q.method === 'eth_blockNumber') return json({ jsonrpc: '2.0', id: 1, result: '0x' + HEAD.toString(16) });
    if (q.method === 'eth_getLogs') {
      const to = parseInt(q.params[0].toBlock, 16);
      ranges.push([parseInt(q.params[0].fromBlock, 16), to]);
      // a server one block behind refuses a range that reaches the head of another
      if (to > HEAD - 1) return json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'block range extends beyond current head block' } });
      return json({ jsonrpc: '2.0', id: 1, result: [] });
    }
    return json({ jsonrpc: '2.0', id: 1, result: null });
  });
  await bridge.refresh();
  assert.ok(ranges.length > 0, 'the remote side was scanned');
  assert.equal(Math.max(...ranges.map((r) => r[1])), HEAD - 2);
  assert.equal(Number(bridge.db.prepare("SELECT v FROM meta WHERE k = 'bridge_remote'").get().v), HEAD - 2, 'the scan got to the end');
});
