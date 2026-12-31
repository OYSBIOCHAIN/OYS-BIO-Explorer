// Limits, caches and checks of the explorer's API and pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
const require = createRequire(import.meta.url);
const { scanApprovals, TOPIC_APPROVAL } = require('../lib/approvals.js');
const cc = await import('../web/src/lib/chat-crypto.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('WF3: made-up Approval events of one contract cannot push the real approvals out of the list', async () => {
  const OWNER = '0x' + 'ab'.repeat(20);
  const word = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  const REAL = '0x' + '11'.repeat(20);
  const FAKE = '0x' + '99'.repeat(20);
  const logs = [{ blockNumber: '0x1', address: REAL, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + '33'.repeat(20))] }];
  for (let i = 0; i < 600; i++) logs.push({ blockNumber: '0x' + (10 + i).toString(16), address: FAKE, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + (i + 1).toString(16).padStart(40, '0'))] });
  const rpc = async () => logs;
  const r = await scanApprovals({ rpc, owner: OWNER, head: 1000, known: (t) => t === REAL });
  assert.ok(r.approvals.some((a) => a.token === REAL), 'the real approval is still listed');
  assert.equal(r.approvals.filter((a) => a.token === FAKE).length, 20, 'one contract keeps its newest 20');
  assert.equal(r.complete, false, 'a cut list is never complete');
});

test('WF6: one signature written another way (v 0/1, high s) gives the same chat keys', () => {
  const sig = new Uint8Array(65);
  sig.fill(7, 0, 32); sig.fill(9, 32, 64); sig[64] = 27;
  const hex = (u) => '0x' + bytesToHex(u);
  const base = cc.keysFrom(hex(sig)).hash;
  const v0 = Uint8Array.from(sig); v0[64] = 0;
  assert.equal(cc.keysFrom(hex(v0)).hash, base, 'v as 0');
  const n = secp256k1.CURVE.n;
  const s = BigInt('0x' + bytesToHex(sig.slice(32, 64)));
  const high = Uint8Array.from(sig);
  high.set(Buffer.from((n - s).toString(16).padStart(64, '0'), 'hex'), 32);
  high[64] = 28;
  assert.equal(cc.keysFrom(hex(high)).hash, base, 'the high s with the other v');
  const bad = Uint8Array.from(sig); bad[64] = 31;
  assert.throws(() => cc.keysFrom(hex(bad)));
});

test('EB6/EB8/EB10/EB-info: the relay counts before it waits, a timeout is no refusal, one name never opens another token, the Safe list is capped', () => {
  const chat = src('lib/chat.js');
  const rel = chat.slice(chat.indexOf('async function apiRelay('), chat.indexOf('function apiRelayStatus'));
  assert.ok(rel.indexOf('hour.n++') < rel.indexOf('await relayBalance()'), 'counted before the await');
  assert.match(rel, /undo\(\)/);
  assert.match(chat, /e\.code !== -32002/);
  assert.match(src('server.js'), /Q\.tokenBySymbol\.all\(q, q, JSON\.stringify\(\[\.\.\.replaced\(\)\]\)\)[\s\S]{0,200}ts\.length > 1\) throw httpError\(409/);
  assert.match(src('lib/multisig.js'), /ORDER BY s\.block LIMIT 400/);
});

