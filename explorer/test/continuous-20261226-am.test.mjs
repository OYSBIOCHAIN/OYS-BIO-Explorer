// What the continuous audit of 26 December 2026 (lane AM, explorer server API) found, as tests.
//   node --test explorer/test/continuous-20261226-am.test.mjs
// AM-1: GET /api/mining/recent (node logs of the last blocks, sorted) and GET /api/mining/address/<a> (four contract calls,
//       the block number and the logs) had no limit per client, unlike earn and staking (M8, 22 Dec 2026): any caller
//       could make the explorer ask the node as often as it liked.
// AM-2: every /api/stats request ran four COUNT(*) and a SUM over every indexed transaction on the main thread, /api/txs
//       and /api/supply one each; the home page asks /stats on every block for every visitor, so the cost grew with traffic
//       times the size of the index. The totals are now read again only when the indexer has moved on (at most every 2 s),
//       or after 30 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { createRateLimiter } = require('../lib/ratelimit.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// the router line of a route, from the source (server.js starts a server when loaded)
function routeLine(needle) {
  const line = SERVER.split('\n').find((l) => l.includes(needle) && /mining\.api(Recent|Account)\(/.test(l));
  assert.ok(line, `route ${needle} not found in server.js`);
  return line;
}
function limitOf(line, what) {
  const m = line.match(/rateLimit\(req, '([a-z-]+)', (\d+), (\d+)\)/);
  assert.ok(m, `${what}: no rateLimit(req, ...) before the node is asked: ${line.trim()}`);
  return { bucket: m[1], max: Number(m[2]), windowSec: Number(m[3]) };
}

test('AM-1: /mining/recent and /mining/address are limited per client, and the page still works', () => {
  const recent = limitOf(routeLine("p === '/mining/recent'"), '/mining/recent');
  const account = limitOf(routeLine('mining\\/address'), '/mining/address');
  assert.notEqual(recent.bucket, account.bucket, 'each route has its own bucket');
  for (const [name, l] of [['recent', recent], ['address', account]]) {
    assert.equal(l.windowSec, 60, `${name}: a window of one minute`);
    assert.ok(l.max >= 30 && l.max <= 240, `${name}: ${l.max} per minute`);
  }
  // the limiter as the server builds it: the page asks /mining/recent every 6 s (10 a minute), a burst is refused with 429
  let now = 1_000_000;
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const limiter = createRateLimiter({ httpError, now: () => now });
  const key = recent.bucket + '|client-a';
  for (let i = 0; i < 10; i++) { limiter.hit(key, recent.max, recent.windowSec); now += 6000; }
  let refused = null;
  for (let i = 0; i < recent.max + 5 && !refused; i++) {
    try { limiter.hit(key, recent.max, recent.windowSec); } catch (e) { refused = e; }
  }
  assert.ok(refused, 'a burst over the limit is refused');
  assert.equal(refused.status, 429);
  // another client is not affected
  assert.doesNotThrow(() => limiter.hit(recent.bucket + '|client-b', recent.max, recent.windowSec));
});

// totals() from the source, run against an in-memory index with the server's own statements
function loadTotals() {
  const at = SERVER.indexOf('  function totals() {');
  assert.ok(at > 0, 'totals() not found in server.js: the index totals are read on every request');
  const end = SERVER.indexOf('\n  }\n', at);
  const body = SERVER.slice(at, end + 4);
  const sql = (name) => {
    const m = SERVER.match(new RegExp(`\\n    ${name}: db\\.prepare\\('([^']+)'\\),`));
    assert.ok(m, `Q.${name} not found`);
    return m[1];
  };
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE txs (hash TEXT PRIMARY KEY, burned TEXT); CREATE TABLE internal_txs (id INTEGER PRIMARY KEY);
    CREATE TABLE tokens (address TEXT PRIMARY KEY); CREATE TABLE accounts (address TEXT PRIMARY KEY);`);
  const runs = {};
  const Q = {};
  for (const name of ['countTxs', 'internalCount', 'tokenCount', 'accCount', 'burned']) {
    const st = db.prepare(sql(name));
    runs[name] = 0;
    Q[name] = { get: () => { runs[name]++; return st.get(); } };
  }
  const env = { now: 0, indexed: 10 };
  const make = new Function('Q', 'env', 'Date', `let indexed; let indexTotals = null;
    ${body}
    return () => { indexed = env.indexed; return totals(); };`);
  const totals = make(Q, env, { now: () => env.now });
  return { db, runs, env, totals };
}

test('AM-2: the index totals are read once per indexed block (at most every 2 s) or after 30 s, not per request', () => {
  const { db, runs, env, totals } = loadTotals();
  db.exec("INSERT INTO txs VALUES ('0x1', '100'), ('0x2', '50'); INSERT INTO accounts VALUES ('0xa'); INSERT INTO tokens VALUES ('0xt')");
  env.now = 1_000_000;
  const first = totals();
  assert.deepEqual(first, { txs: 2, internal: 0, tokens: 1, accounts: 1, burned: 150 });
  // a thousand requests in the same block: the statements ran once
  for (let i = 0; i < 1000; i++) { env.now += 10; totals(); }
  assert.deepEqual(Object.values(runs), [1, 1, 1, 1, 1]);
  // a new block indexed: read again (with the new rows)
  db.exec("INSERT INTO txs VALUES ('0x3', NULL)");
  env.indexed = 11; env.now += 3000;
  assert.equal(totals().txs, 3);
  assert.equal(runs.countTxs, 2);
  // blocks indexed faster than every 2 s (the indexer catching up): still at most one read in 2 s
  env.indexed = 12; env.now += 500;
  assert.equal(totals().txs, 3);
  assert.equal(runs.countTxs, 2);
  env.now += 1600;
  totals();
  assert.equal(runs.countTxs, 3);
  // nothing indexed for 30 s (rows written by other paths, a stalled indexer): read again
  env.now += 30_000;
  totals();
  assert.equal(runs.countTxs, 4);
  assert.equal(runs.burned, 4);
  // an empty index: burned is 0, not null
  db.exec('DELETE FROM txs');
  env.indexed = 13; env.now += 3000;
  assert.equal(totals().burned, 0);
});

test('AM-2: /stats, /txs and /supply take the totals from totals(), never from the statements directly', () => {
  for (const name of ['countTxs', 'internalCount', 'tokenCount', 'accCount', 'burned']) {
    const uses = SERVER.split(`Q.${name}.get()`).length - 1;
    assert.equal(uses, 1, `Q.${name}.get() is used ${uses} times in server.js; only totals() may run it`);
  }
  const at = SERVER.indexOf('  function totals() {');
  assert.ok(at > 0, 'totals() not found');
  const inside = SERVER.slice(at, SERVER.indexOf('\n  }\n', at));
  for (const name of ['countTxs', 'internalCount', 'tokenCount', 'accCount', 'burned']) assert.ok(inside.includes(`Q.${name}.get()`), `totals() reads Q.${name}`);
  const stats = SERVER.slice(SERVER.indexOf('async function apiStats()'), SERVER.indexOf('const chartBlocks'));
  assert.match(stats, /const n = totals\(\);/);
  for (const k of ['txCount: n.txs', 'internalCount: n.internal', 'tokenCount: n.tokens', 'accountCount: n.accounts', 'burnedWei: n.burned']) assert.ok(stats.includes(k), `apiStats: ${k}`);
  const txs = SERVER.slice(SERVER.indexOf('function apiTxs(params)'), SERVER.indexOf('function apiTxs(params)') + 600);
  assert.match(txs, /total: totals\(\)\.txs,/);
  assert.match(SERVER, /createSupply\(\{[^\n]*burnedWei: \(\) => totals\(\)\.burned \}\)/);
});
