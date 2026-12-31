'use strict';
// The OysBio NFT market (OysBioNFTMarketV3; versions 1 and 2 are still understood) for the explorer API: open listings (whether each can be
// bought right now), recent sales, totals, the NFTs a wallet holds that it could list, and what it left on an earlier market contract. Read-only.
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, toEventSelector, parseAbi, formatEther, parseEther } = require('viem');
const { decodeAbiString } = require('./tokenmeta.js');
const { createHeavy } = require('./heavy.js');
const { createCostCache } = require('./ttlcache.js');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RESCAN = 64;
const CHUNK = 2000;
const TTL = 4000;
// Listings checked with isLive per refresh (newest first); older ones wait until newer ones sell or end.
const MAX_LISTINGS = 200;
// listings looked at to find MAX_LISTINGS that are still live on the contract
const MAX_SCAN = 2000;
// Collections in the list (with sales first, then verified source, then new ones), tokens of one collection read for its pages.
const MAX_COLLECTIONS = 500;
const MAX_ITEMS = 10_000;
const MAX_RECEIVED = 20_000; // NFT transfers to one address that are looked at
const lc = (a) => String(a || '').toLowerCase();
// Gas cap for every read: collections are anyone's code (isLive calls into them), and a read that burns gas on
// purpose must not cost the node more than this (normal reads use well under 50,000).
const CALL_GAS = '0x30d40';
const SEL = { name: '0x06fdde03', symbol: '0x95d89b41' };
const u256 = (v) => BigInt(v).toString(16).padStart(64, '0');
const addr32 = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const NAME_TTL = 10 * 60 * 1000;

/**
 * One raw answer of listings(collection, tokenId). Version 3 returns seven words: seller, expires, the fee and the royalty of
 * the moment of listing (the most the sale pays), price, the number of the listing (a purchase names it) and, for an OysBio
 * name, the block it was registered in. Version 2 returns the first five, version 1 three: seller, price, expires.
 * Anything else (a failed call, another contract) is no listing.
 */
function readListing(h) {
  if (typeof h !== 'string' || !/^0x[0-9a-fA-F]*$/.test(h)) return null;
  const words = (h.length - 2) / 64;
  if (words !== 7 && words !== 5 && words !== 3) return null;
  const w = (i) => BigInt('0x' + h.slice(2 + 64 * i, 66 + 64 * i));
  const seller = '0x' + h.slice(26, 66).toLowerCase();
  if (words === 3) return { seller, price: w(1), expires: Number(w(2)), feeBps: null, royaltyBps: null };
  const l = { seller, expires: Number(w(1)), feeBps: Number(w(2)), royaltyBps: Number(w(3)), price: w(4) };
  return words === 7 ? { ...l, id: w(5).toString(), registration: Number(w(6)) } : l;
}

const ABI = parseAbi([
  'event Listed(address indexed collection, uint256 indexed tokenId, address indexed seller, uint256 price, uint64 expires, uint64 id)',
  'event Listed(address indexed collection, uint256 indexed tokenId, address indexed seller, uint256 price, uint64 expires)', // versions 1 and 2
  'event Cancelled(address indexed collection, uint256 indexed tokenId, address indexed seller)',
  'event Sold(address indexed collection, uint256 indexed tokenId, address indexed seller, address buyer, uint256 price, uint256 fee, address royaltyReceiver, uint256 royalty)',
  'function isLive(address collection, uint256 tokenId) view returns (bool)',
  'function feeBps() view returns (uint16)',
  'function paused() view returns (bool)',
  'function credits(address) view returns (uint256)',
  'function listings(address collection, uint256 tokenId) view returns (address seller, uint64 expires, uint16 feeBps, uint16 royaltyBps, uint128 price)',
]);
const NFT_ABI = parseAbi(['function name() view returns (string)', 'function symbol() view returns (string)', 'function ownerOf(uint256) view returns (address)']);

