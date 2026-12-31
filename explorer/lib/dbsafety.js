const fs = require('node:fs');
const path = require('node:path');

const USER_TABLES = ['contracts', 'multisig_safes', 'multisig_proposals', 'multisig_signatures', 'faucet_drips', 'reorg_log', 'rpc_checks'];
const USER_META = ['status_since', 'genesis'];
const CHAIN_TABLES = ['txs', 'transfers', 'tokens', 'internal_txs', 'blocks', 'token_balances', 'accounts', 'contracts',
  'multisig_signatures', 'multisig_proposals', 'multisig_safes', 'multisig_owner_of', 'multisig_read', 'gov_events', 'reorg_log', 'meta'];
const q = (p) => "'" + String(p).replace(/'/g, "''") + "'";

function quickCheck(db) {
  const rows = db.prepare('PRAGMA quick_check').all();
  const bad = rows.map((r) => Object.values(r)[0]).filter((v) => v !== 'ok');
  return bad;
}

function goodBackup(DatabaseSync, file) {
  if (!fs.existsSync(file)) return false;
  try {
    const b = new DatabaseSync(file, { readOnly: true });
    const bad = quickCheck(b);
    b.close();
    return bad.length === 0;
  } catch {
    return false;
  }
}

function openIndexDb({ DatabaseSync, dir, log, check = process.env.EXPLORER_DB_CHECK !== 'off' }) {
  fs.mkdirSync(path.join(dir, 'backup'), { recursive: true });
  const file = path.join(dir, 'index.db');
  let db = null;
  let reason = null;
  const savedCopies = ['userdata.db', 'userdata.prev.db', 'index-snapshot.db', 'index-snapshot.prev.db'].some((n) => fs.existsSync(path.join(dir, 'backup', n)))
    || (process.env.EXPLORER_BACKUP_DIR ? fs.existsSync(path.join(process.env.EXPLORER_BACKUP_DIR, path.basename(dir), 'userdata.db')) : false);
  if (!fs.existsSync(file) && savedCopies) reason = 'index.db is missing and a backup exists (new server or lost disk)';
  if (!reason) try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL;');
    if (check && fs.existsSync(file)) {
      const bad = quickCheck(db);
      if (bad.length) reason = `integrity check failed: ${bad.slice(0, 3).join('; ')}`;
    }
  } catch (e) {
    reason = `cannot open: ${e.message}`;
  }
  if (!reason) return { db, recovery: null };

  try {
    if (db) db.close();
  } catch {
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const movedTo = `${file}.corrupt-${stamp}`;
  for (const ext of ['', '-wal', '-shm']) {
    if (fs.existsSync(file + ext)) fs.renameSync(file + ext, movedTo + ext);
  }
  const candidates = [
    path.join(dir, 'backup', 'userdata.db'),
    path.join(dir, 'backup', 'userdata.prev.db'),
    ...(fs.existsSync(path.join(dir, 'backup', 'daily')) ? fs.readdirSync(path.join(dir, 'backup', 'daily')).filter((n) => /^userdata-\d{4}-\d{2}-\d{2}\.db$/.test(n)).sort().reverse().map((n) => path.join(dir, 'backup', 'daily', n)) : []),
    ...(process.env.EXPLORER_BACKUP_DIR ? [path.join(process.env.EXPLORER_BACKUP_DIR, path.basename(dir), 'userdata.db')] : []),
  ];
  let backup = candidates.find((c) => goodBackup(DatabaseSync, c)) || null;
  const snapshots = [
    path.join(dir, 'backup', 'index-snapshot.db'),
    path.join(dir, 'backup', 'index-snapshot.prev.db'),
    ...(process.env.EXPLORER_BACKUP_DIR ? [path.join(process.env.EXPLORER_BACKUP_DIR, path.basename(dir), 'index-snapshot.db')] : []),
  ];
  const snapshot = snapshots.find((c) => goodBackup(DatabaseSync, c)) || null;
  if (backup) {
    const keep = path.join(dir, 'backup', `userdata.pre-recovery-${stamp}.db`);
    fs.copyFileSync(backup, keep);
    backup = keep;
  }
  if (snapshot) fs.copyFileSync(snapshot, file);
  log(`WARNING: index.db is damaged (${reason}). Moved to ${path.basename(movedTo)}; the index ${snapshot ? `starts from snapshot ${path.relative(dir, snapshot)} and catches up from the chain` : 'is rebuilt from block 0'}; user data restored from ${backup ? path.relative(dir, backup) : '(no good backup)'}.`);
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  return { db, recovery: { at: Math.floor(Date.now() / 1000), reason, movedTo, backup, snapshot } };
}

function clearChainData(db) {
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const t of CHAIN_TABLES) if (have.has(t)) db.exec(`DELETE FROM ${t}`);
}

