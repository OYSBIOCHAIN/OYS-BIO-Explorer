// Mining points (decided 1 January 2027: "mining must not stop; the points can be turned into tOYS at once"). The mining contract pays an
// address without a booster 20 solutions a day and that number cannot be changed. Every later solution of the day, checked as hard as the
// paid ones, is one mining point here, and points are turned into test coins from a wallet of their own. They are not points of the
// airdrop. Testnet only.
//   MINING_POINT_VALUE  test coins for one point (0.01)      MINING_POINT_MIN  fewest points for one exchange (10)
//   MINING_POINT_DAY    test coins for one address a day (10)   MINING_POINT_POT  test coins for everybody a day (1000)
//   MINING_POINT_NET    test coins asked for from one connection a day (100), so that nobody takes the whole pot
// The same file keeps the leaderboard: what each address has proven to this server, paid solutions and points together, by the work in them.
// Coins go only to the address that did the work, so nobody signs anything and anyone may press the button for an address.
const { parseEther, formatEther, keccak256 } = require('viem');

const DAY = 86400e3, GAS = 21_000n, RE = /^0x[0-9a-f]{40}$/;

function createMiningPoints({ db, payer, rpc, chainId, httpError, hasCode = async () => false, log = () => {}, now = Date.now, value = 0.01, min = 10, perDay = 10, perNet = 100, pot = 1000, maxFee = 50n * 10n ** 9n }) {
  db.exec(`CREATE TABLE IF NOT EXISTS points (address TEXT PRIMARY KEY, earned INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shares (digest TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS shares_at ON shares (at);
    CREATE TABLE IF NOT EXISTS pays (id INTEGER PRIMARY KEY, address TEXT NOT NULL, points INTEGER NOT NULL, wei TEXT NOT NULL, day INTEGER NOT NULL, nonce INTEGER, raw TEXT, hash TEXT, state TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS pays_open ON pays (id) WHERE state IN ('new', 'sent');
    CREATE INDEX IF NOT EXISTS pays_day ON pays (day, address);
    CREATE TABLE IF NOT EXISTS work (day INTEGER, address TEXT, solutions INTEGER NOT NULL, hashes REAL NOT NULL, PRIMARY KEY (day, address)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS work_top ON work (day, hashes);`); // day 0 = all days together
  const q = {
    share: db.prepare('INSERT OR IGNORE INTO shares VALUES (?, ?)'), old: db.prepare('DELETE FROM shares WHERE at < ?'),
    add: db.prepare('INSERT INTO points (address, earned, last) VALUES (?, 1, ?) ON CONFLICT (address) DO UPDATE SET earned = earned + 1, last = excluded.last'),
    row: db.prepare('SELECT earned, used FROM points WHERE address = ?'), use: db.prepare('UPDATE points SET used = used + ? WHERE address = ? AND earned - used >= ?'), back: db.prepare('UPDATE points SET used = used - ? WHERE address = ?'),
    mine: db.prepare("SELECT COALESCE(SUM(points), 0) AS n FROM pays WHERE day = ? AND address = ? AND state <> 'void'"), all: db.prepare("SELECT COALESCE(SUM(points), 0) AS n FROM pays WHERE day = ? AND state <> 'void'"),
    pay: db.prepare("INSERT INTO pays (address, points, wei, day, state, at) VALUES (?, ?, ?, ?, 'new', ?)"), signed: db.prepare("UPDATE pays SET nonce = ?, raw = ?, hash = ?, state = 'sent' WHERE id = ? AND state = 'new'"),
    state: db.prepare('UPDATE pays SET state = ?, raw = NULL WHERE id = ?'), open: db.prepare("SELECT * FROM pays WHERE state IN ('new', 'sent') ORDER BY id"),
  };
  Object.assign(q, {
    work: db.prepare('INSERT INTO work VALUES (?, ?, 1, ?) ON CONFLICT (day, address) DO UPDATE SET solutions = solutions + 1, hashes = hashes + excluded.hashes'), past: db.prepare('DELETE FROM work WHERE day > 0 AND day < ?'),
    top: db.prepare("SELECT MAX(nonce) AS n FROM pays WHERE state = 'sent'"), best: db.prepare('SELECT address, solutions, hashes FROM work WHERE day = ? ORDER BY hashes DESC, address LIMIT 50'),
    who: db.prepare('SELECT solutions, hashes FROM work WHERE day = ? AND address = ?'), above: db.prepare('SELECT COUNT(*) AS n FROM work WHERE day = ? AND hashes > ?'), miners: db.prepare('SELECT COUNT(*) AS n FROM work WHERE day = ?'),
  });
  const both = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const one = parseEther(String(value)), today = () => Math.floor(now() / DAY), cap = Math.floor(perDay / value), potPoints = Math.floor(pot / value);
  const netPoints = Math.floor(perNet / value), nets = new Map(); let netDay = 0; // connection -> points turned today; in memory only, nobody's address is kept
  const ofNet = (net) => { if (netDay !== today()) { nets.clear(); netDay = today(); } return nets.get(net) || 0; };
  let swept = 0, chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const coins = (points) => formatEther(one * BigInt(points));

  function of(address) {
    const a = String(address).toLowerCase(), r = q.row.get(a) || { earned: 0, used: 0 }, left = Math.max(0, Math.min(cap - q.mine.get(today(), a).n, potPoints - q.all.get(today()).n));
    const have = r.earned - r.used, can = Math.min(have, left);
    return { have, earned: r.earned, value: String(value), min, worth: coins(have), now: can >= min && payer ? can : 0, nowWorth: coins(can >= min && payer ? can : 0), leftToday: left, perDay: String(perDay) };
  }
  function count(a, hashes) { const d = today(); if (!(hashes > 0)) return; q.work.run(d, a, hashes); q.work.run(0, a, hashes); }
  /** A solution that was paid by the contract through this server. */
  function paid(address, hashes, digest = null) { both(() => { if (digest) q.share.run(digest, now()); q.past.run(today() - 7); count(String(address).toLowerCase(), hashes); }); }
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, boards = new Map();
  /** The 50 with the most proven work today or since the start, and the place of one address. Addresses are shortened: it is a board, not a list to copy. */
  function board(period, address) {
    const d = period === 'today' ? today() : 0, place = (h) => q.above.get(d, h).n + 1, kept = boards.get(period);
    let b = kept && kept.d === d && now() - kept.at < 15e3 ? kept : null;
    if (!b) { b = { d, at: now(), miners: q.miners.get(d).n, items: q.best.all(d).map((x) => ({ rank: place(x.hashes), address: short(x.address), solutions: x.solutions, hashes: x.hashes })) }; boards.set(period, b); }
    const a = String(address || '').toLowerCase(), m = RE.test(a) ? q.who.get(d, a) : null;
    return { period, miners: b.miners, items: b.items, me: m ? { rank: place(m.hashes), address: short(a), solutions: m.solutions, hashes: m.hashes } : null };
  }
  // One checked solution. The same one counts once, also after a restart.
  function add(address, digest, hashes = 0) {
    const a = String(address).toLowerCase(), t = now();
    if (t - swept > 600e3) { swept = t; q.old.run(t - 7200e3); } // a solution is good for two rounds of five minutes
    const fresh = both(() => { if (!q.share.run(digest, t).changes) return false; q.add.run(a, t); count(a, hashes); return true; });
    if (!fresh) throw httpError(409, 'This solution was already counted.');
    return of(a);
  }
  const giveBack = (p) => both(() => { q.back.run(p.points, p.address); q.state.run('void', p.id); });

  // What became of payments that were not seen to the end: the same signed transaction is sent again, never a second one.
  async function settle() {
    for (const p of q.open.all()) {
      if (p.state === 'new') { giveBack(p); continue; } // it was never signed
      const r = await rpc('eth_getTransactionReceipt', [p.hash]);
      if (r) { if (BigInt(r.status) === 1n) q.state.run('paid', p.id); else giveBack(p); continue; }
      const next = Number(BigInt(await rpc('eth_getTransactionCount', [payer.address, 'latest'])));
      if (next > p.nonce) { if (!(await rpc('eth_getTransactionReceipt', [p.hash]))) { log(`Mining points: payment ${p.id} was replaced on the chain; its points went back.`); giveBack(p); } } else await rpc('eth_sendRawTransaction', [p.raw]).catch(() => {});
    }
  }
  function convert(address, net = '') {
    const a = String(address || '').toLowerCase(); if (!RE.test(a) || /^0x0{40}$/.test(a)) throw httpError(400, 'Enter your address.');
    if (!payer) throw httpError(503, 'Points cannot be turned into test coins at the moment. They stay yours.');
    if (of(a).have < min) return Promise.reject(httpError(400, `You need at least ${min} mining points.`));
    if (net && ofNet(net) + min > netPoints) return Promise.reject(httpError(429, 'A lot of points were turned from your connection today. Your points stay and can be turned tomorrow.'));
    return serial(async () => {
      await settle().catch((e) => { throw httpError(503, 'The network could not be read just now. Your points stay. Try again in a minute.', e); });
      const s = of(a);
      if (s.have < min) throw httpError(400, `You need at least ${min} mining points.`);
      if (!s.now) throw httpError(429, s.leftToday < min && q.mine.get(today(), a).n + min > cap ? `This address has turned ${perDay} test coins of points today. The rest stays and can be turned tomorrow.` : 'The test coins for points are used up for today. Your points stay and can be turned tomorrow.');
      if (await hasCode(a)) throw httpError(400, 'Points are paid to normal wallet addresses only.');
      const points = net ? Math.min(s.now, netPoints - ofNet(net)) : s.now;
      if (points < min) throw httpError(429, 'A lot of points were turned from your connection today. Your points stay and can be turned tomorrow.');
      const wei = one * BigInt(points);
      let nonce, raw, hash, price, held;
      try { [nonce, price, held] = (await Promise.all([rpc('eth_getTransactionCount', [payer.address, 'pending']), rpc('eth_gasPrice'), rpc('eth_getBalance', [payer.address, 'latest'])])).map(BigInt); } catch { throw httpError(503, 'The network could not be read just now. Your points stay. Try again in a minute.'); }
      for (const p of q.open.all()) held -= BigInt(p.wei) + maxFee * GAS; // on their way, not yet taken from the balance
      const tip = 10n ** 9n, fee = price * 2n + tip < maxFee ? price * 2n + tip : maxFee;
      if (price > maxFee || held < wei + fee * GAS) { log(`Mining points: cannot pay ${formatEther(wei)}, the wallet ${payer.address} holds ${formatEther(held)}`); throw httpError(503, 'The wallet for points is being filled again. Your points stay. Try again later.'); }
      const last = q.top.get().n, n = Math.max(Number(nonce), last == null ? 0 : last + 1);
      const id = both(() => { if (!q.use.run(points, a, points).changes) throw httpError(409, 'These points are being turned already.'); return Number(q.pay.run(a, points, String(wei), today(), now()).lastInsertRowid); });
      try {
        raw = await payer.signTransaction({ type: 'eip1559', chainId, nonce: n, to: a, value: wei, gas: GAS, maxFeePerGas: fee, maxPriorityFeePerGas: tip < fee ? tip : fee });
        hash = keccak256(raw);
      } catch (e) { giveBack({ id, points, address: a }); log(`Mining points: signing failed: ${e.message}`); throw httpError(500, 'The payment could not be made. Your points are back.'); }
      if (!q.signed.run(n, raw, hash, id).changes) throw httpError(503, 'The payment could not be made. Your points are back.'); // another process gave them back meanwhile: nothing is sent
      if (net) nets.set(net, ofNet(net) + points);
      // from here on the payment is on its way: an answer that does not come is looked up by settle(), not paid again
      await rpc('eth_sendRawTransaction', [raw]).catch((e) => log(`Mining points: payment ${id} gets a second try: ${e.message}`));
      return { ok: true, txHash: hash, points, amount: formatEther(wei), rest: of(a) };
    });
  }
  return { of, add, paid, board, convert, settle: () => serial(settle), rules: { value: String(value), min, perDay: String(perDay) }, payer: payer ? payer.address : null };
}

module.exports = { createMiningPoints };