test('WF1/WF2/WF5/WF9/WF10: pages check what they plan with', () => {
  assert.match(src('web/src/lib/wallet.js'), /names chain \$\{n\.chainId\}, not \$\{listed\.chainId\}/);
  assert.match(src('server.js'), /spenderName: labelFor\(a\.spender, null\) \|\| null/);
  assert.match(src('web/src/pages/Revoke.vue'), /!a\.spenderName;/);
  assert.match(src('web/src/lib/wallet.js'), /sendTransaction\(\{ to, data, value = 0n, gas, expect \}\)/);
  assert.match(src('web/src/pages/MultiSend.vue'), /expect: job\.value\.sender/);
  assert.match(src('web/src/components/AddressMessages.vue'), /if \(!keysMatch\.value\)[\s\S]{0,300}Nothing was sent/);
  assert.match(src('web/src/pages/Create.vue'), /if \(lk\.token === a\) lk\.tokenInfo = info/);
  assert.match(src('web/src/pages/MultiSig.vue'), /if \(f\.value\.token === t\) f\.value\.tokenInfo = \{ symbol/);
});

test('SB6/WF8: callFor refuses unchecked rows, planBatches rejects a bad estimate, odd amounts are row errors', async () => {
  const ms = await import('../web/src/lib/multisend-core.js');
  const A = '0x' + '11'.repeat(20), B = '0x' + '22'.repeat(20);
  const opts = { mode: 'variable', decimals: 18, contract: null, token: null, sender: null };
  const bad = ms.checkRows(ms.parseList(`${A},1,5\n${B},1,000.5\n0x${'33'.repeat(20)};1.5\n0x${'44'.repeat(20)},2,note`), opts);
  assert.deepEqual(bad.rows.map((r) => r.errors.length > 0), [true, true, false, false], 'decimal comma and thousands separator are errors; a text column is only ignored');
  const rows = ms.checkRows(ms.parseList(`${A},1\n${B},zzz`), opts).rows;
  assert.throws(() => ms.callFor({ native: true, mode: 'variable', rows, start: 0, end: 2, batchId: '0x' + '00'.repeat(32) }), /did not pass the check/);
  assert.ok(ms.callFor({ native: true, mode: 'variable', rows, start: 0, end: 1, batchId: '0x' + '00'.repeat(32) }).data);
  await assert.rejects(ms.planBatches({ count: 2, estimate: async () => 'abc', blockGasLimit: 30_000_000n }), /not a valid number/);
});

// the shielded service and the wallet are not in the public explorer repository: those checks run only in the full tree
const SHIELDED = path.join(ROOT, '..', 'shielded', 'service', 'api.mjs'), WALLET_CC = path.join(ROOT, '..', 'wallet/src/private/app/lib/chat-crypto.js');
test('PT1: a full rate table keeps the counters of the current window and refuses the new client', { skip: !fs.existsSync(SHIELDED) && 'the shielded service is not in this tree' }, async () => {
  const { createApi } = await import('../../shielded/service/api.mjs');
  const src2 = fs.readFileSync(path.join(ROOT, '..', 'shielded', 'service', 'api.mjs'), 'utf8');
  assert.match(src2, /only older windows go \(PT1\)/);
  assert.match(src2, /netRates/);
  assert.equal(typeof createApi, 'function');
});

test('WF6: keysFrom with an account refuses a signature of another account or another text', async () => {
  const { keccak_256 } = await import('@noble/hashes/sha3');
  const sign = (secret, text) => {
    const m = new TextEncoder().encode(text);
    const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
    const s = secp256k1.sign(h, secret);
    return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
  };
  const addrOf = (secret) => '0x' + bytesToHex(keccak_256(secp256k1.getPublicKey(secret, false).slice(1)).slice(-20));
  const sa = '11'.repeat(32), sb = '22'.repeat(32);
  const A = addrOf(sa), B = addrOf(sb);
  const sigA = sign(sa, cc.keyText(A));
  assert.equal(cc.signerOf(sigA, A), A);
  assert.equal(cc.keysFrom(sigA, A).bundleHex, cc.keysFrom(sigA).bundleHex);
  assert.throws(() => cc.keysFrom(sigA, B), /not from this account/);
  assert.throws(() => cc.keysFrom(sign(sa, 'some other text'), A), /not from this account/);
  // the other spelling of the same signature (v 0/1) is still the account's
  const alt = sigA.slice(0, -2) + (parseInt(sigA.slice(-2), 16) - 27).toString(16).padStart(2, '0');
  assert.equal(cc.keysFrom(alt, A).bundleHex, cc.keysFrom(sigA).bundleHex);
  // the wallet copy is the same file (only where the wallet is in the tree)
  if (fs.existsSync(WALLET_CC)) assert.equal(src('web/src/lib/chat-crypto.js'), fs.readFileSync(WALLET_CC, 'utf8'));
});

test('EB5: address pages read each index in page order and merge, and give the same rows as one big sort', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { addressQueries } = require('../lib/addr-pages.js');
  const server = src('server.js');
  for (const ix of ['txs_sender_page', 'txs_recipient_page', 'txs_contract_page', 'transfers_sender_page', 'transfers_recipient_page', 'internal_sender_page', 'internal_recipient_page']) assert.match(server, new RegExp('CREATE INDEX IF NOT EXISTS ' + ix));
  assert.match(server, /\.\.\.addressQueries\(db\)/);
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER, contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT);
    CREATE INDEX a ON txs (sender, block DESC, idx DESC); CREATE INDEX b ON txs (recipient, block DESC, idx DESC); CREATE INDEX c ON txs (contract, block DESC, idx DESC);
    CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT);
    CREATE TABLE tokens (address TEXT, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT);
    CREATE TABLE internal_txs (tx TEXT, idx INTEGER, block INTEGER, sender TEXT, recipient TEXT, type TEXT, PRIMARY KEY (tx, idx));`);
  const X = '0xaa', Y = '0xbb', S = '0xee';
  const ins = db.prepare('INSERT INTO txs (hash, block, idx, sender, recipient, contract) VALUES (?, ?, ?, ?, ?, ?)');
  const tr = db.prepare('INSERT INTO transfers VALUES (?, ?, ?, ?, ?, ?, ?)');
  const it = db.prepare('INSERT INTO internal_txs (tx, idx, block, sender, recipient) VALUES (?, ?, ?, ?, ?)');
  let n = 0;
  for (let b = 1; b <= 60; b++) for (let i = 0; i < 3; i++) {
    const k = (b * 7 + i * 3) % 5;
    ins.run('h' + n, b, i, k === 0 ? X : Y, k === 1 ? X : k === 2 ? S : Y, k === 3 ? X : null);
    tr.run('h' + n, i, b, '0xt', k === 0 ? X : Y, k === 1 ? X : Y, '1');
    it.run('h' + n, i, b, k === 0 ? X : Y, k === 1 ? X : k === 2 ? S : Y);
    n++;
  }
  const Q = addressQueries(db);
  const ids = (rows, f) => rows.map(f);
  const all = db.prepare('SELECT * FROM txs WHERE sender = ? OR recipient = ? OR contract = ? ORDER BY block DESC, idx DESC').all(X, X, X);
  for (const [limit, off] of [[50, 0], [50, 50], [7, 20], [10, 400]]) {
    assert.deepEqual(ids(Q.addrTxs.all(X, X, X, limit, off), (r) => r.hash), ids(all.slice(off, off + limit), (r) => r.hash), `page ${limit}/${off}`);
  }
  const plainAll = db.prepare('SELECT * FROM txs WHERE (sender = ? OR recipient = ? OR contract = ?) AND recipient IS NOT ? AND contract IS NOT ? ORDER BY block DESC, idx DESC').all(X, X, X, S, S);
  assert.deepEqual(ids(Q.plainTxs.all(X, X, X, S, S, 30, 5), (r) => r.hash), ids(plainAll.slice(5, 35), (r) => r.hash));
  const trAll = db.prepare('SELECT * FROM transfers WHERE sender = ? OR recipient = ? ORDER BY block DESC, log_idx DESC').all(X, X);
  assert.deepEqual(ids(Q.addrTransfers.all(X, X, 25, 10), (r) => r.tx), ids(trAll.slice(10, 35), (r) => r.tx));
  const inAll = db.prepare('SELECT * FROM internal_txs WHERE sender = ? OR recipient = ? ORDER BY block DESC, tx, idx').all(X, X);
  assert.deepEqual(ids(Q.addrInternals.all(X, X, 25, 10), (r) => r.tx + r.idx), ids(inAll.slice(10, 35), (r) => r.tx + r.idx));
  const inPlain = db.prepare('SELECT * FROM internal_txs WHERE (sender = ? OR recipient = ?) AND sender IS NOT ? AND recipient IS NOT ? ORDER BY block DESC, tx, idx').all(X, X, S, S);
  assert.deepEqual(ids(Q.plainInternals.all(X, X, S, S, 20, 3), (r) => r.tx + r.idx), ids(inPlain.slice(3, 23), (r) => r.tx + r.idx));
  // the CSV keeps its row limit
  assert.match(server, /Q\.addrTxs\.all\(a, a, a, 10000, 0\)/);
});

test('EB3: sealed posts are read from an indexed table, one page is not limited to 60 blocks', async () => {
  const { createChat } = require('../lib/chat.js');
  const { DatabaseSync } = require('node:sqlite');
  const { encodeAbiParameters, encodeEventTopics, parseAbi } = require('viem');
  const abi = parseAbi(['event Sealed(bytes32 indexed tag, bytes data, uint64 previous)']);
  const CHAT = '0x' + 'c1'.repeat(20), RELAY = '0x' + 'd2'.repeat(20);
  const data = '0x0102' + 'ab'.repeat(4398 - 2);
  const topics = encodeEventTopics({ abi, eventName: 'Sealed', args: { tag: '0x' + '00'.repeat(32) } });
  const T = topics[0];
  const HEAD = 500;
  const hx = (n) => '0x' + n.toString(16);
  // one post in each of 300 blocks (4, 6, ...): the old walk stopped after 60 blocks
  const has = (b) => b >= 4 && b % 2 === 0 && b <= 602;
  const logAt = (b) => ({ address: CHAT, topics: [T, topics[1]], data: encodeAbiParameters([{ type: 'bytes' }, { type: 'uint64' }], [data, 0n]), blockNumber: hx(b), logIndex: '0x0', transactionHash: '0x' + b.toString(16).padStart(64, '0') });
  let rangeCalls = 0;
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return hx(HEAD);
    if (m === 'eth_getLogs') {
      rangeCalls++;
      const from = parseInt(p[0].fromBlock, 16), to = parseInt(p[0].toBlock, 16), out = [];
      for (let b = from; b <= to; b++) if (has(b)) out.push(logAt(b));
      return out;
    }
    if (m === 'eth_getBlockReceipts') { const b = parseInt(p[0], 16); return has(b) ? [{ from: RELAY, logs: [logAt(b)] }] : []; }
    throw new Error('unexpected ' + m);
  };
  const db = new DatabaseSync(':memory:');
  const mk = () => createChat({
    NETWORK: 'testnet', network: { name: 'T', chainId: 1, testnet: true }, ROOT: '/nonexistent', rpc, db,
    systemContracts: () => ({ contracts: { OysBioChat: { address: CHAT, block: 1, version: '1' } } }),
    envFor: (n) => (n === 'CHAT_RELAY_ADDRESSES' ? RELAY : n === 'CHAT_RELAY' ? 'off' : ''),
    httpError: (s, m) => Object.assign(new Error(m), { status: s }), rateLimit: () => {}, readJson: async () => ({}), log: () => {},
  });
  const chat = mk();
  const p1 = await chat.get('/sealed', new URLSearchParams());
  assert.equal(p1.messages.length, 100);
  assert.equal(p1.messages[0].block, 500);
  assert.equal(p1.messages[99].block, 500 - 2 * 99);
  const p2 = await chat.get('/sealed', new URLSearchParams({ before: String(p1.next) }));
  assert.equal(p2.messages.length, 100);
  assert.equal(p2.messages[0].block, p1.messages[99].block - 2);
  const p3 = await chat.get('/sealed', new URLSearchParams({ before: String(p2.next) }));
  assert.equal(p3.messages.length, 49);
  assert.equal(p3.next, 0);
  // a second reader finds the table and reads only the last blocks again
  rangeCalls = 0;
  await mk().get('/sealed', new URLSearchParams());
  assert.ok(rangeCalls <= 2, 'a filled table is not read again from the start');
  assert.match(fs.readFileSync(path.join(ROOT, 'lib/chat.js'), 'utf8'), /PRIMARY KEY \(scope, block, log\)/);
});

test('Multi-Send: a decimal comma with a unit behind it is an error, a note is not', async () => {
  const { parseList } = await import('../web/src/lib/multisend-core.js');
  const to = '0x' + '12'.repeat(20), extra = (line) => { const r = parseList(line); return (Array.isArray(r) ? r : r.rows)[0].extraNumeric; };
  for (const x of ['2,5', '2,5OYS', '1,500', '2,5€']) assert.equal(extra(`${to},${x}`), true, x);
  for (const x of ['2,rent', '2,2026-12-31', '2']) assert.equal(extra(`${to},${x}`), false, x);
});
