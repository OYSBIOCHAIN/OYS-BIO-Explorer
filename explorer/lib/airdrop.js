'use strict';
// Points of the season airdrop, from this explorer's own index: nobody signs up and nothing is asked.
//   GET /api/airdrop             the season, its rules, how many addresses have points
//   GET /api/airdrop/<address>   the points of one address, week by week
// The rules (RULES) are public, and everybody can work the points out again from the chain:
//  - A week counts when the address sent successful transactions on at least two days (UTC) and used at least one OysBio product.
//  - It gives 10 points and 5 for every different product, at most four. More transactions never give more points.
//  - Every week in a row before it adds 10%, up to double.
//  - One address gets at most 0.5% of a season (maxPart, decided by the owner on 1 January 2027), however many points it has; what that leaves
//    over goes to the others.
//  - Addresses that got their first coins from the same private address are one group: only its best address counts.
const WEEK = 7 * 86400;
const RULES = Object.freeze({ daysPerWeek: 2, base: 10, perProduct: 5, maxProducts: 4, streakStep: 0.1, streakMax: 1, maxPart: 0.005 });

/** Product contracts of a network from its registry: Map address -> product. */
function productsOf(registry) {
  const c = (registry && registry.contracts) || {};
  const out = new Map();
  const add = (product, ...list) => { for (const a of list) if (/^0x[0-9a-f]{40}$/i.test(String(a || ''))) out.set(String(a).toLowerCase(), product); };
  const at = (...names) => names.map((n) => c[n] && c[n].address);
  add('Exchange', ...at('UniswapV2Router02', 'OysBioWoysUnwrapper'), registry && registry.swap && registry.swap.router);
  add('NFT market', ...at('OysBioNFTMarket', 'OysBioNFTMarketV2', 'OysBioNFTMarketV3'), registry && registry.market && registry.market.address);
  add('Staking', ...at('OysBioHolderStaking', 'OysBioValidatorStaking'));
  add('Mining', ...at('OysBioMining', 'OysBioBoosterShop'));
  add('Names', ...at('OysBioNames', 'OysBioNameBuyGuard'));
  add('Chat', ...at('OysBioChat'));
  add('Pay', ...at('OysBioPay'));
  add('Multi-Send', ...at('OysBioMultiSender', 'OysBioMultiSenderV2', 'OysBioMultiSenderV3'));
  return out;
}

const round = (x) => Math.round(x * 100) / 100;

/** Points of one address from its weeks: [{ week, days, products: [] }]. */
function score(weeks, rules = RULES) {
  let streak = 0, last = -2, total = 0;
  const rows = [];
  for (const w of [...weeks].sort((a, b) => a.week - b.week)) {
    const counts = w.days >= rules.daysPerWeek && w.products.length > 0;
    if (counts) { streak = w.week === last + 1 ? streak + 1 : 0; last = w.week; }
    const bonus = counts ? Math.min(rules.streakMax, streak * rules.streakStep) : 0;
    const points = counts ? round((rules.base + rules.perProduct * Math.min(rules.maxProducts, w.products.length)) * (1 + bonus)) : 0;
    total += points;
    rows.push({ ...w, points, bonus: round(bonus) });
  }
  return { total: round(total), weeks: rows };
}

/** Everybody's points in a season. `skip`: addresses that never take part and never tie others together (faucets, contracts, the team). */
// `since` = Map address -> second it joined: what it did before that second does not count (no entry: everything counts).
function readPoints(db, { from, to, products, skip = [], rules = RULES, since = new Map() }) {
  const names = new Map(products);
  const out = new Set([...skip.map((a) => a.toLowerCase()), ...names.keys()]);
  const people = new Map(); // address -> Map week -> { week, days, products }
  for (const r of db.prepare(`SELECT sender AS a, (ts - CAST(? AS INTEGER)) / ${WEEK} AS w, COUNT(DISTINCT ts / 86400) AS days FROM txs
      WHERE ts >= ? AND ts < ? AND status = 1 GROUP BY a, w`).all(from, from, to)) {
    if (out.has(r.a)) continue;
    if (!people.has(r.a)) people.set(r.a, new Map());
    people.get(r.a).set(Number(r.w), { week: Number(r.w), days: Number(r.days), products: [] });
  }
  const list = [...names.keys()];
  if (list.length) {
    for (const r of db.prepare(`SELECT DISTINCT sender AS a, (ts - CAST(? AS INTEGER)) / ${WEEK} AS w, recipient AS c FROM txs
        WHERE recipient IN (${list.map(() => '?').join(',')}) AND ts >= ? AND ts < ? AND status = 1`).all(from, ...list, from, to)) {
      const week = people.get(r.a) && people.get(r.a).get(Number(r.w));
      const name = names.get(r.c);
      if (week && !week.products.includes(name)) week.products.push(name);
    }
  }
  if (since.size) {
    const again = db.prepare(`SELECT recipient AS c, ts / 86400 AS d FROM txs WHERE sender = ? AND +ts >= ? AND +ts < ? AND status = 1`);
    for (const [a, weeks] of people) {
      const t = since.get(a);
      if (!(t > from)) continue;
      for (const w of [...weeks.values()]) {
        const start = from + w.week * WEEK;
        if (t <= start) continue;
        const after = t < start + WEEK ? again.all(a, t, Math.min(start + WEEK, to)) : [];
        if (!after.length) { weeks.delete(w.week); continue; }
        w.days = new Set(after.map((r) => Number(r.d))).size;
        w.products = [...new Set(after.map((r) => names.get(r.c)).filter(Boolean))];
      }
    }
  }
  const all = new Map();
  for (const [a, weeks] of people) {
    const s = score([...weeks.values()].map((w) => ({ ...w, products: w.products.sort() })), rules);
    if (s.total > 0) all.set(a, s);
  }

  // groups: an address and the private address that sent it its first coins
  const parent = new Map();
  const root = (a) => { let r = a; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r); let x = a; while (x !== r) { const n = parent.get(x); parent.set(x, r); x = n; } return r; };
  const join = (a, b) => { const x = root(a), y = root(b); if (!parent.has(x)) parent.set(x, x); if (!parent.has(y)) parent.set(y, y); if (x !== y) parent.set(x, y); };
  const first = db.prepare(`SELECT sender AS s FROM txs WHERE recipient = ? AND value <> '0' AND status = 1 AND sender <> recipient ORDER BY block, idx LIMIT 1`);
  for (const a of all.keys()) {
    const f = first.get(a);
    if (f && !out.has(f.s)) join(a, f.s);
  }
  const best = new Map();
  for (const [a, s] of all) {
    const g = root(a), b = best.get(g);
    if (!b || s.total > all.get(b).total || (s.total === all.get(b).total && a < b)) best.set(g, a);
  }
  const rows = [...all].map(([address, s]) => { const lead = best.get(root(address)); return { address, ...s, counted: lead === address ? s.total : 0, groupedWith: lead === address ? null : lead }; })
    .sort((x, y) => y.total - x.total || (x.address < y.address ? -1 : 1));
  return { rows, people: rows.filter((r) => r.counted > 0).length, points: round(rows.reduce((n, r) => n + r.counted, 0)) };
}

