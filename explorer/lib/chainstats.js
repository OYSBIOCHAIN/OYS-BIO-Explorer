'use strict';
// Chain statistics: one answer for the explorer's Stats page with the
// network right now (transactions a second over the last five minutes, the time between blocks, gas prices), the totals since
// block 0, a row per UTC day over the chosen window (blocks, transactions by kind, fees and the burned base fee, gas, active and
// new addresses, new and verified contracts, token transfers and new tokens), the same window's sums against the window before
// it, and the top lists of the window (gas spenders, gas-heavy contracts, busiest contracts, most moved tokens). Everything comes
// from this explorer's own index; an answer is kept five minutes per window.
// The figures are read by the worker of lib/heavy.js, one window at a time: they go through whole tables.
//   GET /api/chainstats?days=7|30|90|365|all

const WINDOWS = { 7: 7, 30: 30, 90: 90, 365: 365, all: 0 };
const TTL_MS = 5 * 60 * 1000;
const DAY = 86400;
const WEI = 1e18;

const map = (rows) => new Map(rows.map((r) => [Number(r.d), r]));
const n0 = (v) => (v == null ? 0 : Number(v));
const pct = (a, b) => (b > 0 ? ((a - b) / b) * 100 : null);

const statements = (db) => ({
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
});

/** The figures of one window from the index (key: one of WINDOWS, t: the time in seconds). Every row a day is read once for the window
 *  and the one before it. */
function readStats(db, { key, t }) {
  const q = statements(db);
  const today = Math.floor(t / DAY);
  const first = n0(q.firstTs.get().t) || t;
  const firstDay = Math.floor(first / DAY);
  const days = WINDOWS[key] || today - firstDay + 1;
  const startDay = Math.max(firstDay, today - days + 1);
  const from = startDay * DAY;
  const to = (today + 1) * DAY;
  const before = key === 'all' ? from : Math.max(0, from - (to - from));
  const byDay = (name) => map(q[name].all(before, to));
  const rows = {
    tx: byDay('txsByDay'), bl: byDay('blocksByDay'), fs: byDay('firstSeen'), ic: byDay('internalCreates'),
    vd: byDay('verifiedByDay'), tf: byDay('transfersByDay'), nt: byDay('newTokens'),
  };

  function window(a, b) {
    const sum = (what, k = 'n') => {
      let s = 0;
      for (const [d, r] of rows[what]) if (d >= a / DAY && d < b / DAY) s += n0(r[k]);
      return s;
    };
    const txs = sum('tx'), fees = sum('tx', 'fees') / WEI, gas = sum('tx', 'gas'), blocks = sum('bl');
    return {
      blocks, txs, fees, burned: sum('tx', 'burned') / WEI, gas,
      avgFee: txs ? fees / txs : 0,
      avgGasPrice: gas ? (sum('tx', 'fees') / gas) / 1e9 : 0,
      gasPerBlock: blocks ? gas / blocks : 0,
      transferCost: n0(q.coinFee.get(a, b).f) / WEI,
      active: n0(q.activeWindow.get(a, b).n),
      newAccounts: sum('fs'),
      newContracts: sum('tx', 'deploys') + sum('ic'),
      verified: sum('vd'),
      tokenTransfers: sum('tf'),
      newTokens: sum('nt'),
    };
  }

  const daily = [];
  for (let d = startDay; d <= today; d++) {
    const r = rows.tx.get(d) || {};
    const n = n0(r.n), count = (what) => n0((rows[what].get(d) || {}).n);
    daily.push({
      day: d * DAY, blocks: count('bl'), txs: n, deploys: n0(r.deploys), coin: n0(r.coin), calls: n - n0(r.deploys) - n0(r.coin), failed: n0(r.failed),
      fees: n0(r.fees) / WEI, burned: n0(r.burned) / WEI, gas: n0(r.gas), avgGasPrice: n0(r.gas) ? n0(r.fees) / n0(r.gas) / 1e9 : 0,
      active: n0(r.active), newAccounts: count('fs'), newContracts: n0(r.deploys) + count('ic'),
      verified: count('vd'), tokenTransfers: count('tf'), newTokens: count('nt'),
    });
  }
  const cur = window(from, to);
  const prev = key === 'all' ? null : window(before, from);
  const whole = before >= firstDay * DAY; // no percentages against days before the chain began
  const change = prev ? Object.fromEntries(Object.keys(cur).map((k) => [k, whole ? pct(cur[k], prev[k]) : null])) : null;
  const lb = q.lastBlocks.all();
  const recent = n0(q.recentTxs.get(t - 300).n);
  const tot = q.totals.get();
  // the name an address was verified with, for a list whose address has no label
  const known = (r) => {
    const v = q.verified.get(r.a);
    return { ...r, name: v && v.name ? String(v.name).slice(0, 60) : null, verified: !!v };
  };
  return {
    window: key, days: today - startDay + 1, from, to: t, firstBlockAt: first, updatedAt: t,
    now: { head: lb.length ? lb[0].number : null, blockTime: lb.length > 1 ? (lb[0].ts - lb[lb.length - 1].ts) / (lb.length - 1) : null, tps5m: recent / 300, txs5m: recent },
    totals: {
      txs: n0(tot.txs), coinTransfers: n0(tot.coin), contracts: n0(tot.deploys) + n0(q.totalInternalCreates.get().n), addresses: n0(q.totalAccounts.get().n),
      tokens: n0(q.totalTokens.get().n), verified: n0(q.totalVerified.get().n), tokenTransfers: n0(q.totalTransfers.get().n),
      fees: n0(tot.fees) / WEI, burned: n0(tot.burned) / WEI,
    },
    sums: cur, previous: prev, change, daily,
    spenders: q.spenders.all(from, to).map((r) => known({ a: r.a, fees: n0(r.fees) / WEI, n: n0(r.n) })),
    guzzlers: q.guzzlers.all(from, to).map((r) => known({ a: r.a, gas: n0(r.gas), fees: n0(r.fees) / WEI, n: n0(r.n) })),
    busiest: q.busiest.all(from, to).map((r) => known({ a: r.a, n: n0(r.n), callers: n0(r.callers) })),
    tokens: q.topTokens.all(from, to).map((r) => {
      const m = q.token.get(r.a) || {};
      return { address: r.a, symbol: m.symbol ? String(m.symbol).slice(0, 20) : null, name: m.name ? String(m.name).slice(0, 60) : null, kind: m.kind || null, transfers: n0(r.n), senders: n0(r.senders), holders: n0(q.holders.get(r.a).n) };
    }),
  };
}

