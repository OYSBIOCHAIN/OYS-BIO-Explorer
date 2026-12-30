// Findings 3-2 and 3-3 of 29 December 2026: pages that read or counted whole tables on the thread that serves every visitor, for each
// request. Token transfers cost their sender next to nothing, so anybody can make those tables long.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const EXPLORER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createCostCache } = require('../lib/ttlcache.js');
const { createGovernance } = require('../lib/governance.js');
const { createChainStats } = require('../lib/chainstats.js');
const { createHeavy } = require('../lib/heavy.js');

const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const SERVER = fs.readFileSync(path.join(EXPLORER, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
// the tables and indexes as server.js makes them
function index() {
  const db = new DatabaseSync(':memory:');
  const at = SERVER.indexOf('CREATE TABLE IF NOT EXISTS txs (');
  db.exec(SERVER.slice(at, SERVER.indexOf('`', at)));
  db.exec('CREATE TABLE contracts (address TEXT PRIMARY KEY, name TEXT, match TEXT, verified_at INTEGER)');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE multisig_proposals (safe_tx_hash TEXT, safe TEXT, nonce INTEGER, tx TEXT, proposer TEXT, note TEXT, created_at INTEGER); CREATE TABLE multisig_signatures (safe_tx_hash TEXT, owner TEXT, created_at INTEGER)');
  return db;
}
const TREASURY = [A(1), A(2), A(3)], TOKEN = A(900), TOKEN2 = A(901), STRANGE = A(902);
const governance = (db) => createGovernance({
  db, rpc: async () => { throw new Error('no node'); }, labels: {}, log: () => {}, network: { chainId: 1, name: 'X', symbol: 'X' },
  systemContracts: () => ({ swap: { woys: TOKEN, listed: [TOKEN2] }, governance: { timelocks: [{ address: A(50), proposer: A(51) }], treasury: TREASURY.map((address, i) => ({ address, label: 'T' + i })) } }),
});
const page = (g, n) => g.apiTreasury(new URLSearchParams({ page: String(n) }));

test('the kept answer lives at least twenty times as long as it took', () => {
  let t = 0, reads = 0;
  const c = createCostCache({ ttlMs: 100, max: 2, now: () => t });
  const slow = () => { reads++; t += 50; return reads; };
  assert.equal(c.keep('a', slow), 1);
  t += 999;
  assert.equal(c.keep('a', slow), 1);
  t += 1;
  assert.equal(c.keep('a', slow), 2);
  const quick = () => ++reads;
  c.keep('b', quick);
  t += 99;
  assert.equal(c.keep('b', quick), 3);
  t += 1;
  assert.equal(c.keep('b', quick), 4);
  c.keep('c', quick);
  assert.equal(c.size, 2);
  assert.throws(() => c.keep('d', () => { throw new Error('no'); }), /no/);
  assert.equal(c.size, 2);
});

test('treasury movements: the same rows as one query over everything, page by page', async () => {
  const db = index();
  let seed = 7;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const who = () => (rnd(3) ? TREASURY[rnd(3)] : rnd(9) ? A(100 + rnd(20)) : null);
  const tx = db.prepare('INSERT INTO txs VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?,NULL)');
  for (let i = 0; i < 300; i++) tx.run('0x' + i, Math.floor(i / 7), i % 7, i, who(), who(), String(rnd(3)), rnd(4) ? 1 : 0, '1', '1', '0');
  const it = db.prepare('INSERT INTO internal_txs VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (let i = 0; i < 400; i++) it.run('0x' + rnd(300), 1000 + i, rnd(43), i, 'CALL', rnd(3), who(), who(), rnd(5) ? String(rnd(3)) : null, rnd(4) ? (rnd(2) ? null : '') : 'reverted');
  const tr = db.prepare('INSERT INTO transfers VALUES (?,?,?,?,?,?,?,?,NULL)');
  for (let i = 0; i < 500; i++) tr.run('0x' + rnd(300), i, rnd(43), i, [TOKEN, TOKEN2, STRANGE][rnd(3)], who(), who(), '5');
  const q = TREASURY.map(() => '?').join(','), args = [...TREASURY, ...TREASURY];
  const want = db.prepare(`SELECT 'tx' AS kind, hash AS tx, block, ts, sender, recipient, value, NULL AS token FROM txs WHERE status = 1 AND value != '0' AND (sender IN (${q}) OR recipient IN (${q}))
    UNION ALL SELECT 'internal', tx, block, ts, sender, recipient, value, NULL FROM internal_txs WHERE value IS NOT NULL AND value != '0' AND (error IS NULL OR error = '') AND depth > 0 AND (sender IN (${q}) OR recipient IN (${q}))
      AND EXISTS (SELECT 1 FROM txs p WHERE p.hash = internal_txs.tx AND p.status = 1)
    UNION ALL SELECT 'token', tx, block, ts, sender, recipient, value, token FROM transfers WHERE token != '${STRANGE}' AND (sender IN (${q}) OR recipient IN (${q}))`).all(...args, ...args, ...args);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM transfers WHERE token = ?').get(STRANGE).n > 100);
  const g = governance(db), got = [];
  const first = await page(g, 1);
  assert.equal(first.total, want.length);
  for (let n = 1; n <= Math.ceil(first.total / 25) + 1; n++) got.push(...(await page(g, n)).rows);
  assert.ok(want.length > 400 && got.length === want.length);
  const key = (r) => [r.kind, r.tx, r.block, r.ts ?? r.timestamp, r.sender ?? r.from, r.recipient ?? r.to, r.value, r.token].join();
  assert.deepEqual(got.map(key).sort(), want.map(key).sort());
  assert.deepEqual([...new Set(got.map((r) => r.token))].sort(), [TOKEN, TOKEN2, null].sort(), 'a token nobody of us knows is not a movement');
  for (let i = 1; i < got.length; i++) assert.ok(got[i].block <= got[i - 1].block, 'newest first');
});

test('treasury movements: a flood of token transfers does not make the page read or sort all of them', async () => {
  const db = index();
  const tr = db.prepare('INSERT INTO transfers VALUES (?,?,?,?,?,?,?,?,NULL)');
  db.exec('BEGIN');
  for (let i = 0; i < 200_000; i++) tr.run('0x' + (i >> 9), i, i >> 12, i, TOKEN, A(1000 + (i % 500)), TREASURY[i % 3], '5');
  db.exec('COMMIT');
  const g = governance(db);
  await page(g, 1);
  const t = performance.now();
  const last = await page(g, 9999);
  const ms = performance.now() - t;
  assert.deepEqual([last.total, last.page, last.rows.length], [10_000, 400, 25]);
  assert.ok(ms < 1000, `${Math.round(ms)} ms`);
  // one read of the whole table takes this long; the first page must stay far below it
  const whole = performance.now();
  db.prepare("SELECT tx FROM transfers WHERE recipient IN (?,?,?) ORDER BY block DESC, tx LIMIT 25").all(...TREASURY);
  const all = performance.now() - whole, one = performance.now();
  await page(g, 2);
  assert.ok(performance.now() - one < Math.max(30, all / 3), 'a page is not a read of everything');
  for (const [table, order] of [['txs', 'block DESC, idx DESC'], ['internal_txs', 'block DESC, tx, idx'], ['transfers', 'block DESC, log_idx DESC']]) for (const side of ['sender', 'recipient']) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE ${side} = ? ORDER BY ${order}`).all(TREASURY[0]).map((r) => r.detail).join(' ');
    assert.ok(/USING INDEX/.test(plan) && !/TEMP B-TREE/.test(plan), `${table} ${side}: ${plan}`);
  }
});

test('treasury movements: a flood of an unknown token is neither shown, counted nor read', async () => {
  const db = index();
  const tr = db.prepare('INSERT INTO transfers VALUES (?,?,?,?,?,?,?,?,NULL)');
  db.exec('BEGIN');
  for (let i = 0; i < 200_000; i++) tr.run('0x' + (i >> 9), i, 10 + (i >> 12), i, STRANGE, i % 2 ? A(1000) : TREASURY[i % 3], i % 2 ? TREASURY[i % 3] : A(1000), '5');
  tr.run('0xreal', 1, 5, 5, TOKEN2, A(1000), TREASURY[1], '7');
  db.exec('COMMIT');
  const g = governance(db), t = performance.now();
  const one = await page(g, 1);
  const ms = performance.now() - t;
  assert.deepEqual([one.total, one.rows.map((r) => [r.tx, r.value])], [1, [['0xreal', '7']]]);
  assert.ok(ms < 100, `${Math.round(ms)} ms`);
  for (const side of ['sender', 'recipient']) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM transfers WHERE ${side} = ? AND token = ? ORDER BY block DESC, log_idx DESC`).all(TREASURY[0], TOKEN).map((r) => r.detail).join(' ');
    assert.ok(plan.includes(`transfers_${side}_token (${side}=? AND token=?)`) && !/TEMP B-TREE/.test(plan), plan);
  }
});

test('the figures of the Stats page are read once for everybody, by the worker, and a failed read is asked for again', async () => {
  const db = index();
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 50; i++) db.prepare('INSERT INTO blocks (number, hash, ts, signer) VALUES (?,?,?,?)').run(i, '0x', now - 150 + 3 * i, A(9));
  const real = createHeavy({ db }), asked = [];
  let kept = null, bad = true;
  const heavy = { ask: (key, name, args) => { asked.push([key, name]); if (bad) return Promise.reject(new Error('busy')); return (kept ||= real.ask(key, name, args, 60000)); } };
  let gas = 0;
  const S = createChainStats({ db, heavy, rpc: async (m) => { if (m === 'eth_feeHistory') gas++; return {}; }, labelFor: () => null, network: { name: 'X', symbol: 'X', chainId: 1 } });
  const get = () => S.apiChainStats(new URLSearchParams('days=7'));
  await assert.rejects(get(), /busy/);
  bad = false;
  const many = await Promise.all(Array.from({ length: 50 }, get));
  assert.ok(many.every((x) => x === many[0]));
  assert.equal(gas, 1, 'one answer is made of one set of figures');
  assert.deepEqual(asked[0], ['chainstats:7', 'chainstats']);
  assert.equal(many[0].sums.blocks, 50);
  assert.deepEqual(Object.keys(many[0]).filter((k) => ['spenders', 'guzzlers', 'tokens'].includes(k)), []);
});

test('server.js: the statistics have the worker; counts over a whole token or all accounts are kept', () => {
  assert.match(SERVER, /createChainStats\(\{[^\n]*\bheavy \}\);/);
  const body = (name) => { const i = SERVER.indexOf(`async function ${name}(`); return SERVER.slice(i, SERVER.indexOf('\n  }\n', i)); };
  assert.doesNotMatch(body('apiToken'), /Q\.(tbCount|tbAll|tokenTransferCount)\b/);
  assert.doesNotMatch(body('apiAccounts'), /Q\.accRanked\b/);
  assert.match(body('apiToken'), /tokenCounts\(a\)/);
});