/** Shares `pool` (wei) by points, at most `cap` wei each; what a cap leaves over goes to the others. Parts under `min` are not paid
 *  and go to the others too. Returns [{ address, amount }]; the sum is never above the pool. */
function allocate(points, pool, { cap, min = 0n }) {
  let open = points.filter((p) => p.points > 0).map((p) => ({ address: p.address, w: BigInt(Math.round(p.points * 100)) }));
  for (;;) { // drop the smallest until every part reaches the minimum
    const done = [];
    let left = pool, rest = open;
    for (;;) {
      const sum = rest.reduce((n, p) => n + p.w, 0n);
      if (!sum) break;
      const over = rest.filter((p) => (left * p.w) / sum >= cap);
      if (!over.length) { for (const p of rest) done.push({ address: p.address, amount: (left * p.w) / sum }); break; }
      for (const p of over) done.push({ address: p.address, amount: cap });
      left -= cap * BigInt(over.length);
      rest = rest.filter((p) => !over.includes(p));
    }
    const small = done.filter((d) => d.amount < min || d.amount === 0n);
    if (!small.length) return done.sort((a, b) => (a.amount === b.amount ? (a.address < b.address ? -1 : 1) : a.amount > b.amount ? -1 : 1));
    const low = open.reduce((n, p) => (p.w < n ? p.w : n), open[0].w);
    open = open.filter((p) => p.w > low);
    if (!open.length) return [];
  }
}

function createAirdrop({ db, season, registry, skip = [], heavy = null, httpError, now = () => Date.now() }) {
  const TTL = 10 * 60 * 1000;
  let own = null;
  async function read() {
    const args = { from: season.from, to: Math.min(season.to, Math.floor(now() / 1000) + 1), products: [...productsOf(registry())], skip };
    if (heavy) return heavy.ask('airdrop', 'airdrop', args, TTL);
    if (!own || now() - own.at > TTL) own = { at: now(), value: readPoints(db, args) };
    return own.value;
  }
  const started = () => now() / 1000 >= season.from;
  // a last week that is too short to reach the days of a week is not counted as one
  const weeks = season ? Math.floor((season.to - season.from - RULES.daysPerWeek * 86400) / WEEK) + 1 : 0;
  const week = () => Math.min(weeks - 1, Math.floor((Math.min(now() / 1000, season.to - 1) - season.from) / WEEK));
  const products = () => [...new Set(productsOf(registry()).values())];
  async function apiInfo() {
    if (!season) return { enabled: false };
    const about = { enabled: true, started: started(), season, rules: RULES, products: products(), weeks };
    if (!about.started) return { ...about, week: null, people: 0, points: 0 };
    const r = await read();
    return { ...about, week: week(), people: r.people, points: r.points };
  }
  async function apiAccount(address) {
    if (!season) return { enabled: false };
    const a = String(address).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) throw httpError(400, 'This is not an address.');
    if (!started()) return { enabled: true, started: false, address: a, week: null, total: 0, counted: 0, groupedWith: null, weeks: [], share: 0 };
    const r = await read();
    const row = r.rows.find((x) => x.address === a);
    return { enabled: true, started: true, address: a, week: week(), total: 0, counted: 0, groupedWith: null, weeks: [], ...row, share: row && r.points ? row.counted / r.points : 0 };
  }
  return { apiInfo, apiAccount };
}

/** The most one address can get of a season of `pool` wei: the `cap` for allocate(). */
const capOf = (pool) => (pool * BigInt(Math.round(RULES.maxPart * 10000))) / 10000n;

module.exports = { capOf, createAirdrop, readPoints, score, allocate, productsOf, RULES, WEEK };
