'use strict';
// The OysBio DEX (Swap, Trade, Liquidity) for the explorer API: every pool the factory created with its reserves and
// price, the trades (Swap events, indexed into the database), price candles, and one wallet's balances and pool shares.
// Read-only: the app pages build and send every transaction from the visitor's own wallet.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, toEventSelector } = require('viem');
const { decodeAbiString, decodeDecimals } = require('./tokenmeta.js');
const { cumulativeAt, createTwapBook } = require('./twap.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'swap-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RESCAN = 64;
const CHUNK = 2000;
const INFO_TTL = 4000;
// Pools are permissionless: anyone can create any number of them for next to nothing. The API shows at most this many: the
// pools between tokens OysBio has checked first, then the ones that hold most of the coin or of a checked token.
const MAX_PAIRS = 400;
// pools the server knows by address (it ranks these), and how often it ranks them again
const MAX_KNOWN = 20_000;
const RANK_TTL = 60_000;
const SEL = { price0CumulativeLast: '0x5909c0d5', price1CumulativeLast: '0x5a3d5493', getReserves: '0x0902f1ac', totalSupply: '0x18160ddd', balanceOf: '0x70a08231', name: '0x06fdde03', symbol: '0x95d89b41', decimals: '0x313ce567' };
const word = (h, i) => BigInt('0x' + (String(h || '0x').slice(2 + i * 64, 2 + (i + 1) * 64) || '0'));
const INTERVALS = { 300: '5m', 900: '15m', 3600: '1h', 14400: '4h', 86400: '1d' };
const lc = (a) => String(a || '').toLowerCase();
// Gas cap for every read into a contract: tokens and pools can be anyone's code, and a read that burns gas on
// purpose must not cost the node more than this (normal reads use well under 50,000).
const CALL_GAS = '0x30d40';
// Rows read for one chart or one day of a pool; beyond this the newest are used.
const MAX_ROWS = 20000;
const CANDLE_TTL = 5000;
// The facts of a token that could not be read completely are asked again after this time.
const TOKEN_RETRY = 5 * 60_000;
const RE_DOLLAR = /^(T?(USDC|USDT|USD|DAI)|OYSD)$/i;

function createSwap({ db, rpc, rpcBatch, systemContracts, network, logos, httpError, log }) {
  db.exec(`CREATE TABLE IF NOT EXISTS swap_events (
             pair TEXT NOT NULL, block INTEGER NOT NULL, tx TEXT NOT NULL, log_idx INTEGER NOT NULL, ts INTEGER,
             kind TEXT NOT NULL, sender TEXT, recipient TEXT, a0in TEXT, a1in TEXT, a0out TEXT, a1out TEXT,
             PRIMARY KEY (tx, log_idx));
           CREATE INDEX IF NOT EXISTS swap_events_pair ON swap_events (pair, block DESC, log_idx DESC);
           CREATE INDEX IF NOT EXISTS swap_events_ts ON swap_events (ts);`);
  const Q = {
    del: db.prepare('DELETE FROM swap_events WHERE block >= ?'),
    clear: db.prepare('DELETE FROM swap_events'),
    ins: db.prepare('INSERT OR REPLACE INTO swap_events (pair, block, tx, log_idx, ts, kind, sender, recipient, a0in, a1in, a0out, a1out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    recent: db.prepare("SELECT * FROM swap_events WHERE pair = ? AND kind = 'swap' ORDER BY block DESC, log_idx DESC LIMIT ?"),
    recentAll: db.prepare("SELECT * FROM swap_events WHERE kind = 'swap' ORDER BY block DESC, log_idx DESC LIMIT ?"),
    since: db.prepare(`SELECT * FROM (SELECT * FROM swap_events WHERE pair = ? AND kind = 'swap' AND ts >= ? ORDER BY block DESC, log_idx DESC LIMIT ${MAX_ROWS}) ORDER BY block, log_idx`),
    lastBefore: db.prepare("SELECT * FROM swap_events WHERE pair = ? AND kind = 'swap' AND ts < ? ORDER BY block DESC, log_idx DESC LIMIT 1"),
    count: db.prepare("SELECT COUNT(*) AS n FROM swap_events WHERE kind = 'swap'"),
    blockTs: db.prepare('SELECT ts FROM blocks WHERE number = ?'),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
  };
  let K = null;
  // swap-core reads the two sides of a pool by symbol. A symbol counts here only for a token OysBio listed by address: any other
  // token may carry a famous name and is neither a dollar nor the native coin.
  const isDollar = (c, a, symbol) => c.listed.has(a) && RE_DOLLAR.test(String(symbol || ''));
  function sided(p) {
    const c = config();
    const name = (a, s) => (!c || !c.listed.has(a) ? '' : a === c.woys ? 'WOYS' : /^OYSD$/i.test(s) ? 'USD' : s);
    return {
      token0: p.token0, token1: p.token1, reserve0: p.reserve0, reserve1: p.reserve1, token0Decimals: p.token0Decimals, token1Decimals: p.token1Decimals,
      token0Symbol: name(p.token0, p.token0Symbol), token1Symbol: name(p.token1, p.token1Symbol),
    };
  }
  async function core() {
    if (!K) {
      const m = await import(CORE);
      K = { ...m, orient: (p) => m.orient(sided(p)), poolPrice: (p) => m.poolPrice(sided(p)), tradeOf: (p, e) => m.tradeOf(sided(p), e) };
    }
    return K;
  }

  function config() {
    const r = systemContracts();
    const s = r && r.swap;
    if (!s || ![s.router, s.factory, s.woys].every((a) => RE_ADDR.test(a || ''))) return null;
    const test = new Map(Object.values(r.testTokens || {}).filter((t) => RE_ADDR.test(t.address || '')).map((t) => [lc(t.address), t]));
    // listed = checked by OysBio: the wrapped coin, the testnet stand-ins, and any address in swap.listed of the registry
    const listed = new Set([lc(s.woys), ...test.keys(), ...(Array.isArray(s.listed) ? s.listed.map(lc) : [])]);
    return { router: lc(s.router), factory: lc(s.factory), woys: lc(s.woys), deployBlock: Number(s.deployBlock) || 0, feeBps: Number(s.feeBps) || 30, registry: s, test, listed };
  }
  async function call(to, abi, functionName, args = []) {
    const data = encodeFunctionData({ abi, functionName, args });
    return decodeFunctionResult({ abi, functionName, data: await rpc('eth_call', [{ to, data, gas: CALL_GAS }, 'latest']) });
  }

  // token facts, cached for the life of the process once all were read (symbol and decimals of a deployed token never change)
  const tokenCache = new Map();
  async function token(address) {
    const a = lc(address);
    const hit = tokenCache.get(a);
    if (hit && (!hit.until || Date.now() < hit.until)) return hit.t;
    const c = config();
    const [name, symbol, decimals] = await many([[a, SEL.name], [a, SEL.symbol], [a, SEL.decimals]]);
    const whole = [name, symbol, decimals].every((x) => x != null);
    // a wrong number of decimals makes every amount of the token wrong: for a listed token no answer is better
    if (!whole && c && c.listed.has(a)) throw new Error(`the listed token ${a} could not be read`);
    const dec = decodeDecimals(decimals);
    const t = {
      address: a, name: decodeAbiString(name, 64) || 'Unknown token', symbol: decodeAbiString(symbol, 16) || '???',
      decimals: dec == null || dec > 36 ? 18 : dec, wrapped: !!c && a === c.woys, test: !!c && c.test.has(a), listed: !!c && c.listed.has(a),
    };
    tokenCache.set(a, { t, until: whole ? 0 : Date.now() + TOKEN_RETRY });
    return t;
  }

  // the pools: list from the factory (new ones appear without a restart), reserves refreshed on demand
  let known = [];
  let ranked = { at: 0, of: 0, list: [] };
  let pairFactory = '';
  let reading = null;
  function pairs() {
    if (!reading) reading = readPairs().finally(() => { reading = null; });
    return reading;
  }
  const addressOf = (h) => (typeof h === 'string' && /^0x0{24}[0-9a-f]{40}$/i.test(h) && !/^0x0{64}$/.test(h) ? '0x' + h.slice(26).toLowerCase() : null);
  async function readPairs() {
    const c = config();
    if (!c) return [];
    const { FACTORY_ABI, PAIR_ABI } = await core();
    if (pairFactory !== c.factory) {
      known = [];
      ranked = { at: 0, of: 0, list: [] };
      pairFactory = c.factory;
      tokenCache.clear();
    }
    const data = (abi, functionName, args = []) => encodeFunctionData({ abi, functionName, args });
    const TOKEN0 = data(PAIR_ABI, 'token0');
    const TOKEN1 = data(PAIR_ABI, 'token1');
    const total = Number(await call(c.factory, FACTORY_ABI, 'allPairsLength'));
    const n = Math.min(MAX_KNOWN, total);
    while (known.length < n) {
      const from = known.length;
      const some = (await many(Array.from({ length: Math.min(500, n - from) }, (_, i) => [c.factory, data(FACTORY_ABI, 'allPairs', [BigInt(from + i)])]))).map(addressOf);
      const sides = (await many(some.flatMap((a) => [[a || c.factory, TOKEN0], [a || c.factory, TOKEN1]]))).map(addressOf);
      some.forEach((address, i) => {
        if (!address || !sides[2 * i] || !sides[2 * i + 1]) throw new Error('the list of pools could not be read');
      });
      some.forEach((address, i) => known.push({ address, token0: sides[2 * i], token1: sides[2 * i + 1] }));
    }
    if (total <= MAX_PAIRS) return known;
    if (ranked.of === total && Date.now() - ranked.at < RANK_TTL) return ranked.list;
    return rankPairs(c, total, data);
  }
  // more pools than are shown
  async function rankPairs(c, total, data) {
    const { FACTORY_ABI } = await core();
    const have = new Set(known.map((p) => p.address));
    const checked = [...c.listed].slice(0, 30).sort();
    // asked by name, so no number of pools in front of them can hide them
    const couples = checked.flatMap((a, i) => checked.slice(i + 1).map((b) => [a, b]));
    const named = (await many(couples.map(([a, b]) => [c.factory, data(FACTORY_ABI, 'getPair', [a, b])]))).map(addressOf);
    named.forEach((address, i) => {
      if (address && known.length >= MAX_KNOWN && !have.has(address)) known.push({ address, token0: couples[i][0], token1: couples[i][1] });
    });
    const first = new Set(named.filter(Boolean));
    const reserves = await many(known.map((p) => [p.address, SEL.getReserves]));
    const weight = (p, i) => {
      const r = [word(reserves[i], 0), word(reserves[i], 1)];
      if (p.token0 === c.woys) return r[0];
      if (p.token1 === c.woys) return r[1];
      return 0n;
    };
    const rows = known.map((p, i) => ({ p, w: weight(p, i), top: first.has(p.address), checked: c.listed.has(p.token0) || c.listed.has(p.token1), i }));
    rows.sort((x, y) => Number(y.top) - Number(x.top) || (x.w < y.w ? 1 : x.w > y.w ? -1 : 0) || Number(y.checked) - Number(x.checked) || x.i - y.i);
    ranked = { at: Date.now(), of: total, list: rows.slice(0, MAX_PAIRS).map((r) => r.p) };
    return ranked.list;
  }

  // Swap, Mint and Burn events of every pool into swap_events
  let scanning = null;
  let lastScan = 0;
  async function scan() {
    const c = config();
    if (!c) return;
    const { PAIR_ABI } = await core();
    const events = PAIR_ABI.filter((x) => x.type === 'event');
    const topics = events.map((e) => toEventSelector(e));
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    await pairs();
    // the events of every known pool, also of those that are not shown today
    const of = new Map(known.map((p) => [p.address, p]));
    if (!of.size) return;
    // always with an address filter, in groups of MAX_PAIRS pools: without one, every scan would read the logs of every contract
    // of the chain
    const addrs = [...of.keys()];
    const groups = [];
    for (let i = 0; i < addrs.length; i += MAX_PAIRS) groups.push(addrs.slice(i, i + MAX_PAIRS));
    const key = `swap_scanned:${c.factory}`;
    const seen = Q.meta.get(key);
    // a new factory: the events of the previous one's pools go (one factory per network)
    if (!seen) Q.clear.run();
    const done = Number((seen || {}).v ?? c.deployBlock - 1);
    const from = Math.max(c.deployBlock, done - RESCAN + 1, 0);
    const found = [];
    for (let a = from; a <= head; a += CHUNK) {
      const b = Math.min(head, a + CHUNK - 1);
      const logs = [];
      for (const address of groups) logs.push(...((await rpc('eth_getLogs', [{ fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), address, topics: [topics] }])) || []));
      logs.sort((x, y) => Number(BigInt(x.blockNumber)) - Number(BigInt(y.blockNumber)) || Number(BigInt(x.logIndex)) - Number(BigInt(y.logIndex)));
      for (const l of logs) {
        if (!of.has(lc(l.address))) continue;
        let d;
        try {
          d = decodeEventLog({ abi: events, data: l.data, topics: l.topics });
        } catch {
          continue;
        }
        found.push({ l, d });
      }
    }
    const tsOf = new Map();
    for (const { l } of found) {
      const n = Number(BigInt(l.blockNumber));
      if (tsOf.has(n)) continue;
      const row = Q.blockTs.get(n);
      if (row && row.ts) tsOf.set(n, row.ts);
      else {
        const blk = await rpc('eth_getBlockByNumber', ['0x' + n.toString(16), false]);
        tsOf.set(n, blk ? Number(BigInt(blk.timestamp)) : null);
      }
    }
    db.exec('BEGIN');
    try {
      Q.del.run(from);
      for (const { l, d } of found) {
        const n = Number(BigInt(l.blockNumber));
        const x = d.args;
        const kind = d.eventName === 'Swap' ? 'swap' : d.eventName === 'Mint' ? 'add' : 'remove';
        const s = (v) => (v == null ? null : v.toString());
        Q.ins.run(lc(l.address), n, lc(l.transactionHash), Number(BigInt(l.logIndex)), tsOf.get(n) ?? null, kind, lc(x.sender), lc(x.to || ''),
          s(x.amount0In ?? x.amount0), s(x.amount1In ?? x.amount1), s(x.amount0Out ?? null), s(x.amount1Out ?? null));
      }
      Q.setMeta.run(key, String(head));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  async function fresh() {
    if (Date.now() - lastScan < INFO_TTL) return;
    if (!scanning) {
      scanning = scan().then(() => { lastScan = Date.now(); }).catch((e) => log && log(`swap scan: ${e.message}`)).finally(() => { scanning = null; });
    }
    await scanning;
  }

  // eth_call for many targets in one JSON-RPC batch (one round trip), each result raw hex or null
  async function many(calls) {
    const list = calls.map(([to, data]) => ['eth_call', [{ to, data, gas: CALL_GAS }, 'latest']]);
    if (rpcBatch) return rpcBatch(list, true);
    return Promise.all(list.map(([m, p]) => rpc(m, p).catch(() => null)));
  }
  // pools with token facts and reserves, in the shape swap-core expects
  async function poolViews(ps) {
    const res = await many(ps.flatMap((p) => [[p.address, SEL.getReserves], [p.address, SEL.totalSupply]]));
    const out = [];
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const [t0, t1] = [await token(p.token0), await token(p.token1)];
      out.push({
        address: p.address, token0: p.token0, token1: p.token1, reserve0: word(res[2 * i], 0).toString(), reserve1: word(res[2 * i], 1).toString(), tsLast: Number(word(res[2 * i], 2)), totalSupply: word(res[2 * i + 1], 0).toString(),
        token0Symbol: t0.symbol, token1Symbol: t1.symbol, token0Decimals: t0.decimals, token1Decimals: t1.decimals,
      });
    }
    return out;
  }
  const evRow = (r) => ({ amount0In: BigInt(r.a0in || 0), amount1In: BigInt(r.a1in || 0), amount0Out: BigInt(r.a0out || 0), amount1Out: BigInt(r.a1out || 0) });

  // on the Mainnet the published OYS price is the pool's time-weighted average over OYS_PRICE_TWAP_SECONDS (30 minutes by
  // default; 0 = the current pool price, as on the Testnet), read from the pool's own price accumulators.
  const twapEnv = Number(process.env.OYS_PRICE_TWAP_SECONDS);
  const TWAP_SECONDS = network.testnet ? 0 : process.env.OYS_PRICE_TWAP_SECONDS && Number.isFinite(twapEnv) && twapEnv >= 0 ? Math.floor(twapEnv) : 1800;
  const twapBook = createTwapBook({ windowSec: TWAP_SECONDS, keepSec: Math.max(2 * TWAP_SECONDS, 3600) });
  async function twapOf(p, K2) {
    const [c0, c1] = await many([[p.address, SEL.price0CumulativeLast], [p.address, SEL.price1CumulativeLast]]);
    if (c0 == null || c1 == null) return null;
    const t = Math.max(Math.floor(Date.now() / 1000), p.tsLast);
    const now = cumulativeAt({ cum0: word(c0, 0), cum1: word(c1, 0), r0: p.reserve0, r1: p.reserve1, tsLast: p.tsLast }, t);
    twapBook.add(p.address, now);
    return twapBook.price(p.address, now, { baseIs0: K2.orient(p).baseIs0, dec0: p.token0Decimals, dec1: p.token1Decimals });
  }

  // a reading a minute even when nobody asks, so the window is always covered
  if (TWAP_SECONDS > 0) {
    const t = setInterval(() => { if (config()) apiInfo().catch(() => {}); }, 60000);
    if (t.unref) t.unref();
  }

  let info = null;
  let infoPending = null;
  // many visitors at once share one build of the answer
  function apiInfo() {
    const c = config();
    if (!c) return Promise.resolve({ enabled: false, reason: 'The DEX is not deployed on this network yet.' });
    if (info && info.factory === c.factory && Date.now() - info.at < INFO_TTL) return Promise.resolve(info.body);
    if (!infoPending) infoPending = buildInfo(c).finally(() => { infoPending = null; });
    return infoPending;
  }
  async function buildInfo(c) {
    await fresh();
    const K2 = await core();
    const list = await poolViews(await pairs());
    const { FACTORY_ABI } = K2;
    const feeTo = lc(await call(c.factory, FACTORY_ABI, 'feeTo').catch(() => '0x' + '0'.repeat(40)));
    const feeOn = !/^0x0{40}$/.test(feeTo);
    const now = Math.floor(Date.now() / 1000);
    for (const p of list) {
      const { baseIs0 } = K2.orient(p);
      p.base = baseIs0 ? p.token0 : p.token1;
      p.quote = baseIs0 ? p.token1 : p.token0;
      p.price = K2.poolPrice(p);
      const day = Q.since.all(p.address, now - 86400);
      let volume = 0;
      for (const r of day) volume += K2.tradeOf(p, evRow(r)).quote;
      const open = Q.lastBefore.get(p.address, now - 86400) || day[0];
      const openPrice = open ? K2.tradeOf(p, evRow(open)).price : null;
      p.volume24h = volume;
      p.trades24h = day.length;
      p.change24h = openPrice ? p.price / openPrice - 1 : null;
      // depth on the quote side, counted twice (both sides hold the same value at the pool price)
      const qRes = Number(baseIs0 ? p.reserve1 : p.reserve0) / 10 ** (baseIs0 ? p.token1Decimals : p.token0Decimals);
      p.liquidityQuote = qRes * 2;
    }
    // values in US dollars where a stable coin prices them: stable-quoted pools directly, OYS-quoted pools through the deepest
    // OYS/stable pool; anything else stays without a dollar value.
    // A stable coin must be a token OysBio checked (c.listed: swap.listed of the registry, testnet stand-ins), not just a symbol:
    // anyone can deploy a token called "USDC" or "OYSD" and pair it with WOYS at any price. The OYS price also needs MIN_OYS_PRICE_DEPTH
    // dollars of depth on Mainnet, so a dust pool cannot set it. The RPC (oys_getPrice), the wallet and the Portfolio page all
    // read this one price.
    const stable = (sym, a) => isDollar(c, a, sym);
    const symOf = (p, a) => (a === p.token0 ? p.token0Symbol : p.token1Symbol);
    const depthEnv = Number(process.env.OYS_PRICE_MIN_DEPTH_USD);
    const MIN_OYS_PRICE_DEPTH = network.testnet ? 0 : process.env.OYS_PRICE_MIN_DEPTH_USD && Number.isFinite(depthEnv) && depthEnv >= 0 ? depthEnv : 1000;
    let oysUsd = null;
    let oysUsdToken = null;
    let depth = 0;
    let oysUsdSpot = null;
    let oysUsdPool = null;
    for (const p of list) {
      if (p.base === c.woys && stable(symOf(p, p.quote), p.quote)) {
        // every OYS/stable pool keeps its readings, so a pool that becomes the deepest already has a full window
        if (TWAP_SECONDS > 0) p.twap = await twapOf(p, K2).catch(() => null);
        if (p.liquidityQuote >= MIN_OYS_PRICE_DEPTH && p.liquidityQuote > depth) { oysUsdSpot = p.price; oysUsdToken = p.quote; oysUsdPool = p; depth = p.liquidityQuote; }
      }
    }
    // with a TWAP window the price is the average over the window, or none until a full window has been seen
    oysUsd = oysUsdPool ? (TWAP_SECONDS > 0 ? oysUsdPool.twap ?? null : oysUsdSpot) : null;
    for (const p of list) {
      const per = stable(symOf(p, p.quote), p.quote) ? 1 : p.quote === c.woys ? oysUsd : null;
      p.liquidityUsd = per == null ? null : p.liquidityQuote * per;
      p.volume24hUsd = per == null ? null : p.volume24h * per;
      // no dollar price for a token OysBio has not checked: its own pool, however thin, would set it
      p.priceUsd = per == null || !c.listed.has(p.base) ? null : p.price * per;
      // Nothing left to trade against: only the locked minimum and the protocol's small share remain after everyone
      // withdrew. Such pools are left out of the lists (a deposit fills them again). Measured by what the pool
      // holds: under one cent where a dollar value is known, else under 0.001 of the coin on its coin side.
      const coin = p.token0 === c.woys ? Number(p.reserve0) / 1e18 : p.token1 === c.woys ? Number(p.reserve1) / 1e18 : null;
      p.empty = BigInt(p.totalSupply) <= 1000n || (p.liquidityUsd != null ? p.liquidityUsd < 0.01 : coin != null && coin < 0.001);
    }
    const tokens = new Map();
    tokens.set(K2.NATIVE, { address: K2.NATIVE, name: network.name.replace(/ (Chain )?(Testnet|Mainnet)$/i, '') + ' coin', symbol: network.symbol, decimals: 18, native: true, listed: true, logo: '/brand/oys-coin.svg' });
    const add = async (a) => {
      const t = await token(a);
      if (!tokens.has(t.address)) tokens.set(t.address, { ...t, dollar: isDollar(c, t.address, t.symbol), logo: (logos && (await logos.get(t.address).catch(() => null))) || null });
    };
    // always in the list, with or without a pool: the wrapped coin and the tokens OysBio has checked
    for (const a of c.listed) await add(a);
    // and the tokens of every pool that has something in it (a token left in an emptied pool can still be pasted)
    for (const p of list) if (!p.empty) { await add(p.token0); await add(p.token1); }
    const body = {
      enabled: true, chainId: network.chainId, symbol: network.symbol, testnet: !!network.testnet,
      name: c.registry.name || 'OysBio DeFi', router: c.router, factory: c.factory, woys: c.woys, feeBps: c.feeBps,
      // read from the factory: when feeTo is set, one sixth of the 0.30% fee (0.05%) is minted to it as pool tokens
      protocolFee: feeOn ? 'on' : 'off', feeTo: feeOn ? feeTo : null, lpFeeBps: feeOn ? 25 : 30, protocolFeeBps: feeOn ? 5 : 0, maxPairs: MAX_PAIRS,
      lp: c.registry.lp || null, engine: c.registry.engine || '', note: c.registry.note || '',
      pairs: list, tokens: [...tokens.values()], trades: Q.count.get().n, oysUsd, oysUsdToken, oysUsdSpot, oysUsdTwapSeconds: TWAP_SECONDS || null, updatedAt: now,
    };
    info = { at: Date.now(), factory: c.factory, body };
    return body;
  }

  async function pairFrom(params) {
    const want = lc(params.get('pair'));
    const body = await apiInfo();
    if (!body.enabled) throw httpError(404, body.reason);
    const p = want ? body.pairs.find((x) => x.address === want) : body.pairs[0];
    if (!p) throw httpError(404, 'No such pool.');
    return p;
  }
  async function apiTrades(params) {
    const K2 = await core();
    const limit = Math.min(100, Math.max(1, Math.floor(Number(params.get('limit'))) || 50));
    if (!params.get('pair')) {
      const body = await apiInfo();
      if (!body.enabled) return { trades: [] };
      const byAddr = new Map(body.pairs.map((p) => [p.address, p]));
      return { trades: Q.recentAll.all(limit).filter((r) => byAddr.has(r.pair)).map((r) => ({ pair: r.pair, ...shape(K2, byAddr.get(r.pair), r) })) };
    }
    const p = await pairFrom(params);
    return { pair: p.address, trades: Q.recent.all(p.address, limit).map((r) => shape(K2, p, r)) };
  }
  function shape(K2, p, r) {
    const t = K2.tradeOf(p, evRow(r));
    return { tx: r.tx, block: r.block, ts: r.ts, side: t.side, base: t.base, quote: t.quote, price: t.price, trader: r.recipient || r.sender };
  }
  const candleCache = new Map();
  async function apiCandles(params) {
    const K2 = await core();
    const p = await pairFrom(params);
    const interval = Object.hasOwn(INTERVALS, String(params.get('interval'))) ? Number(params.get('interval')) : 3600;
    const limit = Math.min(500, Math.max(10, Math.floor(Number(params.get('limit'))) || 120));
    const ck = `${p.address}:${interval}:${limit}`;
    const hit = candleCache.get(ck);
    if (hit && Date.now() - hit.at < CANDLE_TTL) return hit.body;
    if (candleCache.size > 500) candleCache.clear();
    const now = Math.floor(Date.now() / 1000);
    const start = (Math.floor(now / interval) - limit + 1) * interval;
    const rows = Q.since.all(p.address, start);
    const prev = Q.lastBefore.get(p.address, start);
    let last = prev ? K2.tradeOf(p, evRow(prev)).price : null;
    const buckets = new Map();
    for (const r of rows) {
      const t = K2.tradeOf(p, evRow(r));
      if (!(t.price > 0)) continue;
      const k = Math.floor(r.ts / interval) * interval;
      const b = buckets.get(k) || { t: k, o: last ?? t.price, h: -Infinity, l: Infinity, c: t.price, v: 0, n: 0 };
      b.h = Math.max(b.h, t.price, b.o);
      b.l = Math.min(b.l, t.price, b.o);
      b.c = t.price;
      b.v += t.quote;
      b.n++;
      buckets.set(k, b);
      last = t.price;
    }
    // empty intervals carry the last price forward, so the chart is continuous
    const out = [];
    let carry = prev ? K2.tradeOf(p, evRow(prev)).price : null;
    for (let k = start; k <= now; k += interval) {
      const b = buckets.get(k);
      if (b) { out.push(b); carry = b.c; } else if (carry != null) out.push({ t: k, o: carry, h: carry, l: carry, c: carry, v: 0, n: 0 });
    }
    const body = { pair: p.address, interval, candles: out, price: p.price };
    candleCache.set(ck, { at: Date.now(), body });
    return body;
  }

  async function apiAccount(addr) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'Bad address.');
    const a = lc(addr);
    const body = await apiInfo();
    if (!body.enabled) return { enabled: false, balances: {}, positions: [] };
    const { NATIVE } = await core();
    const balances = {};
    balances[NATIVE] = BigInt(await rpc('eth_getBalance', [a, 'latest'])).toString();
    const data = SEL.balanceOf + a.slice(2).padStart(64, '0');
    const toks = body.tokens.filter((t) => !t.native);
    const res = await many([...toks.map((t) => [t.address, data]), ...body.pairs.map((p) => [p.address, data])]);
    toks.forEach((t, i) => { balances[t.address] = word(res[i], 0).toString(); });
    const positions = [];
    body.pairs.forEach((p, i) => {
      const lp = word(res[toks.length + i], 0);
      if (lp === 0n) return;
      const supply = BigInt(p.totalSupply);
      positions.push({
        pair: p.address, lp: lp.toString(), share: supply > 0n ? Number((lp * 1000000n) / supply) / 1e6 : 0,
        amount0: supply > 0n ? ((lp * BigInt(p.reserve0)) / supply).toString() : '0', amount1: supply > 0n ? ((lp * BigInt(p.reserve1)) / supply).toString() : '0',
      });
    });
    return { enabled: true, address: a, balances, positions };
  }

  return { apiInfo, apiTrades, apiCandles, apiAccount, config };
}

module.exports = { createSwap };
