'use strict';
// Chain statistics (2 December 2026): one answer for the explorer's Stats page with the
// network right now (transactions a second over the last five minutes, the time between blocks, gas prices), the totals
// since block 0, a row per UTC day over the chosen window (blocks, transactions by kind, fees and the burned base fee,
// gas, active and new addresses, new and verified contracts, token transfers and new tokens), the same window's sums
// against the window before it, and the top lists of the window (gas spenders, gas-heavy contracts, busiest contracts,
// most moved tokens). Everything comes from this explorer's own index; an answer is kept five minutes per window.
//   GET /api/chainstats?days=7|30|90|365|all

const WINDOWS = { 7: 7, 30: 30, 90: 90, 365: 365, all: 0 };
const TTL_MS = 5 * 60 * 1000;
const DAY = 86400;
const WEI = 1e18;

function createChainStats({ db, rpc, labelFor, network, signers = async () => [], now = () => Date.now() }) {
  const cache = new Map();
  const q = {
    firstTs: db.prepare('SELECT MIN(ts) AS t FROM blocks WHERE number > 0'),
    blocksByDay: db.prepare('SELECT ts / 86400 AS d, COUNT(*) AS n FROM blocks WHERE ts >= ? AND ts < ? GROUP BY d'),
    txsByDay: db.prepare(`SELECT ts / 86400 AS d, COUNT(*) AS n,
        SUM(CASE WHEN contract IS NOT NULL THEN 1 ELSE 0 END) AS deploys,
        SUM(CASE WHEN contract IS NULL AND method IS NULL THEN 1 ELSE 0 END) AS coin,
        SUM(CASE WHEN status = 0 THEN 1 ELSE 0 END) AS failed,
        SUM(CAST(fee AS REAL)) AS fees, SUM(CAST(burned AS REAL)) AS burned, SUM(CAST(gas_used AS INTEGER)) AS gas,
        COUNT(DISTINCT sender) AS active
      FROM txs WHERE ts >= ? AND ts < ? GROUP BY d`),
    coinFee: db.prepare('SELECT AVG(CAST(fee AS REAL)) AS f FROM txs WHERE ts >= ? AND ts < ? AND contract IS NULL AND method IS NULL AND status = 1'),
    activeWindow: db.prepare('SELECT COUNT(DISTINCT sender) AS n FROM txs WHERE ts >= ? AND ts < ?'),
    firstSeen: db.prepare(`SELECT f / 86400 AS d, COUNT(*) AS n FROM (
        SELECT a, MIN(ts) AS f FROM (
          SELECT sender AS a, ts FROM txs
          UNION ALL SELECT recipient AS a, ts FROM txs WHERE recipient IS NOT NULL
          UNION ALL SELECT recipient AS a, ts FROM transfers WHERE recipient IS NOT NULL
        ) GROUP BY a
      ) WHERE f >= ? AND f < ? GROUP BY d`),
    internalCreates: db.prepare("SELECT ts / 86400 AS d, COUNT(*) AS n FROM internal_txs WHERE type IN ('CREATE', 'CREATE2') AND error IS NULL AND ts >= ? AND ts < ? GROUP BY d"),
    verifiedByDay: db.prepare('SELECT verified_at / 86400 AS d, COUNT(*) AS n FROM contracts WHERE verified_at >= ? AND verified_at < ? GROUP BY d'),
    transfersByDay: db.prepare('SELECT ts / 86400 AS d, COUNT(*) AS n FROM transfers WHERE ts >= ? AND ts < ? GROUP BY d'),
    newTokens: db.prepare('SELECT b.ts / 86400 AS d, COUNT(*) AS n FROM tokens t JOIN blocks b ON b.number = t.first_block WHERE b.ts >= ? AND b.ts < ? GROUP BY d'),
    spenders: db.prepare('SELECT sender AS a, SUM(CAST(fee AS REAL)) AS fees, COUNT(*) AS n FROM txs WHERE ts >= ? AND ts < ? GROUP BY sender ORDER BY fees DESC LIMIT 10'),
    guzzlers: db.prepare(`SELECT recipient AS a, SUM(CAST(gas_used AS INTEGER)) AS gas, SUM(CAST(fee AS REAL)) AS fees, COUNT(*) AS n FROM txs
      WHERE ts >= ? AND ts < ? AND recipient IS NOT NULL AND method IS NOT NULL GROUP BY recipient ORDER BY gas DESC LIMIT 10`),
    busiest: db.prepare(`SELECT recipient AS a, COUNT(*) AS n, COUNT(DISTINCT sender) AS callers FROM txs
      WHERE ts >= ? AND ts < ? AND recipient IS NOT NULL AND method IS NOT NULL AND status = 1 GROUP BY recipient ORDER BY n DESC LIMIT 10`),
    topTokens: db.prepare(`SELECT t.token AS a, COUNT(*) AS n, COUNT(DISTINCT t.sender) + 0 AS senders FROM transfers t
      WHERE t.ts >= ? AND t.ts < ? GROUP BY t.token ORDER BY n DESC LIMIT 10`),
    holders: db.prepare('SELECT COUNT(*) AS n FROM token_balances WHERE token = ? AND rank_key IS NOT NULL'),
    token: db.prepare('SELECT name, symbol, kind, decimals FROM tokens WHERE address = ?'),
    verified: db.prepare('SELECT name, match FROM contracts WHERE address = ?'),
    totals: db.prepare(`SELECT COUNT(*) AS txs, SUM(CASE WHEN contract IS NOT NULL THEN 1 ELSE 0 END) AS deploys,
        SUM(CASE WHEN contract IS NULL AND method IS NULL THEN 1 ELSE 0 END) AS coin, SUM(CAST(fee AS REAL)) AS fees, SUM(CAST(burned AS REAL)) AS burned FROM txs`),
    totalInternalCreates: db.prepare("SELECT COUNT(*) AS n FROM internal_txs WHERE type IN ('CREATE', 'CREATE2') AND error IS NULL"),
    totalAccounts: db.prepare('SELECT COUNT(*) AS n FROM accounts'),
    totalTokens: db.prepare('SELECT COUNT(*) AS n FROM tokens'),
    totalVerified: db.prepare('SELECT COUNT(*) AS n FROM contracts'),
    totalTransfers: db.prepare('SELECT COUNT(*) AS n FROM transfers'),
    lastBlocks: db.prepare('SELECT number, ts FROM blocks ORDER BY number DESC LIMIT 200'),
    recentTxs: db.prepare('SELECT COUNT(*) AS n FROM txs WHERE ts >= ?'),
  };
  const map = (rows) => new Map(rows.map((r) => [Number(r.d), r]));
  const n0 = (v) => (v == null ? 0 : Number(v));
  const pct = (a, b) => (b > 0 ? ((a - b) / b) * 100 : null);
  const name = (a) => {
    if (!a) return null;
    const l = labelFor(a, null);
    if (l) return l;
    const v = q.verified.get(a);
    return v && v.name ? String(v.name).slice(0, 60) : null;
  };

  async function gasNow() {
    try {
      const h = await rpc('eth_feeHistory', ['0x14', 'latest', [10, 50, 90]]);
      const base = h && Array.isArray(h.baseFeePerGas) ? Number(BigInt(h.baseFeePerGas[h.baseFeePerGas.length - 1])) : 0;
      const tips = [0, 1, 2].map((k) => {
        const vals = (h.reward || []).map((r) => Number(BigInt(r[k] || '0x0'))).filter((x) => Number.isFinite(x));
        vals.sort((a, b) => a - b);
        return vals.length ? vals[Math.floor(vals.length / 2)] : 0;
      });
      const g = (w) => w / 1e9;
      return { base: g(base), slow: g(base + tips[0]), average: g(base + tips[1]), fast: g(base + tips[2]) };
    } catch {
      return null;
    }
  }

  function window(from, to) {
    const tx = q.txsByDay.all(from, to);
    const sum = (k) => tx.reduce((s, r) => s + n0(r[k]), 0);
    const txs = sum('n');
    const fees = sum('fees') / WEI;
    const gas = sum('gas');
    const blocks = q.blocksByDay.all(from, to).reduce((s, r) => s + n0(r.n), 0);
    const coinFee = n0(q.coinFee.get(from, to).f) / WEI;
    return {
      blocks, txs, fees, burned: sum('burned') / WEI, gas,
      avgFee: txs ? fees / txs : 0,
      avgGasPrice: gas ? (sum('fees') / gas) / 1e9 : 0,
      gasPerBlock: blocks ? gas / blocks : 0,
      transferCost: coinFee,
      active: n0(q.activeWindow.get(from, to).n),
      newAccounts: q.firstSeen.all(from, to).reduce((s, r) => s + n0(r.n), 0),
      newContracts: sum('deploys') + q.internalCreates.all(from, to).reduce((s, r) => s + n0(r.n), 0),
      verified: q.verifiedByDay.all(from, to).reduce((s, r) => s + n0(r.n), 0),
      tokenTransfers: q.transfersByDay.all(from, to).reduce((s, r) => s + n0(r.n), 0),
      newTokens: q.newTokens.all(from, to).reduce((s, r) => s + n0(r.n), 0),
    };
  }

  async function build(key) {
    const t = Math.floor(now() / 1000);
    const today = Math.floor(t / DAY);
    const first = n0(q.firstTs.get().t) || t;
    const firstDay = Math.floor(first / DAY);
    const days = WINDOWS[key] || today - firstDay + 1;
    const startDay = Math.max(firstDay, today - days + 1);
    const from = startDay * DAY;
    const to = (today + 1) * DAY;
    const span = to - from;
    const tx = map(q.txsByDay.all(from, to));
    const bl = map(q.blocksByDay.all(from, to));
    const fs = map(q.firstSeen.all(from, to));
    const ic = map(q.internalCreates.all(from, to));
    const vd = map(q.verifiedByDay.all(from, to));
    const tf = map(q.transfersByDay.all(from, to));
    const nt = map(q.newTokens.all(from, to));
    const daily = [];
    for (let d = startDay; d <= today; d++) {
      const r = tx.get(d) || {};
      const n = n0(r.n);
      daily.push({
        day: d * DAY, blocks: n0((bl.get(d) || {}).n), txs: n, deploys: n0(r.deploys), coin: n0(r.coin), calls: n - n0(r.deploys) - n0(r.coin), failed: n0(r.failed),
        fees: n0(r.fees) / WEI, burned: n0(r.burned) / WEI, gas: n0(r.gas), avgGasPrice: n0(r.gas) ? n0(r.fees) / n0(r.gas) / 1e9 : 0,
        active: n0(r.active), newAccounts: n0((fs.get(d) || {}).n), newContracts: n0(r.deploys) + n0((ic.get(d) || {}).n),
        verified: n0((vd.get(d) || {}).n), tokenTransfers: n0((tf.get(d) || {}).n), newTokens: n0((nt.get(d) || {}).n),
      });
    }
    const cur = window(from, to);
    const prev = key === 'all' ? null : window(Math.max(0, from - span), from);
    const change = prev ? Object.fromEntries(Object.keys(cur).map((k) => [k, pct(cur[k], prev[k])])) : null;

    const lb = q.lastBlocks.all();
    const blockTime = lb.length > 1 ? (lb[0].ts - lb[lb.length - 1].ts) / (lb.length - 1) : null;
    const recent = n0(q.recentTxs.get(t - 300).n);
    const tot = q.totals.get();
    const sg = await signers().catch(() => []);
    const label = (a) => name(a) || (sg.includes(a) ? 'Validator' : null);
    return {
      network: { name: network.name, symbol: network.symbol, chainId: Number(network.chainId), testnet: !!network.testnet },
      window: key, days: today - startDay + 1, from, to: t, firstBlockAt: first, updatedAt: t,
      now: { head: lb.length ? lb[0].number : null, blockTime, tps5m: recent / 300, txs5m: recent, gas: await gasNow() },
      totals: {
        txs: n0(tot.txs), coinTransfers: n0(tot.coin), contracts: n0(tot.deploys) + n0(q.totalInternalCreates.get().n), addresses: n0(q.totalAccounts.get().n),
        tokens: n0(q.totalTokens.get().n), verified: n0(q.totalVerified.get().n), tokenTransfers: n0(q.totalTransfers.get().n),
        fees: n0(tot.fees) / WEI, burned: n0(tot.burned) / WEI, validators: sg.length,
      },
      sums: cur, previous: prev, change, daily,
      topSpenders: q.spenders.all(from, to).map((r) => ({ address: r.a, label: label(r.a), fees: n0(r.fees) / WEI, txs: n0(r.n) })),
      gasHeavy: q.guzzlers.all(from, to).map((r) => ({ address: r.a, label: label(r.a), gas: n0(r.gas), fees: n0(r.fees) / WEI, txs: n0(r.n), verified: !!q.verified.get(r.a) })),
      busiest: q.busiest.all(from, to).map((r) => ({ address: r.a, label: label(r.a), txs: n0(r.n), callers: n0(r.callers), verified: !!q.verified.get(r.a) })),
      topTokens: q.topTokens.all(from, to).map((r) => {
        const m = q.token.get(r.a) || {};
        return { address: r.a, symbol: m.symbol ? String(m.symbol).slice(0, 20) : null, name: m.name ? String(m.name).slice(0, 60) : null, kind: m.kind || null, transfers: n0(r.n), senders: n0(r.senders), holders: n0(q.holders.get(r.a).n) };
      }),
    };
  }

  async function apiChainStats(params) {
    // the statements need their database: holding it here keeps it from being collected (node:sqlite closes the
    // statements of a database that is garbage collected)
    if (!db) throw new Error('no index');
    const raw = String((params && params.get('days')) || '30');
    const key = Object.prototype.hasOwnProperty.call(WINDOWS, raw) ? raw : '30';
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL_MS) return hit.body;
    const body = await build(key);
    cache.set(key, { at: now(), body });
    return body;
  }

  return { apiChainStats };
}

module.exports = { createChainStats, WINDOWS };
