'use strict';
// Long reads of the index, away from the thread that answers visitors (audit of 21 December 2026): the validator statistics of
// weeks and the owners of a collection with very many transfers took seconds, and every page of every site waited for them. One
// worker with its own read-only connection works one question after the other; an answer is kept, the longer it took the longer.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const ZERO = '0x0000000000000000000000000000000000000000';
// the current holder of every token of a collection (the recipient of its last transfer). Events cost their sender next to
// nothing, so only the newest MAX_TRANSFERS of a collection are read.
const MAX_TRANSFERS = 300_000;
const OWNERS = `SELECT token_id, recipient AS owner FROM (
                  SELECT token_id, recipient, ROW_NUMBER() OVER (PARTITION BY token_id ORDER BY block DESC, log_idx DESC) AS rn
                  FROM (SELECT token_id, recipient, block, log_idx FROM transfers
                        WHERE token = ? AND value IS NULL AND token_id IS NOT NULL ORDER BY block DESC LIMIT ${MAX_TRANSFERS})
                ) WHERE rn = 1 AND recipient != '${ZERO}'`;
const JOBS = {
  // the first `limit` tokens by number with their holders, and the counts of the whole collection
  owners(db, { token, limit }) {
    const rows = db.prepare(`${OWNERS} ORDER BY LENGTH(token_id), token_id LIMIT ?`).all(token, limit + 1).map((r) => ({ token_id: r.token_id, owner: r.owner }));
    if (rows.length <= limit) return { rows, items: rows.length, owners: new Set(rows.map((r) => r.owner)).size };
    const n = db.prepare(`SELECT COUNT(*) AS items, COUNT(DISTINCT owner) AS owners FROM (${OWNERS})`).get(token);
    return { rows: rows.slice(0, limit), items: n.items, owners: n.owners };
  },
  // the counts and the first token of many collections at once (the list of the NFT market)
  // At most budgetMs of work in one go, far below the worker's time limit: the collections that are left get no entry and come
  // first the next time (internal review, 21 December 2026, L11: 500 large collections kept the worker busy until its limit,
  // nothing was kept, and the next visitor started it again)
  counts(db, { tokens, budgetMs = 30_000 }) {
    const n = db.prepare(`SELECT COUNT(*) AS items, COUNT(DISTINCT owner) AS owners FROM (${OWNERS})`);
    const first = db.prepare(`${OWNERS} ORDER BY LENGTH(token_id), token_id LIMIT 1`);
    const out = {}, t0 = Date.now();
    for (const t of tokens) {
      if (Date.now() - t0 > budgetMs) break;
      const c = n.get(t);
      out[t] = { items: c.items, owners: c.owners, first: c.items ? first.get(t).token_id : null };
    }
    return out;
  },
  // the list of tokens, the most used first
  tokens(db, { limit }) {
    return db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM transfers x WHERE x.token = t.address) AS transfers,
                         (SELECT COUNT(*) FROM token_balances b WHERE b.token = t.address AND b.rank_key IS NOT NULL) AS holders
                       FROM tokens t ORDER BY transfers DESC, first_block ASC LIMIT ?`).all(limit).map((r) => ({ ...r }));
  },
  performance(db, { window, clique }) {
    return require('./validators.js').createValidatorStats({ db, clique, readOnly: true }).performance(window);
  },
};

/** file: the index on disk (a worker reads it), or db alone (tests with a database in memory: read here). */
function createHeavy({ file = null, db = null, log = () => {}, timeoutMs = 120_000, maxWaiting = 200 }) {
  let worker = null, running = null;
  const queue = [];
  function fail(e) {
    const r = running;
    running = null;
    if (worker) { worker.removeAllListeners(); worker.terminate().catch(() => {}); worker = null; }
    if (r) { clearTimeout(r.timer); r.reject(e); }
    next();
  }
  function next() {
    if (running || !queue.length) return;
    running = queue.shift();
    if (!worker) {
      worker = new Worker(__filename, { workerData: { heavy: file }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
      worker.on('message', (m) => {
        const r = running;
        if (!r) return;
        running = null;
        clearTimeout(r.timer);
        if (m.error) r.reject(new Error(m.error));
        else r.resolve({ value: m.value, ms: m.ms });
        next();
      });
      worker.on('error', (e) => { log(`long reads: ${e.message}`); fail(new Error('This took too much work. Try again later.')); });
      worker.on('exit', () => fail(new Error('This took too much work. Try again later.')));
      worker.unref(); // after the listeners: they would hold the process
    }
    running.timer = setTimeout(() => fail(new Error('This took too long. Try again later.')), timeoutMs);
    worker.postMessage({ name: running.name, args: running.args });
  }
  function run(name, args) {
    if (!file) {
      const t = Date.now();
      return Promise.resolve().then(() => ({ value: JOBS[name](db, args), ms: Date.now() - t }));
    }
    if (queue.length >= maxWaiting) return Promise.reject(new Error('The server is busy. Try again in a moment.'));
    return new Promise((resolve, reject) => { queue.push({ name, args, resolve, reject }); next(); });
  }

  // one kept answer for each key: fresh for `ttl` and at least twenty times as long as it took; after that the old one is
  // still given while a new one is worked out (never two at once for one key)
  const kept = new Map();
  function ask(key, name, args, ttl) {
    const k = kept.get(key);
    if (k && k.value !== undefined && Date.now() - k.at < Math.max(ttl, 20 * k.ms)) return Promise.resolve(k.value);
    const entry = k || {};
    if (!k) {
      if (kept.size > 2000) kept.delete(kept.keys().next().value);
      kept.set(key, entry);
    }
    // a job that failed is not started again for `ttl`: a visitor cannot keep the worker busy with one that never ends
    if (!entry.pending && entry.value === undefined && entry.failed && Date.now() - entry.failed.at < ttl) return Promise.reject(entry.failed.error);
    if (!entry.pending) {
      entry.pending = run(name, args).then((r) => { Object.assign(entry, { value: r.value, ms: r.ms, at: Date.now(), failed: null }); return r.value; },
        (e) => { entry.failed = { at: Date.now(), error: e }; throw e; }).finally(() => { entry.pending = null; });
      entry.pending.catch(() => {});
    }
    return entry.value !== undefined ? Promise.resolve(entry.value) : entry.pending;
  }
  const forget = () => kept.clear();
  return { ask, forget };
}

if (!isMainThread && workerData && workerData.heavy) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(workerData.heavy, { readOnly: true });
  parentPort.on('message', ({ name, args }) => {
    const t = Date.now();
    try {
      parentPort.postMessage({ value: JOBS[name](db, args), ms: Date.now() - t });
    } catch (e) {
      parentPort.postMessage({ error: e.message });
    }
  });
}

module.exports = { createHeavy };