function createMarket({ db, rpc, rpcBatch, systemContracts, network, httpError, log, nftMedia = null, heavy = createHeavy({ db }) }) {
  db.exec(`CREATE TABLE IF NOT EXISTS market_events (
             block INTEGER NOT NULL, tx TEXT NOT NULL, log_idx INTEGER NOT NULL, ts INTEGER, kind TEXT NOT NULL,
             collection TEXT NOT NULL, token_id TEXT NOT NULL, seller TEXT, buyer TEXT, price TEXT, expires INTEGER,
             fee TEXT, royalty TEXT, royalty_to TEXT, market TEXT, PRIMARY KEY (tx, log_idx));
           CREATE INDEX IF NOT EXISTS market_events_item ON market_events (collection, token_id, block, log_idx);
           CREATE INDEX IF NOT EXISTS market_events_kind ON market_events (kind, block DESC);
           -- one NFT, and what an address received: anybody's contract writes these events for next to nothing
           CREATE INDEX IF NOT EXISTS transfers_item ON transfers (token, token_id, block DESC, log_idx DESC) WHERE value IS NULL;
           CREATE INDEX IF NOT EXISTS transfers_nft_in ON transfers (recipient, block DESC, log_idx DESC) WHERE value IS NULL;`);
  // rows without a market contract: everything is read again. The note of how far they were read ("market_scanned") is also there
  // after a step back to an earlier explorer
  const hasMarket = db.prepare('PRAGMA table_info(market_events)').all().some((c) => c.name === 'market');
  if (!hasMarket) db.exec('ALTER TABLE market_events ADD COLUMN market TEXT');
  if (!hasMarket || db.prepare("SELECT 1 FROM meta WHERE k LIKE 'market_scanned:%' LIMIT 1").get()) {
    db.exec("DELETE FROM market_events; DELETE FROM meta WHERE k LIKE 'market_scanned:%' OR k LIKE 'market_log:%'");
  }
  const Q = {
    del: db.prepare('DELETE FROM market_events WHERE market = ? AND block >= ?'),
    ins: db.prepare('INSERT OR REPLACE INTO market_events (market, block, tx, log_idx, ts, kind, collection, token_id, seller, buyer, price, expires, fee, royalty, royalty_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    // The last event of every item in the current market; a listing is open when that last event is "listed". Anyone can list
    // anything: verified collections come first, and within them the newest listing of every collection before the second one of
    // any, so a flood from one collection cannot push the others out; among those, the collections the market has known longest
    // come first, so many new collections cannot push an established one out either.
    open: db.prepare(`WITH seen AS (SELECT collection, MIN(block) AS since FROM market_events WHERE market = @market GROUP BY collection)
                      SELECT e.*, EXISTS (SELECT 1 FROM contracts c WHERE c.address = e.collection) AS verified, s.since,
                        ROW_NUMBER() OVER (PARTITION BY e.collection ORDER BY e.block DESC, e.log_idx DESC) AS nth FROM market_events e JOIN (
                        SELECT collection, token_id, MAX(block * 100000 + log_idx) AS k FROM market_events WHERE market = @market GROUP BY collection, token_id
                      ) m ON m.collection = e.collection AND m.token_id = e.token_id AND m.k = e.block * 100000 + e.log_idx
                      JOIN seen s ON s.collection = e.collection
                      WHERE e.market = @market AND e.kind = 'listed' AND (COALESCE(e.expires, 0) = 0 OR e.expires > @now)
                      ORDER BY verified DESC, nth, s.since ASC, e.block DESC LIMIT ${MAX_SCAN}`),
    sales: db.prepare("SELECT * FROM market_events WHERE kind = 'sold' ORDER BY block DESC, log_idx DESC LIMIT ?"),
    totals: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(price AS REAL)), 0) AS v FROM market_events WHERE kind = 'sold'"),
    day: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(price AS REAL)), 0) AS v FROM market_events WHERE kind = 'sold' AND ts >= ?"),
    blockTs: db.prepare('SELECT ts FROM blocks WHERE number = ?'),
    // source verified on this explorer (Studio collections are verified automatically, verified_by = OysBio Studio)
    verified: db.prepare('SELECT verified_by FROM contracts WHERE address = ?'),
    meta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    delMeta: db.prepare('DELETE FROM meta WHERE k = ?'),
    scans: db.prepare("SELECT k FROM meta WHERE k LIKE 'market_log:%'"),
    // ERC-721 tokens whose last transfer went to this address (candidates; ownerOf confirms), out of the newest MAX_RECEIVED it got.
    // Chosen as the listings above, so made-up transfers of one collection, or of many new ones, cannot push out what it really holds
    held: db.prepare(`WITH got AS (SELECT token, token_id, block, log_idx FROM transfers WHERE recipient = ? AND value IS NULL AND token_id IS NOT NULL
                                  ORDER BY block DESC, log_idx DESC LIMIT ${MAX_RECEIVED})
                      SELECT x.token, x.token_id, x.block, x.log_idx, EXISTS (SELECT 1 FROM contracts c WHERE c.address = x.token) AS verified,
                        ROW_NUMBER() OVER (PARTITION BY x.token ORDER BY x.block DESC, x.log_idx DESC) AS nth,
                        (SELECT t.first_block FROM tokens t WHERE t.address = x.token) AS since
                      FROM got x WHERE NOT EXISTS (SELECT 1 FROM transfers y WHERE y.token = x.token AND y.token_id = x.token_id AND y.value IS NULL
                                                   AND (y.block, y.log_idx) > (x.block, x.log_idx))
                      ORDER BY verified DESC, nth, since ASC, x.block DESC LIMIT 120`),
  };

  function config() {
    const r = systemContracts();
    const m = r && r.market;
    if (!m || !RE_ADDR.test(m.address || '')) return null;
    // the contracts the market had before (registry "marketPrevious"): their sales stay in an NFT's history
    const previous = (r.marketPrevious || []).filter((p) => p && RE_ADDR.test(p.address || '') && Number(p.deployBlock) > 0 && lc(p.address) !== lc(m.address)).map((p) => ({ address: lc(p.address), deployBlock: Number(p.deployBlock), version: p.version || null }));
    return { address: lc(m.address), deployBlock: Number(m.deployBlock) || 0, registry: m, previous };
  }
  async function call(to, abi, functionName, args = []) {
    const data = encodeFunctionData({ abi, functionName, args });
    return decodeFunctionResult({ abi, functionName, data: await rpc('eth_call', [{ to, data, gas: CALL_GAS }, 'latest']) });
  }
  // many reads in one JSON-RPC batch (one round trip); each result is raw hex, or null when the call failed
  async function many(calls) {
    const list = calls.map(([to, data]) => ['eth_call', [{ to, data, gas: CALL_GAS }, 'latest']]);
    if (rpcBatch) return rpcBatch(list, true);
    return Promise.all(list.map(([m, p]) => rpc(m, p).catch(() => null)));
  }
  const IS_LIVE = encodeFunctionData({ abi: ABI, functionName: 'isLive', args: ['0x0000000000000000000000000000000000000000', 0n] }).slice(0, 10);
  const OWNER_OF = encodeFunctionData({ abi: NFT_ABI, functionName: 'ownerOf', args: [0n] }).slice(0, 10);
  const LISTINGS = encodeFunctionData({ abi: ABI, functionName: 'listings', args: ['0x0000000000000000000000000000000000000000', 0n] }).slice(0, 10);
  const GET_APPROVED = '0x081812fc'; // getApproved(uint256)
  // what a purchase must name on version 3: the number of the listing, and the registration it keeps for an OysBio name
  const saleKeys = (x) => (x && x.id != null ? { listingId: x.id, registration: x.registration } : {});
  const isOpen = (x) => x.price > 0n && (!x.expires || x.expires > Math.floor(Date.now() / 1000));

  // Prices `seller` left on the earlier market contracts for these NFTs (`mine`: the ones it holds). They are not for sale on
  // the pages any more; the seller cancels them there, or lists again. active: that contract can still sell it at that price.
  async function earlierPrices(c, seller, mine) {
    const asks = c.previous.flatMap((p) => mine.map((n) => [p, n]));
    const raw = await many(asks.map(([p, n]) => [p.address, LISTINGS + addr32(n.collection) + u256(n.tokenId)]));
    const found = asks.map(([p, n], i) => ({ p, n, x: readListing(raw[i]) })).filter(({ x }) => x && x.seller === seller && isOpen(x));
    const ap = await many(found.map(({ n }) => [n.collection, GET_APPROVED + u256(n.tokenId)]));
    return found.map(({ p, n, x }, i) => ({
      market: p.address, version: p.version, collection: n.collection, tokenId: n.tokenId, name: n.name, itemName: n.itemName || null,
      price: formatEther(x.price), priceWei: x.price.toString(), expires: x.expires || null, active: !!ap[i] && ap[i].length === 66 && '0x' + ap[i].slice(26).toLowerCase() === p.address,
    }));
  }

  let scanning = null;
  let lastScan = 0;
  async function scan() {
    const c = config();
    if (!c) return;
    const head = Number(BigInt(await rpc('eth_blockNumber')));
    // what each contract was read for (everything, or only its sales) and how far. A contract that changes its part, or
    // leaves the registry, loses its rows with that note, so it is read again from its first block if it comes back.
    const plan = [{ ...c, key: `market_log:now:${c.address}`, kinds: ['Listed', 'Cancelled', 'Sold'] }, ...c.previous.map((p) => ({ ...p, key: `market_log:sales:${p.address}`, kinds: ['Sold'] }))];
    const keep = new Set(plan.map((p) => p.key));
    for (const { k } of Q.scans.all()) {
      if (keep.has(k)) continue;
      Q.del.run(k.slice(k.lastIndexOf(':') + 1), 0);
      Q.delMeta.run(k);
    }
    for (const p of plan) await scanOne(p, head);
  }
  async function scanOne(c, head) {
    const events = ABI.filter((x) => x.type === 'event' && c.kinds.includes(x.name));
    const topics = events.map((e) => toEventSelector(e));
    const done = Number((Q.meta.get(c.key) || {}).v ?? c.deployBlock - 1);
    const from = Math.max(c.deployBlock, done - RESCAN + 1, 0);
    const found = [];
    for (let a = from; a <= head; a += CHUNK) {
      const b = Math.min(head, a + CHUNK - 1);
      const logs = await rpc('eth_getLogs', [{ fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), address: c.address, topics: [topics] }]);
      for (const l of logs || []) {
        try {
          found.push({ l, d: decodeEventLog({ abi: events, data: l.data, topics: l.topics }) });
        } catch {
        }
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
      Q.del.run(c.address, from);
      for (const { l, d } of found) {
        const n = Number(BigInt(l.blockNumber));
        const x = d.args;
        const kind = d.eventName === 'Listed' ? 'listed' : d.eventName === 'Cancelled' ? 'cancelled' : 'sold';
        const s = (v) => (v == null ? null : v.toString());
        Q.ins.run(c.address, n, lc(l.transactionHash), Number(BigInt(l.logIndex)), tsOf.get(n) ?? null, kind, lc(x.collection), x.tokenId.toString(), lc(x.seller),
          lc(x.buyer || ''), s(x.price), x.expires == null ? null : Number(x.expires), s(x.fee), s(x.royalty), lc(x.royaltyReceiver || ''));
      }
      Q.setMeta.run(c.key, String(head));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  async function fresh() {
    if (Date.now() - lastScan < TTL) return;
    if (!scanning) scanning = scan().then(() => { lastScan = Date.now(); }).catch((e) => log && log(`market scan: ${e.message}`)).finally(() => { scanning = null; });
    await scanning;
  }

  const names = new Map();
  async function collection(a) {
    const hit = names.get(a);
    if (hit && Date.now() - hit.at < NAME_TTL) return hit.v;
    if (names.size > 2000) names.clear();
    // names are cleaned of hidden and direction-changing characters, so a collection cannot disguise its name
    const [name, symbol] = await many([[a, SEL.name], [a, SEL.symbol]]);
    const row = Q.verified.get(a);
    const v = { name: decodeAbiString(name, 64) || 'Unnamed collection', symbol: decodeAbiString(symbol, 16) || '', verified: !!row, studio: !!row && row.verified_by === 'OysBio Studio' };
    names.set(a, { at: Date.now(), v });
    return v;
  }

  let cache = null;
  let pending = null;
  function apiInfo() {
    const c = config();
    if (!c) return Promise.resolve({ enabled: false, reason: 'The NFT market is not deployed on this network yet.' });
    if (cache && cache.address === c.address && Date.now() - cache.at < TTL) return Promise.resolve(cache.body);
    if (!pending) pending = buildInfo(c).finally(() => { pending = null; });
    return pending;
  }
  async function buildInfo(c) {
    await fresh();
    const now = Math.floor(Date.now() / 1000);
    const [feeBps, paused] = await Promise.all([call(c.address, ABI, 'feeBps'), call(c.address, ABI, 'paused')]);
    // in the order of choice, a part at a time, until MAX_LISTINGS live ones are found; shown newest first
    const all = Q.open.all({ market: c.address, now });
    const rows = [];
    for (let at = 0; at < all.length && rows.length < MAX_LISTINGS; at += MAX_LISTINGS) {
      const part = all.slice(at, at + MAX_LISTINGS);
      const liveRaw = await many(part.map((r) => [c.address, IS_LIVE + addr32(r.collection) + u256(r.token_id)]));
      part.forEach((r, i) => { if (rows.length < MAX_LISTINGS && liveRaw[i] && /^0x0{63}1$/.test(liveRaw[i])) rows.push(r); });
    }
    rows.sort((x, y) => y.block - x.block || y.log_idx - x.log_idx);
    // the price and the number a purchase must name come from one answer of the contract, so they always belong together
    const onChain = (await many(rows.map((r) => [c.address, LISTINGS + addr32(r.collection) + u256(r.token_id)]))).map(readListing);
    const listings = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const x = onChain[i];
      if (!x || x.seller !== r.seller || !isOpen(x)) continue; // sold or cancelled since, or not read: not offered
      listings.push({ collection: r.collection, tokenId: r.token_id, seller: r.seller, price: formatEther(x.price), priceWei: x.price.toString(), expires: x.expires || null, listedAt: r.ts, tx: r.tx, ...saleKeys(x), ...(await collection(r.collection)), itemName: nameFromTraits(r.collection, r.token_id) });
    }
    const sales = await Promise.all(Q.sales.all(30).map(async (r) => ({
      collection: r.collection, tokenId: r.token_id, seller: r.seller, buyer: r.buyer, price: formatEther(BigInt(r.price)), fee: formatEther(BigInt(r.fee || 0)),
      royalty: formatEther(BigInt(r.royalty || 0)), ts: r.ts, tx: r.tx, ...(await collection(r.collection)),
    })));
    const tot = Q.totals.get();
    const day = Q.day.get(now - 86400);
    const body = {
      enabled: true, address: c.address, version: c.registry.version || null, symbol: network.symbol, feeBps: Number(feeBps), maxRoyaltyBps: 1000, paused,
      listings, sales, totals: { sales: tot.n, volume: tot.v / 1e18, sales24h: day.n, volume24h: day.v / 1e18 }, note: c.registry.note || '', updatedAt: now,
    };
    cache = { at: Date.now(), address: c.address, body };
    return body;
  }

  // the NFTs an address holds (from the explorer's transfer index, confirmed with ownerOf) and their market state
  const received = createCostCache({ ttlMs: 0, max: 500 });
  async function apiHeld(addr) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'Bad address.');
    const a = lc(addr);
    const c = config();
    if (!c) return { enabled: false, nfts: [] };
    const info = await apiInfo();
    const listed = new Map(info.listings.map((l) => [`${l.collection}:${l.tokenId}`, l]));
    const cands = received.keep(a, () => Q.held.all(a).sort((x, y) => y.block - x.block || y.log_idx - x.log_idx));
    const ownersRaw = await many(cands.map((r) => [r.token, OWNER_OF + u256(r.token_id)]));
    const nfts = [];
    for (let i = 0; i < cands.length; i++) {
      const h = ownersRaw[i];
      if (!h || h.length !== 66 || '0x' + h.slice(26) !== a) continue;
      const r = cands[i];
      const l = listed.get(`${r.token}:${r.token_id}`);
      nfts.push({ collection: r.token, tokenId: r.token_id, ...(await collection(r.token)), itemName: nameFromTraits(r.token, r.token_id), listed: l ? { price: l.price, priceWei: l.priceWei, expires: l.expires, listingId: l.listingId, registration: l.registration } : null, waiting: null });
    }
    // a price of mine that is set but cannot be bought yet (the approval of that NFT is missing): the page offers to
    // finish it or to cancel it
    const mine = nfts.filter((n) => !n.listed).slice(0, 60);
    const raw = await many(mine.map((n) => [c.address, LISTINGS + addr32(n.collection) + u256(n.tokenId)]));
    mine.forEach((n, i) => {
      const x = readListing(raw[i]);
      if (!x) return;
      const { seller, price, expires } = x;
      if (seller === a && price > 0n && (!expires || expires > Math.floor(Date.now() / 1000))) n.waiting = { price: formatEther(price), priceWei: price.toString() };
    });
    const credit = await call(c.address, ABI, 'credits', [a]).catch(() => null); // null: could not be read, which is not 0
    // what this address left on an earlier market contract: prices of NFTs not for sale on this one, and payments waiting
    const CREDITS = encodeFunctionData({ abi: ABI, functionName: 'credits', args: [a] });
    const [prices, waitingRaw] = await Promise.all([earlierPrices(c, a, mine), many(c.previous.map((p) => [p.address, CREDITS]))]);
    const credits = c.previous.map((p, i) => ({ market: p.address, version: p.version, wei: /^0x[0-9a-fA-F]{64}$/.test(waitingRaw[i] || '') ? BigInt(waitingRaw[i]) : 0n }))
      .filter((x) => x.wei > 0n).map(({ wei, ...x }) => ({ ...x, credit: formatEther(wei) }));
    return { enabled: true, address: a, nfts, credit: credit == null ? null : formatEther(credit), earlier: { prices, credits } };
  }

  // the NFT market site (nft.oys.bio): collections, items, traits, one item, accounts, activity. Everything here is read from the
  // explorer's own index (ERC-721 transfers, market events) and checked on the chain where it decides what a buyer pays for (an
  // item's owner, its listing, whether the market may move it).
  const ZERO = '0x0000000000000000000000000000000000000000';
  const D = { day: 86400, week: 7 * 86400 };
  const PAGE_ITEMS = 48;
  const MAX_TRAIT_ITEMS = 1000;
  const N = {
    collections: db.prepare(`SELECT t.address, t.name, t.symbol, t.first_block FROM tokens t
                             LEFT JOIN (SELECT collection, SUM(CAST(price AS REAL)) AS v FROM market_events WHERE kind = 'sold' GROUP BY collection) s ON s.collection = t.address
                             WHERE t.kind = 'ERC-721'
                             ORDER BY COALESCE(s.v, 0) DESC, EXISTS (SELECT 1 FROM contracts c WHERE c.address = t.address) DESC, t.first_block DESC LIMIT ${MAX_COLLECTIONS}`),
    isNft: db.prepare("SELECT address, name, symbol, first_block FROM tokens WHERE address = ? AND kind = 'ERC-721'"),
    mints: db.prepare('SELECT token_id, MIN(ts) AS ts FROM transfers WHERE token = ? AND value IS NULL AND sender = ? GROUP BY token_id'),
    salesBy: db.prepare(`SELECT collection, COUNT(*) AS n, COALESCE(SUM(CAST(price AS REAL)), 0) AS v,
                           SUM(CASE WHEN ts >= @d1 THEN 1 ELSE 0 END) AS n1, COALESCE(SUM(CASE WHEN ts >= @d1 THEN CAST(price AS REAL) ELSE 0 END), 0) AS v1,
                           COALESCE(SUM(CASE WHEN ts >= @d2 AND ts < @d1 THEN CAST(price AS REAL) ELSE 0 END), 0) AS v1p,
                           SUM(CASE WHEN ts >= @d7 THEN 1 ELSE 0 END) AS n7, COALESCE(SUM(CASE WHEN ts >= @d7 THEN CAST(price AS REAL) ELSE 0 END), 0) AS v7,
                           MAX(ts) AS last
                         FROM market_events WHERE kind = 'sold' GROUP BY collection`),
    lastSales: db.prepare("SELECT token_id, price, ts FROM market_events WHERE kind = 'sold' AND collection = ? ORDER BY block DESC, log_idx DESC"),
    itemTransfers: db.prepare('SELECT tx, log_idx, block, ts, sender, recipient FROM transfers WHERE token = ? AND token_id = ? AND value IS NULL ORDER BY block DESC, log_idx DESC LIMIT 100'),
    itemEvents: db.prepare('SELECT * FROM market_events WHERE collection = ? AND token_id = ? ORDER BY block DESC, log_idx DESC LIMIT 100'),
    byAccount: db.prepare('SELECT * FROM market_events WHERE seller = ? OR buyer = ? ORDER BY block DESC, log_idx DESC LIMIT 60'),
    created: db.prepare("SELECT t.address FROM tokens t JOIN txs x ON x.contract = t.address WHERE t.kind = 'ERC-721' AND x.sender = ? ORDER BY t.first_block DESC LIMIT 100"),
    creator: db.prepare('SELECT hash, sender, ts FROM txs WHERE contract = ? LIMIT 1'),
    activity: {
      all: db.prepare('SELECT * FROM market_events ORDER BY block DESC, log_idx DESC LIMIT ? OFFSET ?'),
      kind: db.prepare('SELECT * FROM market_events WHERE kind = ? ORDER BY block DESC, log_idx DESC LIMIT ? OFFSET ?'),
      col: db.prepare('SELECT * FROM market_events WHERE collection = ? ORDER BY block DESC, log_idx DESC LIMIT ? OFFSET ?'),
      colKind: db.prepare('SELECT * FROM market_events WHERE collection = ? AND kind = ? ORDER BY block DESC, log_idx DESC LIMIT ? OFFSET ?'),
    },
  };
  const NFT_MORE = parseAbi([
    'function getApproved(uint256) view returns (address)',
    'function isApprovedForAll(address owner, address operator) view returns (bool)',
    'function royaltyInfo(uint256 tokenId, uint256 salePrice) view returns (address receiver, uint256 amount)',
    'function totalSupply() view returns (uint256)',
  ]);
  const cmpId = (a, b) => { const x = BigInt(a); const y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; };
  const eth = (wei) => formatEther(BigInt(wei || 0));
  const needAddr = (a) => {
    if (!RE_ADDR.test(String(a || ''))) throw httpError(400, 'That is not an address (0x followed by 40 hex characters).');
    return lc(a);
  };
  const needId = (id) => {
    if (!/^\d{1,78}$/.test(String(id || '')) || BigInt(id) >= 2n ** 256n) throw httpError(400, 'The token ID must be a whole number.');
    return BigInt(id).toString();
  };
  function eventView(r) {
    return {
      kind: r.kind === 'sold' ? 'sale' : r.kind === 'listed' ? 'list' : 'cancel', collection: r.collection, tokenId: r.token_id,
      from: r.seller, to: r.kind === 'sold' ? r.buyer : null, price: r.price ? eth(r.price) : null, priceWei: r.price || null,
      expires: r.expires || null, ts: r.ts, block: r.block, tx: r.tx,
    };
  }

  // the items of a collection (by number) with their holder, and the counts of it, worked out away from the visitors (lib/heavy.js)
  const itemsOf = (a) => heavy.ask(`owners:${a}`, 'owners', { token: a, limit: MAX_ITEMS }, TTL);
  async function countsOf(a) {
    const v = await itemsOf(a);
    return { items: v.items, owners: v.owners, first: v.rows.length ? v.rows[0].token_id : null };
  }
  function salesMap() {
    const now = Math.floor(Date.now() / 1000);
    return new Map(N.salesBy.all({ d1: now - D.day, d2: now - 2 * D.day, d7: now - D.week }).map((r) => [r.collection, r]));
  }
  function summary(t, meta, sales, listings, counts) {
    const a = t.address;
    const mine = listings.filter((l) => l.collection === a);
    const floor = mine.reduce((m, l) => (m == null || BigInt(l.priceWei) < BigInt(m) ? l.priceWei : m), null);
    const s = sales.get(a) || { n: 0, v: 0, n1: 0, v1: 0, v1p: 0, n7: 0, v7: 0, last: null };
    const cover = mine.length ? [...mine].sort((x, y) => (BigInt(x.priceWei) < BigInt(y.priceWei) ? -1 : 1))[0].tokenId : counts.first;
    return {
      address: a, name: meta.name, symbol: meta.symbol, verified: meta.verified, studio: meta.studio, firstBlock: t.first_block,
      items: counts.items, owners: counts.owners, listed: mine.length, floor: floor == null ? null : eth(floor), floorWei: floor,
      sales: s.n, volume: s.v / 1e18, sales24h: s.n1, volume24h: s.v1 / 1e18, volumePrev24h: s.v1p / 1e18, sales7d: s.n7, volume7d: s.v7 / 1e18, lastSale: s.last,
      cover, logo: hasLogo(a),
    };
  }
  // whether the collection's own picture (contractURI) is known to exist; lists only use what is already read
  function hasLogo(a) {
    const cm = nftMedia && nftMedia.cachedContractMeta ? nftMedia.cachedContractMeta(a) : undefined;
    return Boolean(cm && cm.image);
  }
  // collection pictures read in the background, one at a time while the picture service has room
  let logoWarm = false;
  async function warmLogos(addrs) {
    if (!nftMedia || !nftMedia.cachedContractMeta || logoWarm) return;
    const todo = addrs.filter((a) => nftMedia.cachedContractMeta(a) === undefined);
    if (!todo.length) return;
    logoWarm = true;
    let found = false;
    try {
      for (const a of todo) {
        if (!nftMedia.idle()) break;
        const cm = await nftMedia.contractMeta(a).catch(() => null);
        if (cm && cm.image) found = true;
      }
    } finally {
      logoWarm = false;
      if (found) colCache = null;
    }
  }

  let colCache = null;
  const countsKept = new Map(), countsAt = new Map();
  let countsRound = null; // the answer of the worker that was merged last (the same one is given again while it is fresh)
  async function collectionsList() {
    if (colCache && Date.now() - colCache.at < TTL * 3) return colCache.v;
    const info = await apiInfo();
    const listings = info.enabled ? info.listings : [];
    const sales = salesMap();
    const tokens = N.collections.all();
    const metas = await Promise.all(tokens.map((t) => collection(t.address)));
    // the counts of earlier rounds are kept; a round that ran out of time counts the collections it did not reach first the
    // next time (heavy.js, counts)
    const order = [...tokens].sort((a, b) => (countsAt.get(a.address) || 0) - (countsAt.get(b.address) || 0)).map((t) => t.address);
    const fresh = await heavy.ask('counts', 'counts', { tokens: order }, TTL * 3);
    const now = Date.now();
    if (fresh !== countsRound) { countsRound = fresh; for (const [a, c] of Object.entries(fresh)) { countsKept.set(a, c); countsAt.set(a, now); } }
    const counts = Object.fromEntries(tokens.map((t) => [t.address, countsKept.get(t.address)]).filter(([, c]) => c));
    const v = tokens.map((t, i) => (counts[t.address] ? summary(t, metas[i], sales, listings, counts[t.address]) : null)).filter((c) => c && c.items > 0);
    colCache = { at: Date.now(), v };
    warmLogos(v.map((c) => c.address));
    return v;
  }
  const SORTS = {
    volume: (x, y) => y.volume7d - x.volume7d || y.volume - x.volume || Number(y.verified) - Number(x.verified) || y.items - x.items,
    volume24h: (x, y) => y.volume24h - x.volume24h || y.volume7d - x.volume7d || y.items - x.items,
    total: (x, y) => y.volume - x.volume || y.items - x.items,
    floor: (x, y) => (x.floorWei == null) - (y.floorWei == null) || (x.floorWei != null && y.floorWei != null ? (BigInt(y.floorWei) > BigInt(x.floorWei) ? 1 : BigInt(y.floorWei) < BigInt(x.floorWei) ? -1 : 0) : 0),
    items: (x, y) => y.items - x.items,
    owners: (x, y) => y.owners - x.owners,
    listed: (x, y) => y.listed - x.listed || y.items - x.items,
    new: (x, y) => y.firstBlock - x.firstBlock,
  };
  async function apiCollections(params) {
    const c = config();
    if (!c) return { enabled: false, reason: 'The NFT market is not deployed on this network yet.', collections: [] };
    const sort = Object.hasOwn(SORTS, String(params.get('sort'))) ? params.get('sort') : 'volume';
    const list = [...(await collectionsList())].sort(SORTS[sort]);
    const info = await apiInfo();
    return { enabled: true, market: c.address, coin: network.symbol, feeBps: info.feeBps, paused: info.paused, sort, collections: list, totals: info.totals, updatedAt: Math.floor(Date.now() / 1000) };
  }

  async function nftCollection(addr) {
    const a = needAddr(addr);
    const t = N.isNft.get(a);
    if (!t) throw httpError(404, 'This address is not an NFT collection (ERC-721) seen on this network.');
    return t;
  }
  async function apiCollection(addr) {
    const t = await nftCollection(addr);
    const a = t.address;
    const info = await apiInfo();
    const meta = await collection(a);
    const s = summary(t, meta, salesMap(), info.enabled ? info.listings : [], await countsOf(a));
    const { rows } = await itemsOf(a);
    const sample = s.cover || (rows[0] && rows[0].token_id);
    const [royalty, supply] = await Promise.all([
      sample == null ? null : call(a, NFT_MORE, 'royaltyInfo', [BigInt(sample), 10000n]).catch(() => null),
      call(a, NFT_MORE, 'totalSupply').catch(() => null),
    ]);
    const cm = nftMedia ? await nftMedia.contractMeta(a).catch(() => null) : null;
    const cr = N.creator.get(a);
    const listedIds = info.enabled ? info.listings.filter((l) => l.collection === a).map((l) => l.tokenId) : [];
    const showcase = [...new Set([...listedIds, ...rows.slice(0, 12).map((r) => r.token_id)])].slice(0, 6);
    return {
      ...s, enabled: info.enabled, market: info.enabled ? info.address : null, coin: network.symbol, feeBps: info.feeBps || 0,
      royaltyBps: royalty ? Number(royalty[1]) : null, royaltyTo: royalty && royalty[1] > 0n ? lc(royalty[0]) : null,
      totalSupply: supply == null ? null : supply.toString(), creator: cr ? { address: cr.sender, tx: cr.hash, ts: cr.ts } : null,
      description: cm && cm.description, image: cm && cm.image, showcase,
    };
  }

  // the traits of a collection, read from every item's metadata in the background (a few at a time, while the picture
  // service has room) and kept for a few hours; rarity once all are read
  const traits = new Map();
  // an item's own name when its collection's metadata has been read (the market site lists names where it can)
  function nameFromTraits(a, id) {
    const st = traits.get(a);
    const it = st && st.byId.get(id);
    return it ? it.name : null;
  }
  // OysBio Names: Kind and Expiry change with a registration, renewal or release, so the traits of the names collection are read
  // again after a minute, not six hours; the buy page reads them live before a sale
  function namesCollection(a) {
    const r = systemContracts();
    const n = r && r.contracts && r.contracts.OysBioNames;
    return !!(n && RE_ADDR.test(n.address || '') && lc(n.address) === lc(a));
  }
  function traitState(a, ids) {
    let st = traits.get(a);
    if (!st || Date.now() - st.at > (namesCollection(a) ? 60e3 : 6 * 3600e3)) {
      st = { at: Date.now(), byId: new Map(), failed: new Set(), running: false };
      traits.set(a, st);
      if (traits.size > 200) traits.delete(traits.keys().next().value);
    }
    st.ids = ids;
    if (!st.running && nftMedia && ids.length <= MAX_TRAIT_ITEMS && ids.some((id) => !st.byId.has(id) && !st.failed.has(id))) {
      st.running = true;
      (async () => {
        const todo = ids.filter((id) => !st.byId.has(id) && !st.failed.has(id));
        const retries = new Map();
        let i = 0;
        const worker = async () => {
          while (i < todo.length) {
            const id = todo[i++];
            while (!nftMedia.idle()) await new Promise((r) => setTimeout(r, 500));
            try {
              const m = await nftMedia.metadata(a, id);
              if (m.error && !(m.attributes || []).length && !m.name) st.failed.add(id);
              else st.byId.set(id, { name: m.name || null, attrs: (m.attributes || []).map((x) => [x.type, x.value]) });
            } catch (e) {
              // the picture service was busy: this one again in a moment
              if (e && e.status === 503 && (retries.set(id, (retries.get(id) || 0) + 1).get(id) <= 5)) {
                todo.push(id);
                await new Promise((r) => setTimeout(r, 2000));
              } else st.failed.add(id);
            }
          }
        };
        await Promise.all([worker(), worker()]);
      })().catch((e) => log && log(`market traits ${a}: ${e.message}`)).finally(() => { st.running = false; });
    }
    return st;
  }
  // total: all items of the collection, also when `ids` holds only the first of them
  function traitView(a, ids, total) {
    if (total > MAX_TRAIT_ITEMS) return { ready: false, done: 0, total, tooLarge: true, traits: [], items: {} };
    const st = traitState(a, ids);
    const done = ids.filter((id) => st.byId.has(id) || st.failed.has(id)).length;
    const count = new Map();
    for (const id of ids) {
      const it = st.byId.get(id);
      if (!it) continue;
      for (const [type, value] of it.attrs) {
        const k = type + '\u0000' + value;
        count.set(k, (count.get(k) || 0) + 1);
      }
    }
    const types = new Map();
    for (const [k, n] of count) {
      const [type, value] = k.split('\u0000');
      if (!types.has(type)) types.set(type, []);
      types.get(type).push({ value, count: n });
    }
    const ready = total > 0 && done === total;
    const items = {};
    let ranked = [];
    for (const id of ids) {
      const it = st.byId.get(id);
      if (!it) continue;
      const score = ready ? it.attrs.reduce((s, [type, value]) => s + total / (count.get(type + '\u0000' + value) || 1), 0) : 0;
      items[id] = { name: it.name, attrs: it.attrs };
      ranked.push([id, score]);
    }
    // a rarity rank only means something when the items differ (equal traits everywhere: no rank)
    if (ready && count.size && new Set(ranked.map((r) => r[1])).size > 1) {
      ranked = ranked.sort((x, y) => y[1] - x[1] || cmpId(x[0], y[0]));
      ranked.forEach(([id], i) => { items[id].rank = i + 1; });
    }
    return {
      ready, done, total, tooLarge: total > MAX_TRAIT_ITEMS,
      traits: [...types.entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([type, values]) => ({ type, values: values.sort((x, y) => y.count - x.count || x.value.localeCompare(y.value)) })),
      items,
    };
  }
  async function apiTraits(addr) {
    const t = await nftCollection(addr);
    const v = await itemsOf(t.address);
    return traitView(t.address, v.rows.map((r) => r.token_id), v.items);
  }

  const ITEM_SORTS = new Set(['price_asc', 'price_desc', 'recent', 'id_asc', 'id_desc', 'rarity']);
  async function apiItems(addr, params) {
    const t = await nftCollection(addr);
    const a = t.address;
    const info = await apiInfo();
    const listed = new Map((info.enabled ? info.listings : []).filter((l) => l.collection === a).map((l) => [l.tokenId, l]));
    const last = new Map();
    for (const r of N.lastSales.all(a)) if (!last.has(r.token_id)) last.set(r.token_id, { price: eth(r.price), priceWei: r.price, ts: r.ts });
    const { rows: first, items: itemCount } = await itemsOf(a);
    const rows = [...first];
    const tv = traitView(a, rows.map((r) => r.token_id), itemCount);
    // a collection larger than what is read here: the tokens for sale are in the list whatever their number is
    if (itemCount > rows.length) {
      const read = new Set(rows.map((r) => r.token_id));
      for (const l of listed.values()) if (!read.has(l.tokenId)) rows.push({ token_id: l.tokenId, owner: l.seller });
    }
    const status = params.get('status') === 'listed' ? 'listed' : 'all';
    const sort = ITEM_SORTS.has(params.get('sort')) ? params.get('sort') : status === 'listed' ? 'price_asc' : 'id_asc';
    const q = String(params.get('q') || '').trim().toLowerCase().slice(0, 60);
    const want = params.getAll('t').map((x) => String(x)).filter((x) => x.includes(':')).slice(0, 20).map((x) => [x.slice(0, x.indexOf(':')), x.slice(x.indexOf(':') + 1)]);
    let list = rows.map((r) => ({ tokenId: r.token_id, owner: r.owner, listing: listed.has(r.token_id) ? (({ price, priceWei, seller, expires, listedAt, listingId, registration }) => ({ price, priceWei, seller, expires, listedAt, listingId, registration }))(listed.get(r.token_id)) : null, lastSale: last.get(r.token_id) || null, name: tv.items[r.token_id] ? tv.items[r.token_id].name : null, rank: tv.items[r.token_id] ? tv.items[r.token_id].rank || null : null }));
    if (status === 'listed') list = list.filter((x) => x.listing);
    // a price range in the coin (listed items only)
    const wei = (v) => (/^\d{1,18}(\.\d{1,18})?$/.test(String(v || '').trim()) ? parseEther(String(v).trim()) : null);
    const lo = wei(params.get('min'));
    const hi = wei(params.get('max'));
    if (lo != null || hi != null) list = list.filter((x) => x.listing && (lo == null || BigInt(x.listing.priceWei) >= lo) && (hi == null || BigInt(x.listing.priceWei) <= hi));
    if (q) list = list.filter((x) => x.tokenId === q.replace(/^#/, '') || (x.name && x.name.toLowerCase().includes(q)));
    if (want.length) {
      // within one type any chosen value matches; across types all must
      const byType = new Map();
      for (const [type, value] of want) byType.set(type, [...(byType.get(type) || []), value]);
      list = list.filter((x) => {
        const it = tv.items[x.tokenId];
        if (!it) return false;
        return [...byType].every(([type, values]) => it.attrs.some(([t2, v2]) => t2 === type && values.includes(v2)));
      });
    }
    const price = (x) => (x.listing ? BigInt(x.listing.priceWei) : null);
    const byPrice = (dir) => (x, y) => {
      const p = price(x);
      const r = price(y);
      if (p == null && r == null) return cmpId(x.tokenId, y.tokenId);
      if (p == null) return 1;
      if (r == null) return -1;
      return (p < r ? -1 : p > r ? 1 : cmpId(x.tokenId, y.tokenId)) * dir;
    };
    if (sort === 'price_asc') list.sort(byPrice(1));
    else if (sort === 'price_desc') list.sort((x, y) => (price(x) == null) - (price(y) == null) || byPrice(-1)(x, y));
    else if (sort === 'recent') list.sort((x, y) => ((y.listing && y.listing.listedAt) || 0) - ((x.listing && x.listing.listedAt) || 0) || cmpId(x.tokenId, y.tokenId));
    else if (sort === 'id_desc') list.sort((x, y) => cmpId(y.tokenId, x.tokenId));
    else if (sort === 'rarity') list.sort((x, y) => (x.rank == null) - (y.rank == null) || (x.rank || 0) - (y.rank || 0) || cmpId(x.tokenId, y.tokenId));
    const page = Math.floor(Math.max(1, Math.min(10000, Number(params.get('page')) || 1)));
    const off = (page - 1) * PAGE_ITEMS;
    return { collection: a, status, sort, total: list.length, page, pageSize: PAGE_ITEMS, traitsReady: tv.ready, items: list.slice(off, off + PAGE_ITEMS) };
  }

  async function apiItem(addr, idIn) {
    const t = await nftCollection(addr);
    const a = t.address;
    const id = needId(idIn);
    const c = config();
    const meta = await collection(a);
    const [ownerHex] = await many([[a, OWNER_OF + u256(id)]]);
    if (!ownerHex || ownerHex.length !== 66) throw httpError(404, 'This NFT does not exist (or was burned).');
    const owner = '0x' + ownerHex.slice(26);
    let listing = null;
    if (c) {
      const [lh, live, ap] = await many([
        [c.address, LISTINGS + addr32(a) + u256(id)], [c.address, IS_LIVE + addr32(a) + u256(id)],
        [a, GET_APPROVED + u256(id)],
      ]);
      const x = readListing(lh);
      if (x) {
        const { seller, price, expires } = x;
        const open = seller === owner && price > 0n && (!expires || expires > Math.floor(Date.now() / 1000));
        // the market moves a sold NFT only with the approval of that one NFT (an approval for the whole collection does not count)
        const approved = !!ap && ap.length === 66 && '0x' + ap.slice(26) === c.address;
        if (open) listing = { seller, price: formatEther(price), priceWei: price.toString(), expires: expires || null, live: !!live && /^0x0{63}1$/.test(live), approved, maxFeeBps: x.feeBps, maxRoyaltyBps: x.royaltyBps, ...saleKeys(x) };
      }
    }
    // a price its holder left on an earlier market contract, while it is not for sale on this one
    const earlier = c && !(listing && listing.live) ? await earlierPrices(c, owner, [{ collection: a, tokenId: id, name: meta.name }]) : [];
    const royalty = await call(a, NFT_MORE, 'royaltyInfo', [BigInt(id), listing ? BigInt(listing.priceWei) : 10n ** 18n]).catch(() => null);
    const events = N.itemEvents.all(a, id);
    const sold = new Set(events.filter((r) => r.kind === 'sold').map((r) => r.tx));
    const history = [
      ...events.map(eventView),
      ...N.itemTransfers.all(a, id).filter((r) => !sold.has(r.tx)).map((r) => ({ kind: r.sender === ZERO ? 'mint' : r.recipient === ZERO ? 'burn' : 'transfer', collection: a, tokenId: id, from: r.sender, to: r.recipient, price: null, priceWei: null, ts: r.ts, block: r.block, tx: r.tx, logIdx: r.log_idx })),
    ].sort((x, y) => y.block - x.block || (y.logIdx || 0) - (x.logIdx || 0));
    const salesHist = events.filter((r) => r.kind === 'sold').map((r) => ({ ts: r.ts, price: eth(r.price) })).reverse();
    const { rows, items: itemCount } = await itemsOf(a);
    const info = await apiInfo();
    const listedIds = info.enabled ? info.listings.filter((l) => l.collection === a && l.tokenId !== id).map((l) => l.tokenId) : [];
    const more = [...new Set([...listedIds, ...rows.map((r) => r.token_id).filter((x) => x !== id)])].slice(0, 8);
    const tv = traitView(a, rows.map((r) => r.token_id), itemCount);
    const it = tv.items[id];
    let traitsOut = null;
    if (it) {
      const freq = new Map();
      for (const tr of tv.traits) for (const v of tr.values) freq.set(tr.type + '\u0000' + v.value, v.count);
      traitsOut = it.attrs.map(([type, value]) => ({ type, value, count: freq.get(type + '\u0000' + value) || null, of: tv.total }));
    }
    return {
      collection: { address: a, name: meta.name, symbol: meta.symbol, verified: meta.verified, studio: meta.studio, items: itemCount },
      tokenId: id, owner, market: c ? c.address : null, coin: network.symbol, feeBps: info.feeBps || 0,
      listing, earlier, royaltyBps: royalty && listing ? Number((royalty[1] * 10000n) / BigInt(listing.priceWei || 1)) : royalty ? Number(royalty[1] / 10n ** 14n) : null,
      royaltyTo: royalty && royalty[1] > 0n ? lc(royalty[0]) : null,
      rank: it ? it.rank || null : null, traits: traitsOut, traitsReady: tv.ready,
      lastSale: salesHist.length ? salesHist[salesHist.length - 1] : null, sales: salesHist, history: history.slice(0, 60).map(({ logIdx, ...h }) => h), more,
    };
  }

  async function apiAccount(addr) {
    const a = needAddr(addr);
    const held = await apiHeld(a);
    if (!held.enabled) return { enabled: false, address: a, collected: [], listed: [], activity: [], created: [], credit: '0', earlier: { prices: [], credits: [] } };
    const info = await apiInfo();
    const mineOf = N.created.all(a);
    const counts = mineOf.length ? await heavy.ask(`counts:${a}`, 'counts', { tokens: mineOf.map((r) => r.address) }, TTL) : {};
    const created = await Promise.all(mineOf.map(async (r) => {
      return { address: r.address, ...(await collection(r.address)), cover: (counts[r.address] || {}).first || null, logo: hasLogo(r.address) };
    }));
    warmLogos(created.map((c) => c.address));
    const listed = info.listings.filter((l) => l.seller === a);
    return {
      enabled: true, address: a, coin: network.symbol, market: info.address, feeBps: info.feeBps,
      collected: held.nfts, credit: held.credit, earlier: held.earlier, listed, created,
      activity: await Promise.all(N.byAccount.all(a, a).map(async (r) => ({ ...eventView(r), name: (await collection(r.collection)).name }))),
    };
  }

  async function apiActivity(params) {
    const c = config();
    if (!c) return { enabled: false, events: [] };
    await fresh();
    const kinds = { sale: 'sold', list: 'listed', cancel: 'cancelled' };
    const kind = Object.hasOwn(kinds, String(params.get('kind'))) ? kinds[params.get('kind')] : null;
    const col = params.get('collection') ? needAddr(params.get('collection')) : null;
    // a whole page number: SQLite refuses an OFFSET such as 25.5
    const page = Math.floor(Math.max(1, Math.min(200, Number(params.get('page')) || 1)));
    const size = 50;
    const off = (page - 1) * size;
    const rows = col ? (kind ? N.activity.colKind.all(col, kind, size + 1, off) : N.activity.col.all(col, size + 1, off)) : kind ? N.activity.kind.all(kind, size + 1, off) : N.activity.all.all(size + 1, off);
    const events = await Promise.all(rows.slice(0, size).map(async (r) => { const m = await collection(r.collection); return { ...eventView(r), name: m.name, verified: m.verified }; }));
    return { enabled: true, coin: network.symbol, page, pageSize: size, more: rows.length > size, events };
  }

  return { apiInfo, apiHeld, apiCollections, apiCollection, apiTraits, apiItems, apiItem, apiAccount, apiActivity };
}

module.exports = { createMarket, readListing };
