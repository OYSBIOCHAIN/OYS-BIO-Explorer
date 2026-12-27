// What the continuous audit of 25 December 2026 (area f-explorer-api) found in the explorer API, as tests.
//   node --test explorer/test/continuous-20261225-f.test.mjs
// F1: a page, limit or block number that is not a whole number (?page=1.5, ?limit=2.5, ?before=0.5) reached SQLite as
//     LIMIT/OFFSET 12.5, which SQLite refuses ("datatype mismatch"), or the node as "0x0.8": the server answered 502.
// F2 (exchange rates of any age served as live) is tested in portfolio.test.mjs and in rpc-gateway/test/prices-fiat.test.mjs.
// F3: /api/health showed the raw text of a failed backup or index snapshot, which names server paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.resolve(import.meta.dirname, '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// the real expressions of server.js, taken from its source and run here (server.js starts a server when loaded)
function expr(re, what) {
  const m = SERVER.match(re);
  assert.ok(m, `${what} not found in server.js`);
  return m[1];
}
const inFunction = (name, varName) => {
  const at = SERVER.indexOf(`function ${name}(params)`);
  assert.ok(at > 0, `${name} not found`);
  const body = SERVER.slice(at, at + 1500);
  const m = body.match(new RegExp(`const ${varName} = ([^;\\n]+);`));
  assert.ok(m, `${name}: ${varName} not found`);
  return m[1];
};
const PAGE = 25;
const clampPage = new Function(`return ${expr(/const clampPage = ([^;\n]+);/, 'clampPage')}`)();
const txsLimit = new Function('params', 'PAGE', `return ${inFunction('apiTxs', 'limit')};`);
const blocksLimit = new Function('params', 'PAGE', `return ${inFunction('apiBlocks', 'limit')};`);
const blocksBefore = new Function('params', 'head', `return ${inFunction('apiBlocks', 'before')};`);
const votesPage = new Function('params', `return ${inFunction('apiVotes', 'page')};`);

// a table and a paged read as the server's prepared statements do it
function pagedDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (n INTEGER)');
  const ins = db.prepare('INSERT INTO t VALUES (?)');
  for (let i = 0; i < 60; i++) ins.run(i);
  return db.prepare('SELECT n FROM t ORDER BY n LIMIT ? OFFSET ?');
}
const ODD = ['1.5', '2.5', '399.9', '0.5', '-3.7', '1e300', '-1e300', 'Infinity', 'abc', '', '0x10', '7'];

test('F1: SQLite refuses a LIMIT or OFFSET that is not a whole number (what made ?page=1.5 answer 502)', () => {
  const q = pagedDb();
  assert.throws(() => q.all(25, 12.5), /datatype mismatch/);
  assert.throws(() => q.all(2.5, 0), /datatype mismatch/);
  assert.equal(q.all(25, 25).length, 25);
});

test('F1: clampPage gives a whole page from 1 to 400 for any text, and the database accepts every offset', () => {
  const q = pagedDb();
  for (const p of [...ODD, null, undefined]) {
    const page = clampPage(p);
    assert.ok(Number.isSafeInteger(page) && page >= 1 && page <= 400, `page=${p} -> ${page}`);
    assert.doesNotThrow(() => q.all(PAGE, (page - 1) * PAGE), `page=${p}`);
  }
  assert.equal(clampPage('1.5'), 1);
  assert.equal(clampPage('7'), 7);
  assert.equal(clampPage('1e300'), 400, 'deep pages still stop at 400 (E1, 22 Dec 2026)');
  assert.equal(clampPage('abc'), 1);
});

test('F1: /api/txs and /api/blocks limits, /api/validators/votes pages are whole numbers', () => {
  const q = pagedDb();
  for (const v of ODD) {
    const params = new URLSearchParams({ limit: v, page: v });
    const lt = txsLimit(params, PAGE);
    const lb = blocksLimit(params, PAGE);
    const vp = votesPage(params);
    assert.ok(Number.isSafeInteger(lt) && lt >= 1 && lt <= 100, `txs limit=${v} -> ${lt}`);
    assert.ok(Number.isSafeInteger(lb) && lb >= 1 && lb <= 50, `blocks limit=${v} -> ${lb}`);
    assert.ok(Number.isSafeInteger(vp) && vp >= 1 && vp <= 1000, `votes page=${v} -> ${vp}`);
    assert.doesNotThrow(() => q.all(lt, (clampPage(v) - 1) * lt), `txs limit=${v}`);
    assert.doesNotThrow(() => q.all(PAGE, (vp - 1) * PAGE), `votes page=${v}`);
  }
  assert.equal(txsLimit(new URLSearchParams(), PAGE), PAGE, 'no limit: the usual page');
  assert.equal(txsLimit(new URLSearchParams('limit=2.5'), PAGE), 2);
});

test('F1: /api/blocks?before= gives whole block numbers, so no "0x0.8" goes to the node', () => {
  const head = 1000;
  const hex = (n) => '0x' + n.toString(16);
  for (const v of ['0.5', '10.5', '999.99', '1e300', '-2.5', 'abc']) {
    const before = blocksBefore(new URLSearchParams({ before: v }), head);
    const start = Math.min(head, before - 1);
    const nums = [];
    for (let n = start; n >= 0 && nums.length < 5; n--) nums.push(n);
    for (const n of nums) assert.match(hex(n), /^0x[0-9a-f]+$/, `before=${v} -> block ${n}`);
  }
  assert.equal(blocksBefore(new URLSearchParams('before=10.5'), head), 10);
  assert.equal(blocksBefore(new URLSearchParams(), head), head + 1);
});

