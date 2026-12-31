// Second audit round of the explorer's API: one visitor, or one cheap transaction, must not hold the thread that serves everybody.
//   node --test explorer/test/round2-api-20261231.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const A = (x) => '0x' + x.toString(16).padStart(40, '0');
const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const tick = () => new Promise((r) => setImmediate(r));

test('approvals: one read for everybody, and a flood of events is not read again at once, fresh or not', async () => {
  const { createApprovalAnswers } = require('../lib/approvals.js');
  let t = 1_000_000, reads = 0, events = 10, takes = 100, fail = null, asked = 0;
  const keep = createApprovalAnswers({ now: () => t });
  const go = (fresh) => keep.ask('0xa', { fresh, before: () => { asked++; }, read: async () => { reads++; await tick(); t += takes; if (fail) throw fail; return { body: { n: reads }, read: events }; } });
  assert.deepEqual(await Promise.all([go(false), go(false), go(false)]), [{ n: 1 }, { n: 1 }, { n: 1 }]);
  assert.deepEqual(await go(true), { n: 2 }, 'after a revoke it is read again');
  assert.deepEqual(await go(false), { n: 2 });
  assert.deepEqual((await Promise.all([go(true), go(true)])).map((x) => x.n), [3, 4], 'never two at once');
  assert.equal(asked, 4, 'the limit counts reads, not kept answers');
  // a flood
  t += 60_000; events = 100_000; takes = 3000;
  assert.deepEqual(await go(true), { n: 5 });
  for (let i = 0; i < 10; i++) assert.deepEqual(await go(true), { n: 5 });
  t += 59_000;
  assert.deepEqual(await go(false), { n: 5 });
  t += 2_000;
  assert.deepEqual(await go(true), { n: 6 });
  // a long read that fails is held as well, a quick failure is not
  t += 100_000; fail = new Error('too much');
  for (let i = 0; i < 5; i++) await assert.rejects(go(true), /too much/);
  assert.equal(reads, 7);
  t += 100_000; takes = 5;
  await assert.rejects(go(true)); await assert.rejects(go(false));
  assert.equal(reads, 9);
});

