import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { openIndexDb, restoreUserData, backupUserData, snapshotIndex, isCorruption, clearChainData, USER_TABLES } = require('../lib/dbsafety.js');
const logs = [];
const log = (m) => logs.push(m);

function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS blocks (number INTEGER PRIMARY KEY, hash TEXT);
    CREATE TABLE IF NOT EXISTS contracts (address TEXT PRIMARY KEY, name TEXT, file TEXT, compiler TEXT, optimizer INTEGER, runs INTEGER, evm_version TEXT, via_ir INTEGER, match TEXT, abi TEXT, sources TEXT, settings TEXT, constructor_args TEXT, constructor_decoded TEXT, license TEXT, verified_by TEXT, verified_at INTEGER);
    CREATE TABLE IF NOT EXISTS multisig_safes (address TEXT PRIMARY KEY, block INTEGER, tx TEXT);
    CREATE TABLE IF NOT EXISTS multisig_proposals (safe_tx_hash TEXT PRIMARY KEY, safe TEXT NOT NULL, nonce INTEGER NOT NULL, tx TEXT NOT NULL, proposer TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS multisig_signatures (safe_tx_hash TEXT NOT NULL, owner TEXT NOT NULL, signature TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (safe_tx_hash, owner));
    CREATE TABLE IF NOT EXISTS faucet_drips (id INTEGER PRIMARY KEY, address TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, tx TEXT, token_tx TEXT);
    CREATE TABLE IF NOT EXISTS reorg_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, old_head INTEGER NOT NULL, old_hash TEXT, ancestor INTEGER NOT NULL, depth INTEGER NOT NULL, new_hash TEXT, safe_reverted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS rpc_checks (url TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER, head INTEGER, error TEXT, lag INTEGER);`);
}
function fill(db) {
  const big = 'x'.repeat(4000);
  db.exec('BEGIN');
  for (let i = 0; i < 3000; i++) db.prepare('INSERT INTO blocks (number, hash) VALUES (?, ?)').run(i, '0x' + i.toString(16).padStart(64, '0') + big);
  db.prepare("INSERT INTO contracts (address, name, match, abi, sources, verified_at) VALUES ('0xc0ffee', 'OysBioTimelock', 'exact', '[]', '{}', 1)").run();
  db.prepare("INSERT INTO multisig_proposals VALUES ('0xh1', '0xsafe', 3, '{}', '0xowner', 'Grant to the ecosystem fund', 2)").run();
  db.prepare("INSERT INTO multisig_signatures VALUES ('0xh1', '0xowner', '0xsig', 2)").run();
  db.prepare("INSERT INTO faucet_drips (address, ip, at) VALUES ('0xa', 'iphash', 5)").run();
  db.prepare("INSERT INTO reorg_log (at, old_head, ancestor, depth) VALUES (9, 100, 98, 2)").run();
  db.prepare("INSERT INTO rpc_checks (url, at, ok, lag) VALUES ('https://rpc', 9, 1, 0)").run();
  db.prepare("INSERT INTO meta (k, v) VALUES ('status_since', '1700000000')").run();
  db.exec('COMMIT');
}
function userCounts(db) {
  return Object.fromEntries(USER_TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
}
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  assert.equal(recovery, null);
  schema(db);
  fill(db);
  const before = userCounts(db);
  const b = backupUserData(db, dir, log);
  assert.equal(b.rows, 6, 'six user rows backed up (status_since is in meta)');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return { dir, before };
}
const damage = {
  header: (f) => {
    const fd = fs.openSync(f, 'r+');
    fs.writeSync(fd, Buffer.alloc(100, 0x41), 0, 100, 0);
    fs.closeSync(fd);
  },
  pages: (f) => {
    const size = fs.statSync(f).size;
    const fd = fs.openSync(f, 'r+');
    for (let off = 4096 * 3; off < size - 4096; off += 4096 * 7) fs.writeSync(fd, Buffer.alloc(512, 0xff), 0, 512, off);
    fs.closeSync(fd);
  },
  truncated: (f) => fs.truncateSync(f, Math.floor(fs.statSync(f).size / 3)),
};

for (const [kind, hurt] of Object.entries(damage)) {
  test(`damaged index.db (${kind}): moved aside, new database, user data restored from the backup`, () => {
    const { dir, before } = fresh();
    const file = path.join(dir, 'index.db');
    hurt(file);
    const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
    assert.ok(recovery, 'recovery happened');
    assert.match(recovery.reason, /integrity check failed|cannot open/);
    assert.ok(fs.existsSync(recovery.movedTo), 'damaged file kept for analysis');
    assert.match(path.basename(recovery.backup), /^userdata.pre-recovery-.*.db$/, 'restored from a kept copy of userdata.db');
    assert.equal(fs.readdirSync(path.join(dir, 'backup', 'daily')).length, 1, 'daily snapshot');
    schema(db);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM blocks').get().n, 0, 'index starts empty (rebuilt from the chain)');
    const r = restoreUserData(db, recovery.backup, log);
    assert.equal(r.rows, 6);
    assert.deepEqual(userCounts(db), before, 'every user row is back');
    assert.equal(db.prepare("SELECT note FROM multisig_proposals WHERE safe_tx_hash = '0xh1'").get().note, 'Grant to the ecosystem fund');
    assert.equal(db.prepare("SELECT v FROM meta WHERE k = 'status_since'").get().v, '1700000000');
    assert.deepEqual(db.prepare('PRAGMA quick_check').all().map((x) => Object.values(x)[0]), ['ok']);
    db.close();
  });
}

test('the newest backup is damaged too: the previous generation is used', () => {
  const { dir, before } = fresh();
  const { db: db1 } = openIndexDb({ DatabaseSync, dir, log });
  backupUserData(db1, dir, log);
  db1.close();
  damage.header(path.join(dir, 'backup', 'userdata.db'));
  damage.header(path.join(dir, 'index.db'));
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  assert.match(path.basename(recovery.backup), /^userdata.pre-recovery-.*.db$/, 'restored from a kept copy');
  schema(db);
  restoreUserData(db, recovery.backup, log);
  assert.deepEqual(userCounts(db), before);
  db.close();
});

test('no backup at all: the explorer still starts with an empty database (index rebuilds, user data lost and reported)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  fs.writeFileSync(path.join(dir, 'index.db'), Buffer.alloc(8192, 0x13));
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  assert.equal(recovery.backup, null);
  schema(db);
  assert.deepEqual(restoreUserData(db, recovery.backup, log), { tables: 0, rows: 0 });
  assert.ok(logs.some((l) => /no good backup/.test(l)), 'logged loudly');
  db.close();
});

test('new server: only the backup folder was copied over, index.db is missing: user data and the index snapshot come back', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const { db: db0 } = openIndexDb({ DatabaseSync, dir: src, log });
  schema(db0);
  fill(db0);
  snapshotIndex(db0, src, log);
  backupUserData(db0, src, log);
  db0.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  fs.cpSync(path.join(src, 'backup'), path.join(dir, 'backup'), { recursive: true });
  assert.equal(fs.existsSync(path.join(dir, 'index.db')), false);
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  assert.ok(recovery, 'a missing index.db next to a backup is a recovery, not a silent empty start');
  assert.match(recovery.reason, /missing/);
  assert.ok(recovery.snapshot && recovery.backup);
  schema(db);
  const r = restoreUserData(db, recovery.backup, log);
  assert.ok(r.rows >= 2);
  assert.equal(db.prepare("SELECT name FROM contracts WHERE address = '0xc0ffee'").get().name, 'OysBioTimelock');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM blocks').get().n, 3000, 'index comes from the snapshot');
  db.close();
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  assert.equal(openIndexDb({ DatabaseSync, dir: fresh, log }).recovery, null, 'a truly new explorer without backups starts normally');
});

test('runtime corruption errors are recognised (the explorer exits and recovers on restart)', () => {
  for (const m of ['database disk image is malformed', 'SQLITE_CORRUPT: x', 'file is not a database']) assert.ok(isCorruption(new Error(m)), m);
  assert.ok(!isCorruption(new Error('fetch failed')));
});

test('with an index snapshot: recovery starts from the snapshot (no rebuild from block 0), user data from the newer backup', () => {
  const { snapshotIndex } = require('../lib/dbsafety.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const { db: db0 } = openIndexDb({ DatabaseSync, dir, log });
  schema(db0);
  fill(db0);
  const snap = snapshotIndex(db0, dir, log);
  assert.ok(snap.bytes > 1000000, 'snapshot written');
  db0.prepare("INSERT INTO multisig_proposals VALUES ('0xh2', '0xsafe', 4, '{}', '0xowner', 'Newer than the snapshot', 3)").run();
  backupUserData(db0, dir, log);
  db0.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db0.close();
  damage.pages(path.join(dir, 'index.db'));
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  assert.equal(path.basename(recovery.snapshot), 'index-snapshot.db');
  schema(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM blocks').get().n, 3000, 'index restored from the snapshot');
  restoreUserData(db, recovery.backup, log);
  assert.equal(db.prepare("SELECT note FROM multisig_proposals WHERE safe_tx_hash = '0xh2'").get().note, 'Newer than the snapshot', 'user data newer than the snapshot is kept');
  assert.ok(logs.some((l) => /starts from snapshot/.test(l)));
  db.close();
});

test('daily copies are kept 14 days: older ones are removed, other files in the folder are left alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const daily = path.join(dir, 'backup', 'daily');
  fs.mkdirSync(daily, { recursive: true });
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  for (const n of [1, 13, 15, 40]) fs.writeFileSync(path.join(daily, `userdata-${day(n)}.db`), 'x');
  fs.writeFileSync(path.join(daily, 'notes.txt'), 'keep');
  const { db } = openIndexDb({ DatabaseSync, dir, log });
  schema(db);
  backupUserData(db, dir, log);
  const left = fs.readdirSync(daily).sort();
  assert.ok(left.includes(`userdata-${day(1)}.db`) && left.includes(`userdata-${day(13)}.db`), 'recent copies stay');
  assert.ok(!left.includes(`userdata-${day(15)}.db`) && !left.includes(`userdata-${day(40)}.db`), 'copies older than 14 days are removed');
  assert.ok(left.includes(`userdata-${day(0)}.db`), "today's copy is written");
  assert.ok(left.includes('notes.txt'));
  db.close();
});

test('chain reset: index, verified contracts, multisig data and reorg history are cleared; faucet limits and RPC history stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const { db } = openIndexDb({ DatabaseSync, dir, log });
  schema(db);
  db.exec('CREATE TABLE IF NOT EXISTS gov_events (id INTEGER PRIMARY KEY, block INTEGER, kind TEXT)');
  fill(db);
  db.prepare("INSERT INTO multisig_safes VALUES ('0xsafe', 7, '0xt')").run();
  db.prepare("INSERT INTO gov_events (block, kind) VALUES (8, 'CallScheduled')").run();
  db.prepare("INSERT INTO meta (k, v) VALUES ('genesis', '0xold')").run();
  clearChainData(db);
  const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  for (const t of ['blocks', 'contracts', 'multisig_safes', 'multisig_proposals', 'multisig_signatures', 'gov_events', 'reorg_log', 'meta']) assert.equal(n(t), 0, t);
  assert.equal(n('faucet_drips'), 1, 'faucet limits are about people, not the chain');
  assert.equal(n('rpc_checks'), 1, 'RPC availability history stays');
  db.close();
});

test('a backup made before a chain reset carries its genesis, so its chain-bound data is not shown on the new chain', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  const { db: db0 } = openIndexDb({ DatabaseSync, dir: src, log });
  schema(db0);
  fill(db0);
  db0.prepare("INSERT INTO meta (k, v) VALUES ('genesis', '0xold')").run();
  backupUserData(db0, src, log);
  db0.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dbsafety-'));
  fs.cpSync(path.join(src, 'backup'), path.join(dir, 'backup'), { recursive: true });
  fs.rmSync(path.join(dir, 'backup', 'index-snapshot.db'), { force: true });
  const { db, recovery } = openIndexDb({ DatabaseSync, dir, log });
  schema(db);
  restoreUserData(db, recovery.backup, log);
  assert.equal(db.prepare("SELECT v FROM meta WHERE k = 'genesis'").get().v, '0xold', 'the backup says which chain it belongs to');
  const nodeGenesis = '0xnew';
  const known = db.prepare("SELECT v FROM meta WHERE k = 'genesis'").get().v;
  if (known !== nodeGenesis) clearChainData(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contracts').get().n, 0, 'old verified source is not shown for the new chain');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM multisig_proposals').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM faucet_drips').get().n, 1);
  db.close();
});