test('F1: the Treasury history (/api/governance/treasury) reads page 1 for ?page=1.5', async () => {
  const { createGovernance } = require('../lib/governance.js');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE multisig_proposals (safe_tx_hash TEXT, safe TEXT, nonce INTEGER, tx TEXT, proposer TEXT, note TEXT, created_at INTEGER);
    CREATE TABLE multisig_signatures (safe_tx_hash TEXT, owner TEXT, signature TEXT, created_at INTEGER);
    CREATE TABLE tokens (address TEXT PRIMARY KEY, symbol TEXT, decimals INTEGER, kind TEXT);
    CREATE TABLE token_balances (holder TEXT, token TEXT, bal TEXT);
    CREATE TABLE txs (hash TEXT, block INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER);
    CREATE TABLE internal_txs (tx TEXT, block INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, error TEXT, depth INTEGER);
    CREATE TABLE transfers (tx TEXT, block INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, token TEXT);`);
  const treasury = '0x' + '7'.repeat(40);
  const other = '0x' + '8'.repeat(40);
  const ins = db.prepare('INSERT INTO txs VALUES (?, ?, ?, ?, ?, ?, 1)');
  for (let i = 1; i <= 30; i++) ins.run('0x' + i.toString(16).padStart(64, '0'), i, 1000 + i, other, treasury, '1000');
  const reg = { governance: { timelocks: [{ address: '0x' + '1'.repeat(40), proposer: '0x' + '2'.repeat(40) }], treasury: [{ address: treasury, label: 'Treasury' }] }, swap: { listed: [] } };
  const G = createGovernance({ db, rpc: async () => { throw new Error('no node'); }, systemContracts: () => reg, network: { chainId: 1, name: 'test' }, labels: {}, log: () => {} });
  const one = await G.apiTreasury(new URLSearchParams('page=1'));
  assert.equal(one.total, 30);
  const half = await G.apiTreasury(new URLSearchParams('page=1.5'));
  assert.equal(half.page, 1);
  assert.deepEqual(half.rows.map((r) => r.tx), one.rows.map((r) => r.tx));
  const two = await G.apiTreasury(new URLSearchParams('page=2.7'));
  assert.equal(two.page, 2);
  assert.equal(two.rows.length, 5);
});

test('F1: every page number that reaches LIMIT/OFFSET in the explorer is made whole first', () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(src('lib/governance.js'), /const page = Math\.floor\(Math\.max\(1, Math\.min\(1000, Number\(params\.get\('page'\)\) \|\| 1\)\)\);/);
  assert.match(src('lib/market.js'), /const page = Math\.floor\(Math\.max\(1, Math\.min\(200, Number\(params\.get\('page'\)\) \|\| 1\)\)\);/);
  // no other "Number(params.get(...))" without Math.floor in server.js
  const loose = SERVER.split('\n').filter((l) => /Number\(params\.get\('(page|limit|before|offset)'\)\)/.test(l) && !/Math\.floor/.test(l));
  assert.deepEqual(loose, []);
});

test('F3: /api/health shows that a backup failed, not the raw error text with server paths', () => {
  const os = require('node:os');
  const { startBackups } = require('../lib/dbsafety.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f3-'));
  try {
    // a plain file where the backup folder belongs: every copy fails, as on a full or read-only disk
    fs.writeFileSync(path.join(dir, 'backup'), 'x');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
    const logged = [];
    const b = startBackups({ db, dir, log: (l) => logged.push(l), minutes: 600, snapshotHours: 6 });
    b.runNow();
    b.snapshotNow();
    const raw = b.status();
    // what the old /api/health printed: the error text of the file system, with the server's folder in it
    assert.ok(raw.error && raw.error.includes(dir), 'the raw backup error names the folder: ' + raw.error);
    assert.ok(raw.snapshotError && raw.snapshotError.includes(dir), 'the raw snapshot error names the folder');
    assert.ok(logged.some((l) => l.includes(dir)), 'the full text stays in the server log');
    // the real helper of server.js, as the health answer uses it
    const msg = expr(/const PUBLIC_BACKUP_ERROR = '([^']+)';/, 'PUBLIC_BACKUP_ERROR');
    const publicBackupStatus = new Function('PUBLIC_BACKUP_ERROR', `return ${expr(/const publicBackupStatus = ([^;\n]+);/, 'publicBackupStatus')}`)(msg);
    const shown = publicBackupStatus(raw);
    assert.equal(shown.error, msg);
    assert.equal(shown.snapshotError, msg);
    assert.ok(!JSON.stringify(shown).includes(dir), 'no server path in the public answer');
    assert.ok(!/E[A-Z]+:/.test(JSON.stringify(shown)), 'no file system error code in the public answer');
    // the rest of the state is unchanged, and a working backup still reads null
    assert.equal(shown.everyMinutes, 600);
    assert.equal(shown.snapshotEveryHours, 6);
    assert.deepEqual(publicBackupStatus({ ...raw, error: null, snapshotError: null }).error, null);
    const health = SERVER.slice(SERVER.indexOf('async function apiHealth'), SERVER.indexOf('async function apiHealth') + 3000);
    assert.ok(health.includes('backup: publicBackupStatus(backups.status()),'), 'the health answer uses the helper');
    assert.ok(!health.includes('backup: backups.status()'), 'the health answer no longer shows the raw state');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