function marketWith(rows, { verified = [], owns = [] } = {}) {
  const { createMarket } = require('../lib/market.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE blocks (number INTEGER, ts INTEGER); CREATE TABLE contracts (address TEXT PRIMARY KEY, verified_by TEXT); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, sender TEXT, recipient TEXT, value TEXT, token_id TEXT, PRIMARY KEY (tx, log_idx));
    CREATE INDEX transfers_token ON transfers (token, block DESC); CREATE INDEX transfers_recipient ON transfers (recipient, block DESC);
    CREATE TABLE tokens (address TEXT PRIMARY KEY, kind TEXT, name TEXT, symbol TEXT, first_block INTEGER); CREATE TABLE txs (hash TEXT, sender TEXT, ts INTEGER, contract TEXT);`);
  const ins = db.prepare('INSERT INTO transfers VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)');
  const tok = db.prepare("INSERT OR IGNORE INTO tokens VALUES (?, 'ERC-721', 'n', 'N', ?)");
  db.exec('BEGIN');
  rows.forEach((r, i) => { ins.run('0x' + i, i, r.block, r.token, A(0), r.to, r.value ?? null, r.id); tok.run(r.token, r.block); });
  for (const v of verified) db.prepare("INSERT INTO contracts VALUES (?, 'x')").run(v);
  db.exec('COMMIT');
  const no = word(0);
  return createMarket({ db, network: { symbol: 'OYS' }, httpError, log: () => {}, systemContracts: () => ({ market: { address: A(0xa3), deployBlock: 1 } }),
    rpc: async (k) => (k === 'eth_blockNumber' ? '0x10' : k === 'eth_getLogs' ? [] : no),
    rpcBatch: async (list) => list.map(([, [c]]) => (c.data.startsWith('0x6352211e') && owns.some(([t, id, who]) => t === c.to && BigInt(id) === BigInt('0x' + c.data.slice(10)) && (no.slice(0, 26) + who.slice(2)))
      ? word(owns.find(([t, id]) => t === c.to && BigInt(id) === BigInt('0x' + c.data.slice(10)))[2]) : no)) });
}
const ME = A(0x11), REAL = A(0xc1), FAKE = A(0xc0);

test('the NFTs of an address: made-up transfers neither hide them nor hold the server', async () => {
  const rows = [{ token: REAL, to: ME, id: '7', block: 5 }];
  for (let i = 0; i < 300; i++) rows.push({ token: FAKE, to: ME, id: String(i), block: 10 });
  for (let i = 0; i < 40_000; i++) rows.push({ token: FAKE, to: A(0x99), id: String(1000 + i), block: 20 + (i >> 9) });
  for (let i = 0; i < 150; i++) rows.push({ token: A(0xd000 + i), to: ME, id: '1', block: 200 }); // many new collections
  const m = marketWith(rows, { owns: [[REAL, '7', ME]] });
  await m.apiInfo();
  const c = process.cpuUsage();
  const h = await m.apiHeld(ME);
  const ms = process.cpuUsage(c).user / 1000;
  assert.deepEqual(h.nfts.map((n) => [n.collection, n.tokenId]), [[REAL, '7']]);
  assert.ok(ms < 600, `${ms} ms`);
});

test('the NFTs of an address: one that moved on is not shown, one that came back is, the newest first', async () => {
  const m = marketWith([
    { token: REAL, to: ME, id: '1', block: 1 }, { token: REAL, to: A(5), id: '1', block: 2 },
    { token: REAL, to: ME, id: '2', block: 1 }, { token: REAL, to: A(5), id: '2', block: 2 }, { token: REAL, to: ME, id: '2', block: 2 },
    { token: REAL, to: ME, id: '3', block: 9 }, { token: REAL, to: ME, id: '4', block: 9, value: '1' },
  ], { owns: ['1', '2', '3', '4'].map((id) => [REAL, id, ME]) });
  assert.deepEqual((await m.apiHeld(ME)).nfts.map((n) => n.tokenId), ['3', '2']);
});

test('a contract that runs out of gas in the ways geth names said no itself; a node that stopped did not', () => {
  const { contractSaidNo } = require('../lib/contract-answer.js');
  for (const m of ['gas uint64 overflow', 'gas required exceeds allowance (30000000)', 'out of gas', 'stack limit reached 1024 (1023)']) assert.equal(contractSaidNo(new Error(m)), true, m);
  for (const m of ['fetch failed', 'execution aborted (timeout = 5s)', 'missing trie node']) assert.equal(contractSaidNo(new Error(m)), false, m);
});

test('multisig: a Safe in a block that replaced another at the same height is in the list of its owner', async () => {
  const { createMultisig } = require('../lib/multisig.js');
  const { encodeAbiParameters, encodeFunctionResult, parseAbi } = require('viem');
  const OWNER = A(0x41), FACTORY = A(0x22), L2 = A(0x11), abi = parseAbi(['function getOwners() view returns (address[])']);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tokens (address TEXT PRIMARY KEY, name TEXT, symbol TEXT, decimals INTEGER, kind TEXT, first_block INTEGER); CREATE TABLE token_balances (token TEXT, holder TEXT, bal TEXT NOT NULL, rank_key TEXT, PRIMARY KEY (token, holder))');
  let head = 1000, asked = 0;
  const chain = [{ proxy: A(0x71), block: 1000 }];
  const { toEventSelector } = require('viem');
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') {
      asked++;
      return chain.filter((x) => x.block >= Number(p[0].fromBlock) && x.block <= Number(p[0].toBlock)).map((x) => ({ address: FACTORY, blockNumber: '0x' + x.block.toString(16), transactionHash: word(x.block), topics: [toEventSelector('ProxyCreation(address,address)'), word(x.proxy)], data: encodeAbiParameters([{ type: 'address' }], [L2]) }));
    }
    if (m === 'eth_getStorageAt') return word(L2);
    if (m === 'eth_call') return encodeFunctionResult({ abi, functionName: 'getOwners', result: [OWNER] });
    throw new Error('stand-in: ' + m);
  };
  const M = createMultisig({ db, rpc, network: { name: 'T', chainId: 1, symbol: 'OYS' }, httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
    systemContracts: () => ({ contracts: { SafeL2: { address: L2 }, SafeProxyFactory: { address: FACTORY, block: 1 }, CompatibilityFallbackHandler: { address: A(0x33) } } }) });
  const real = Date.now; let at = real(); Date.now = () => at;
  try {
    const list = async () => { at += 31000; return (await M.apiSafes(new URLSearchParams({ owner: OWNER }))).safes.map((s) => s.address).sort(); };
    assert.deepEqual(await list(), [A(0x71)]);
    const n = asked;
    await list();
    assert.equal(asked, n, 'nothing is read again without a new block');
    chain.push({ proxy: A(0x72), block: 1000 }); // block 1000 was replaced
    head = 1001;
    assert.deepEqual(await list(), [A(0x71), A(0x72)]);
  } finally { Date.now = real; }
});

test('the sources one connection may have stored in a day are limited by size', () => {
  const { createByteBudget } = require('../lib/ratelimit.js');
  let t = 86400e3 * 100;
  const b = createByteBudget({ httpError, maxBytes: 100, message: 'full', maxKeys: 2, now: () => t });
  b.take('a', 60); b.take('a', 40); b.take('b', 100);
  assert.throws(() => b.take('a', 1), (e) => e.status === 429 && e.message === 'full');
  t += 86400e3;
  b.take('a', 100);
  const s = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal(s.match(/Q\.saveContract\.run\(/g).length, s.match(/storedSources\.take\(/g).length, 'every way to store sources counts');
});

test('a copy of the user data that takes long is not made again every few minutes', async (tc) => {
  const os = require('node:os'), path = require('node:path');
  const { startBackups } = require('../lib/dbsafety.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-copy-')), db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
  tc.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  tc.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let t = 1e12, slow = 0, made = 0;
  const real = db.exec.bind(db);
  const seen = { exec: (q) => { if (q.startsWith('ATTACH')) { made++; t += slow; } return real(q); }, prepare: (q) => db.prepare(q) };
  startBackups({ db: seen, dir, log: () => {}, minutes: 10, snapshotHours: 0, now: () => t });
  const wait = (min) => { for (let i = 0; i < min; i += 10) { t += 600e3; tc.mock.timers.tick(600e3); } };
  wait(30);
  const usual = made;
  assert.ok(usual >= 3);
  slow = 60e3; // a minute each: at most once an hour
  wait(180);
  assert.ok(made - usual <= 3, String(made - usual));
  assert.ok(made - usual >= 2);
});