function createChainStats({ db, rpc, labelFor, network, signers = async () => [], now = () => Date.now(), heavy = null, genesisContracts = 0 }) {
  async function gasNow() {
    try {
      const h = await rpc('eth_feeHistory', ['0x14', 'latest', [10, 50, 90]]);
      const base = h && Array.isArray(h.baseFeePerGas) ? Number(BigInt(h.baseFeePerGas[h.baseFeePerGas.length - 1])) : 0;
      const tips = [0, 1, 2].map((k) => {
        const vals = (h.reward || []).filter((r, i) => !Array.isArray(h.gasUsedRatio) || h.gasUsedRatio[i] > 0).map((r) => Number(BigInt(r[k] || '0x0'))).filter((x) => Number.isFinite(x));
        vals.sort((a, b) => a - b);
        return vals.length ? vals[Math.floor(vals.length / 2)] : null;
      });
      // no transaction in these blocks: the price the node suggests, the one wallets use
      if (tips[0] == null) tips.fill(Math.max(0, Number(BigInt(await rpc('eth_gasPrice', []))) - base));
      const g = (w) => w / 1e9;
      return { base: g(base), slow: g(base + tips[0]), average: g(base + tips[1]), fast: g(base + tips[2]) };
    } catch {
      return null;
    }
  }

  // the figures of the index with what only the server knows: labels, the validators, the price of gas
  async function build(raw) {
    const { spenders, guzzlers, busiest, tokens, ...rest } = raw;
    const sg = await signers().catch(() => []);
    const label = (r) => (r.a && labelFor(r.a, null)) || r.name || (sg.includes(r.a) ? 'Validator' : null);
    return {
      network: { name: network.name, symbol: network.symbol, chainId: Number(network.chainId), testnet: !!network.testnet },
      ...rest,
      now: { ...raw.now, gas: await gasNow() },
      totals: { ...raw.totals, contracts: raw.totals.contracts + genesisContracts, validators: sg.length }, // the genesis block holds contracts too
      topSpenders: spenders.map((r) => ({ address: r.a, label: label(r), fees: r.fees, txs: r.n })),
      gasHeavy: guzzlers.map((r) => ({ address: r.a, label: label(r), gas: r.gas, fees: r.fees, txs: r.n, verified: r.verified })),
      busiest: busiest.map((r) => ({ address: r.a, label: label(r), txs: r.n, callers: r.callers, verified: r.verified })),
      topTokens: tokens,
    };
  }

  // the figures, kept five minutes; without a worker (tests) they are read here
  const own = new Map();
  function figures(key) {
    const t = now(), args = { key, t: Math.floor(t / 1000) };
    if (heavy) return heavy.ask('chainstats:' + key, 'chainstats', args, TTL_MS);
    const hit = own.get(key);
    if (hit && t - hit.at < TTL_MS) return hit.raw;
    const raw = readStats(db, args);
    own.set(key, { at: t, raw });
    return raw;
  }

  const answers = new Map(); // key -> { raw, body: the answer made of these figures }
  async function apiChainStats(params) {
    // the statements need their database: holding it here keeps it from being collected (node:sqlite closes the
    // statements of a database that is garbage collected)
    if (!db) throw new Error('no index');
    const raw = String((params && params.get('days')) || '30');
    const key = Object.prototype.hasOwnProperty.call(WINDOWS, raw) ? raw : '30';
    const got = await figures(key);
    const hit = answers.get(key);
    if (hit && hit.raw === got) return hit.body;
    const body = build(got); // shared by everybody who asks meanwhile
    body.catch(() => { if ((answers.get(key) || {}).body === body) answers.delete(key); });
    answers.set(key, { raw: got, body });
    return body;
  }

  return { apiChainStats };
}

module.exports = { createChainStats, readStats, WINDOWS };
