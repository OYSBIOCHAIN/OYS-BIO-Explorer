'use strict';

const WINDOWS = {
  '24h': { seconds: 86400, cell: 1800 },
  '7d': { seconds: 7 * 86400, cell: 7200 },
  '30d': { seconds: 30 * 86400, cell: 8 * 3600 },
};

const WINDOW_NAMES = Object.keys(WINDOWS);

/** readOnly: only performance(), on a connection that may not write (lib/heavy.js works it out away from the visitors). */
function createValidatorStats({ db, rpc, rpcBatch, hex, clique, log, readOnly = false }) {
  if (!readOnly) db.exec(`CREATE TABLE IF NOT EXISTS signer_sets (from_block INTEGER PRIMARY KEY, signers TEXT NOT NULL)`);
  const Q = {
    sets: db.prepare('SELECT from_block, signers FROM signer_sets ORDER BY from_block'),
    setAt: db.prepare('SELECT signers FROM signer_sets WHERE from_block <= ? ORDER BY from_block DESC LIMIT 1'),
    insSet: db.prepare('INSERT OR REPLACE INTO signer_sets (from_block, signers) VALUES (?, ?)'),
    dropSets: db.prepare('DELETE FROM signer_sets WHERE from_block > ?'),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    voteBlocks: db.prepare('SELECT number FROM blocks WHERE vote_addr IS NOT NULL AND number > ? AND number <= ? ORDER BY number LIMIT 500'),
    firstAfter: db.prepare('SELECT MIN(number) AS n FROM blocks WHERE ts >= ?'),
    lastBlock: db.prepare('SELECT number, ts FROM blocks ORDER BY number DESC LIMIT 1'),
    blockTs: db.prepare('SELECT ts FROM blocks WHERE number = ?'),
    slots: db.prepare(`SELECT number % ? AS slot, signer, inturn, p1, p2, p3, COUNT(*) AS c FROM (
        SELECT number, signer, inturn, LAG(signer, 1) OVER w AS p1, LAG(signer, 2) OVER w AS p2, LAG(signer, 3) OVER w AS p3
        FROM blocks WHERE number BETWEEN ? AND ? WINDOW w AS (ORDER BY number)
      ) WHERE number >= ? GROUP BY slot, signer, inturn, p1, p2, p3`),
    fallback: db.prepare(`SELECT signer, COUNT(*) AS c FROM (
        SELECT signer, number, ts - LAG(ts) OVER (ORDER BY number) AS gap FROM blocks WHERE number BETWEEN ? AND ?
      ) WHERE number > ? AND gap >= ? GROUP BY signer`),
    gaps: db.prepare(`SELECT number, ts, nnum, nts FROM (
        SELECT number, ts, LEAD(number) OVER (ORDER BY number) AS nnum, LEAD(ts) OVER (ORDER BY number) AS nts
        FROM blocks WHERE signer = ? AND number BETWEEN ? AND ?
      ) WHERE nts - ts > ? AND nnum - number - 1 >= ?`),
    firstLast: db.prepare('SELECT MIN(number) AS first, MAX(number) AS last FROM blocks WHERE signer = ? AND number BETWEEN ? AND ?'),
    cells: db.prepare('SELECT CAST((ts - ?) / ? AS INTEGER) AS cell, COUNT(*) AS c FROM blocks WHERE number BETWEEN ? AND ? GROUP BY cell'),
    votes: db.prepare(`SELECT number, ts, signer, vote_addr, vote_auth FROM blocks WHERE vote_addr IS NOT NULL
      ORDER BY number DESC LIMIT ? OFFSET ?`),
    voteCount: db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE vote_addr IS NOT NULL'),
  };
  const norm = (list) => [...new Set((list || []).map((a) => a.toLowerCase()))].sort();

  let syncing = false;
  let missing = { block: -1, tries: 0 }; // a vote whose list the node did not give
  const MAX_TRIES = 200;
  async function syncSignerSets(indexed) {
    if (syncing || indexed < 0) return;
    syncing = true;
    try {
      if (!Q.sets.all().length) Q.insSet.run(0, JSON.stringify(norm(await rpc('clique_getSigners', ['0x0']))));
      let checked = Number(Q.meta.get('signer_sets_checked')?.v ?? 0);
      for (let round = 0; round < 20 && checked < indexed; round++) {
        const nums = Q.voteBlocks.all(checked, indexed).map((r) => r.number);
        if (!nums.length) {
          checked = indexed;
          break;
        }
        const sets = await rpcBatch(nums.map((n) => ['clique_getSigners', [hex(n)]]), true);
        // A list that is missing is asked for again in the next rounds, not passed over: the change after that vote would be lost. Only
        // a node that never gives it is not waited for.
        let ok = sets.findIndex((s) => !s);
        if (ok < 0) ok = nums.length;
        else {
          missing = { block: nums[ok], tries: missing.block === nums[ok] ? missing.tries + 1 : 1 };
          if (missing.tries >= MAX_TRIES) {
            log(`The validator list after block ${nums[ok]} cannot be read from the node; left out.`);
            ok++;
          }
        }
        db.exec('BEGIN');
        try {
          nums.slice(0, ok).forEach((n, i) => {
            if (!sets[i]) return;
            const now = JSON.stringify(norm(sets[i]));
            const before = Q.setAt.get(n)?.signers;
            if (now !== before) {
              Q.insSet.run(n + 1, now);
              log(`The validator list changed after block ${n}: ${JSON.parse(now).length} validators`);
            }
          });
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        if (ok < nums.length) {
          checked = nums[ok] - 1;
          break;
        }
        checked = nums[nums.length - 1];
        if (nums.length < 500) checked = indexed;
      }
      Q.setMeta.run('signer_sets_checked', String(checked));
    } finally {
      syncing = false;
    }
  }
  function onRewind(back) {
    Q.dropSets.run(back + 1);
    const checked = Number(Q.meta.get('signer_sets_checked')?.v ?? 0);
    if (checked > back) Q.setMeta.run('signer_sets_checked', String(Math.max(0, back)));
  }
  function onReset() {
    db.exec('DELETE FROM signer_sets');
  }
  function segments(from, to) {
    const rows = Q.sets.all();
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const start = rows[i].from_block;
      const end = i + 1 < rows.length ? rows[i + 1].from_block - 1 : Infinity;
      const a = Math.max(start, from);
      const b = Math.min(end, to);
      if (a <= b) out.push({ from: a, to: b, signers: JSON.parse(rows[i].signers) });
    }
    return out;
  }
  function setChanges() {
    const rows = Q.sets.all();
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const a = JSON.parse(rows[i - 1].signers);
      const b = JSON.parse(rows[i].signers);
      const block = rows[i].from_block - 1;
      out.push({
        block, timestamp: Q.blockTs.get(block)?.ts ?? null,
        added: b.filter((x) => !a.includes(x)), removed: a.filter((x) => !b.includes(x)), validators: b.length,
      });
    }
    return out.reverse();
  }

  function performance(windowKey) {
    if (!WINDOW_NAMES.includes(windowKey)) throw new Error('The window is 24h, 7d or 30d.');
    const W = WINDOWS[windowKey];

    const nowTs = Math.floor(Date.now() / 1000);
    const startTs = nowTs - W.seconds;
    const last = Q.lastBlock.get();
    const from = Q.firstAfter.get(startTs)?.n;
    const value = { window: windowKey, seconds: W.seconds, cellSeconds: W.cell, start: startTs, end: nowTs, blocks: 0, validators: [] };
    if (!last || from == null) return value;
    const to = last.number;
    value.blocks = to - from + 1;
    value.fromBlock = from;
    value.toBlock = to;
    const segs = segments(from, to);
    const fb = (clique.period || 3) + (clique.fallbackDelay || 0);
    const stats = new Map();
    const st = (a) => {
      if (!stats.has(a)) stats.set(a, { address: a, sealed: 0, inturnSealed: 0, slots: 0, missedSlots: 0, fallbackSealed: 0, inSetSeconds: 0, offline: [] });
      return stats.get(a);
    };
    for (const s of segs) {
      const n = s.signers.length;
      if (!n) continue;
      const recent = Math.floor(n / 2);
      for (const r of Q.slots.all(n, Math.max(0, s.from - 3), s.to, s.from)) {
        const owner = s.signers[r.slot];
        if (r.signer) {
          const x = st(r.signer);
          x.sealed += r.c;
          if (r.inturn) x.inturnSealed += r.c;
        }
        if (owner) {
          const excused = [r.p1, r.p2, r.p3].slice(0, recent).includes(owner);
          if (excused && r.signer !== owner) continue;
          const o = st(owner);
          o.slots += r.c;
          if (r.signer !== owner) o.missedSlots += r.c;
        }
      }
      for (const a of s.signers) st(a);
    }
    if (clique.fallbackDelay) for (const r of Q.fallback.all(Math.max(0, from - 1), to, from - 1, fb)) if (r.signer) st(r.signer).fallbackSealed += r.c;

    for (const s of segs) {
      const n = s.signers.length;
      const gap = Math.max(60, n * (clique.period || 3) * 4);
      const segStartTs = Math.max(startTs, Q.blockTs.get(s.from)?.ts ?? startTs);
      const segEndTs = s.to === to ? nowTs : Q.blockTs.get(s.to)?.ts ?? nowTs;
      for (const a of s.signers) {
        const x = st(a);
        x.inSetSeconds += Math.max(0, segEndTs - segStartTs);
        const fl = Q.firstLast.get(a, s.from, s.to);
        const firstTs = fl.first != null ? Q.blockTs.get(fl.first).ts : null;
        const lastTs = fl.last != null ? Q.blockTs.get(fl.last).ts : null;
        if (firstTs == null) {
          if (s.to - s.from + 1 >= n) x.offline.push({ from: segStartTs, to: segEndTs, blocksMissed: s.to - s.from + 1, ongoing: s.to === to });
          continue;
        }
        if (firstTs - segStartTs > gap && fl.first - s.from >= n) x.offline.push({ from: segStartTs, to: firstTs, blocksMissed: fl.first - s.from });
        for (const g of Q.gaps.all(a, s.from, s.to, gap, n)) x.offline.push({ from: g.ts, to: g.nts, blocksMissed: g.nnum - g.number - 1 });
        const tail = s.to === to ? nowTs : segEndTs;
        if (tail - lastTs > gap && s.to - fl.last >= n) x.offline.push({ from: lastTs, to: tail, blocksMissed: s.to - fl.last, ongoing: s.to === to });
      }
    }

    const nCells = Math.ceil(W.seconds / W.cell);
    const chainCells = new Array(nCells).fill(0);
    for (const r of Q.cells.all(startTs, W.cell, from, to)) if (r.cell >= 0 && r.cell < nCells) chainCells[r.cell] = r.c;
    const cellOf = (ts) => Math.floor((ts - startTs) / W.cell);
    const inSetCells = (a) => {
      const mask = new Array(nCells).fill(false);
      for (const s of segs) {
        if (!s.signers.includes(a)) continue;
        const sTs = Math.max(startTs, Q.blockTs.get(s.from)?.ts ?? startTs);
        const eTs = s.to === to ? nowTs : Q.blockTs.get(s.to)?.ts ?? nowTs;
        for (let c = Math.max(0, cellOf(sTs)); c <= Math.min(nCells - 1, cellOf(eTs)); c++) mask[c] = true;
      }
      return mask;
    };
    const current = segs.length ? segs[segs.length - 1].signers : [];
    const dataStart = Math.max(0, cellOf(Q.blockTs.get(from)?.ts ?? startTs));
    for (const x of stats.values()) {
      const off = new Array(nCells).fill(0);
      let offSeconds = 0;
      for (const p of x.offline) {
        const a = Math.max(p.from, startTs);
        const b = Math.min(p.to, nowTs);
        if (b <= a) continue;
        offSeconds += b - a;
        for (let c = cellOf(a); c <= Math.min(nCells - 1, cellOf(b - 1)); c++) {
          const cs = startTs + c * W.cell;
          off[c] += Math.max(0, Math.min(b, cs + W.cell) - Math.max(a, cs));
        }
      }
      const mask = inSetCells(x.address);
      x.cells = off.map((o, c) => (c < dataStart ? null : !mask[c] ? -2 : chainCells[c] === 0 ? -1 : +Math.max(0, 1 - o / W.cell).toFixed(3)));
      x.uptime = x.inSetSeconds ? +Math.max(0, 1 - offSeconds / x.inSetSeconds).toFixed(4) : null;
      x.offlineSeconds = offSeconds;
      x.fillRate = x.slots ? +(1 - x.missedSlots / x.slots).toFixed(4) : null;
      x.share = value.blocks ? +(x.sealed / value.blocks).toFixed(4) : 0;
      x.current = current.includes(x.address);
      x.offline = x.offline.sort((p, q) => q.from - p.from).slice(0, 20);
    }
    value.validators = [...stats.values()].sort((p, q) => Number(q.current) - Number(p.current) || q.sealed - p.sealed);
    value.chainCells = chainCells;
    return value;
  }

  function votes(page, pageSize) {
    const rows = Q.votes.all(pageSize, (page - 1) * pageSize).map((v) => ({
      block: v.number, timestamp: v.ts, voter: v.signer, address: v.vote_addr, authorize: !!v.vote_auth,
    }));
    return { total: Q.voteCount.get().n, page, pageSize, votes: rows, changes: setChanges() };
  }

  return { syncSignerSets, onRewind, onReset, performance, votes, segments, WINDOWS };
}

module.exports = { createValidatorStats };