const tableCols = (db, schema, t) => db.prepare(`PRAGMA ${schema}.table_info(${t})`).all().map((c) => c.name);

function restoreUserData(db, backupFile, log) {
  if (!backupFile) return { tables: 0, rows: 0 };
  db.exec(`ATTACH DATABASE ${q(backupFile)} AS b`);
  let tables = 0;
  let rows = 0;
  try {
    db.exec('BEGIN');
    for (const t of USER_TABLES) {
      const have = tableCols(db, 'main', t);
      const from = tableCols(db, 'b', t);
      if (!have.length || !from.length) continue;
      const cols = have.filter((c) => from.includes(c)).map((c) => `"${c}"`).join(', ');
      const keyed = db.prepare(`PRAGMA main.table_info(${t})`).all().some((c) => c.pk > 0);
      if (!keyed) db.exec(`DELETE FROM main.${t}`);
      const r = db.prepare(`INSERT OR REPLACE INTO main.${t} (${cols}) SELECT ${cols} FROM b.${t}`).run();
      tables++;
      rows += Number(r.changes || 0);
    }
    if (tableCols(db, 'b', 'meta_backup').length) {
      db.exec(`INSERT OR REPLACE INTO main.meta (k, v) SELECT k, v FROM b.meta_backup WHERE k IN (${USER_META.map(q).join(', ')})`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('DETACH DATABASE b');
  }
  log(`User data restored: ${rows} rows from ${tables} tables (${path.basename(backupFile)}).`);
  return { tables, rows };
}

function backupUserData(db, dir, log) {
  const out = path.join(dir, 'backup');
  fs.mkdirSync(out, { recursive: true });
  const tmp = path.join(out, `userdata.db.tmp-${process.pid}`);
  for (const ext of ['', '-journal']) if (fs.existsSync(tmp + ext)) fs.rmSync(tmp + ext);
  db.exec(`ATTACH DATABASE ${q(tmp)} AS b`);
  let rows = 0;
  try {
    for (const t of USER_TABLES) {
      if (!tableCols(db, 'main', t).length) continue;
      db.exec(`CREATE TABLE b.${t} AS SELECT * FROM main.${t}`);
      rows += db.prepare(`SELECT COUNT(*) AS n FROM b.${t}`).get().n;
    }
    db.exec(`CREATE TABLE b.meta_backup AS SELECT k, v FROM main.meta WHERE k IN (${USER_META.map(q).join(', ')})`);
    db.exec(`CREATE TABLE b.backup_info AS SELECT ${Math.floor(Date.now() / 1000)} AS at, ${rows} AS rows`);
  } finally {
    db.exec('DETACH DATABASE b');
  }
  const final = path.join(out, 'userdata.db');
  if (fs.existsSync(final)) fs.renameSync(final, path.join(out, 'userdata.prev.db'));
  fs.renameSync(tmp, final);
  const daily = path.join(out, 'daily');
  fs.mkdirSync(daily, { recursive: true });
  const today = path.join(daily, `userdata-${new Date().toISOString().slice(0, 10)}.db`);
  if (!fs.existsSync(today)) fs.copyFileSync(final, today);
  for (const name of fs.readdirSync(daily)) {
    const m = name.match(/^userdata-(\d{4}-\d{2}-\d{2})\.db$/);
    if (m && Date.now() - Date.parse(m[1]) > 14 * 86400000) fs.rmSync(path.join(daily, name));
  }
  const extra = process.env.EXPLORER_BACKUP_DIR;
  if (extra) {
    try {
      const d = path.join(extra, path.basename(dir));
      fs.mkdirSync(d, { recursive: true });
      fs.copyFileSync(final, path.join(d, 'userdata.db.tmp'));
      fs.renameSync(path.join(d, 'userdata.db.tmp'), path.join(d, 'userdata.db'));
    } catch (e) {
      log(`Backup to EXPLORER_BACKUP_DIR failed: ${e.message}`);
    }
  }
  return { at: Math.floor(Date.now() / 1000), rows, file: final };
}

function snapshotIndex(db, dir, log) {
  const out = path.join(dir, 'backup');
  fs.mkdirSync(out, { recursive: true });
  const tmp = path.join(out, `index-snapshot.db.tmp-${process.pid}`);
  if (fs.existsSync(tmp)) fs.rmSync(tmp);
  const t0 = Date.now();
  db.exec(`VACUUM INTO ${q(tmp)}`);
  const final = path.join(out, 'index-snapshot.db');
  if (fs.existsSync(final)) fs.renameSync(final, path.join(out, 'index-snapshot.prev.db'));
  fs.renameSync(tmp, final);
  const extra = process.env.EXPLORER_BACKUP_DIR;
  if (extra) {
    try {
      const d = path.join(extra, path.basename(dir));
      fs.mkdirSync(d, { recursive: true });
      fs.copyFileSync(final, path.join(d, 'index-snapshot.db.tmp'));
      fs.renameSync(path.join(d, 'index-snapshot.db.tmp'), path.join(d, 'index-snapshot.db'));
    } catch (e) {
      log(`Snapshot to EXPLORER_BACKUP_DIR failed: ${e.message}`);
    }
  }
  return { at: Math.floor(Date.now() / 1000), bytes: fs.statSync(final).size, ms: Date.now() - t0 };
}

function startBackups({ db, dir, log, minutes = Number(process.env.EXPLORER_BACKUP_MINUTES) || 10, snapshotHours = process.env.EXPLORER_SNAPSHOT_HOURS != null ? Number(process.env.EXPLORER_SNAPSHOT_HOURS) : 6, canSnapshot = () => true, now = Date.now }) {
  const state = { last: null, error: null, snapshot: null, snapshotError: null };
  const snap = () => {
    if (!snapshotHours || !canSnapshot()) return;
    try {
      state.snapshot = snapshotIndex(db, dir, log);
      state.snapshotError = null;
    } catch (e) {
      state.snapshotError = e.message;
      log(`Index snapshot failed: ${e.message}`);
    }
  };
  if (snapshotHours) {
    setTimeout(snap, 120000).unref();
    setInterval(snap, snapshotHours * 3600000).unref();
  }
  let pending = null;
  // the copy is made on the thread that serves visitors: one that takes long is made less often (at most a sixtieth of the time)
  let notBefore = 0;
  const due = () => { if (now() >= notBefore) run(); };
  const run = () => {
    const began = now();
    try {
      state.last = backupUserData(db, dir, log);
      state.error = null;
    } catch (e) {
      state.error = e.message;
      log(`User data backup failed: ${e.message}`);
    }
    const took = now() - began;
    notBefore = took > 1000 ? now() + 60 * took : 0;
  };
  setTimeout(due, 15000).unref();
  setInterval(due, minutes * 60000).unref();
  return {
    touch() {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        due();
      }, 30000);
      pending.unref();
    },
    runNow: run,
    snapshotNow: snap,
    status: () => ({
      lastBackupAt: state.last ? state.last.at : null, rows: state.last ? state.last.rows : null, error: state.error, everyMinutes: minutes, offServer: !!process.env.EXPLORER_BACKUP_DIR,
      lastSnapshotAt: state.snapshot ? state.snapshot.at : null, snapshotBytes: state.snapshot ? state.snapshot.bytes : null, snapshotMs: state.snapshot ? state.snapshot.ms : null, snapshotError: state.snapshotError, snapshotEveryHours: snapshotHours,
    }),
  };
}

const isCorruption = (e) => /malformed|SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|disk image/i.test(String((e && e.message) || e));

module.exports = { openIndexDb, restoreUserData, backupUserData, snapshotIndex, startBackups, isCorruption, clearChainData, USER_TABLES, CHAIN_TABLES };
