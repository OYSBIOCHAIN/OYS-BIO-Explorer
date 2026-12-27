// The NFT market API (lib/market.js) against a small fake node: the listing layouts (OysBioNFTMarketV3, version 2 of 12 December
// 2026 and version 1), a listing waiting for its approval, and the change from one market contract to another (its sales stay) and back.
//   node --test explorer/test/market.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, parseEther } from 'viem';

const require = createRequire(import.meta.url);
const { createMarket, readListing } = require('../lib/market.js');

const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const V1 = A(0xa1);
const V2 = A(0xa2);
const COL = A(0xc0);
const ALICE = A(0x11);
const BOB = A(0x22);
const EVENTS = parseAbi([
  'event Listed(address indexed collection, uint256 indexed tokenId, address indexed seller, uint256 price, uint64 expires)',
  'event Sold(address indexed collection, uint256 indexed tokenId, address indexed seller, address buyer, uint256 price, uint256 fee, address royaltyReceiver, uint256 royalty)',
]);
const FN = parseAbi(['function isLive(address, uint256) view returns (bool)', 'function listings(address, uint256) view returns (address)', 'function feeBps() view returns (uint16)', 'function paused() view returns (bool)', 'function credits(address) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)', 'function getApproved(uint256) view returns (address)', 'function royaltyInfo(uint256, uint256) view returns (address, uint256)']);
const sel = (n, args) => encodeFunctionData({ abi: FN, functionName: n, args }).slice(0, 10);
const S = {
  isLive: sel('isLive', [A(0), 0n]), listings: sel('listings', [A(0), 0n]), feeBps: sel('feeBps'), paused: sel('paused'), credits: sel('credits', [A(0)]),
  ownerOf: sel('ownerOf', [0n]), getApproved: sel('getApproved', [0n]), royaltyInfo: sel('royaltyInfo', [0n, 0n]),
};
const enc = (types, vals) => encodeAbiParameters(types.map((type) => ({ type })), vals);
const listingV2 = (l) => enc(['address', 'uint64', 'uint16', 'uint16', 'uint128'], [l.seller, BigInt(l.expires), l.feeBps, l.royaltyBps, l.price]);
const listingV1 = (l) => enc(['address', 'uint128', 'uint64'], [l.seller, l.price, BigInt(l.expires)]);

test('readListing: version 2 (five words), version 1 (three words), and nothing else', () => {
  const l = { seller: ALICE, expires: 1_900_000_000, feeBps: 200, royaltyBps: 500, price: parseEther('12.5') };
  assert.deepEqual(readListing(listingV2(l)), l);
  assert.deepEqual(readListing(listingV1(l)), { seller: ALICE, price: l.price, expires: l.expires, feeBps: null, royaltyBps: null });
  assert.equal(readListing(listingV2({ ...l, seller: A(0), price: 0n, expires: 0 })).price, 0n, 'an empty slot reads as no price');
  for (const bad of [null, undefined, '0x', '0x1234', enc(['uint256'], [1n]), enc(['uint256', 'uint256', 'uint256', 'uint256'], [1n, 2n, 3n, 4n]), '0x' + 'zz'.repeat(160)]) assert.equal(readListing(bad), null);
});

const V3 = A(0xa3);
const listingV3 = (l) => enc(['address', 'uint64', 'uint16', 'uint16', 'uint128', 'uint64', 'uint64'], [l.seller, BigInt(l.expires), l.feeBps, l.royaltyBps, l.price, BigInt(l.id), BigInt(l.registration || 0)]);
const LISTED3 = parseAbi(['event Listed(address indexed collection, uint256 indexed tokenId, address indexed seller, uint256 price, uint64 expires, uint64 id)']);

test('readListing: version 3 (seven words) carries the number and the registration', () => {
  const l = { seller: ALICE, expires: 0, feeBps: 200, royaltyBps: 500, price: parseEther('2'), id: 9, registration: 777 };
  assert.deepEqual(readListing(listingV3(l)), { ...l, id: '9' });
  assert.equal(readListing(enc(Array(6).fill('uint256'), Array(6).fill(1n))), null);
});

test('version 3: listings carry their number, and what was left on version 2 stays reachable for its seller (OYS-1172)', async () => {
  const { chain, make } = setup();
  chain.market = { address: V3, deployBlock: 80, version: '3.0.0' };
  chain.previous = [{ address: A(0xa0), replacedAt: 'earlier, no block recorded' }, { address: V1, deployBlock: 10, version: '1.2.0' }, { address: V2, deployBlock: 45, version: '2.0.0' }];
  chain.head = 100;
  const listed = (id, price, block, n) => ({ address: V3, blockNumber: '0x' + block.toString(16), transactionHash: '0xv3' + block, logIndex: '0x0', topics: encodeEventTopics({ abi: LISTED3, eventName: 'Listed', args: { collection: COL, tokenId: BigInt(id), seller: ALICE } }), data: enc(['uint256', 'uint64', 'uint64'], [parseEther(price), 0n, BigInt(n)]) });
  chain.logs[V3] = [listed(1, '20', 90, 4)];
  chain.listings[V3] = { 1: listingV3({ seller: ALICE, price: parseEther('20'), expires: 0, feeBps: 200, royaltyBps: 300, id: 4, registration: 777 }) };
  chain.approved = { 1: () => V3, 2: () => V2, 3: () => A(0) }; // NFT 2 can still be bought on version 2
  chain.credits = { [V2]: parseEther('1.5') };
  let m = make();
  const info = await m.apiInfo();
  assert.deepEqual([info.version, info.listings.map((l) => [l.tokenId, l.price, l.listingId, l.registration])], ['3.0.0', [['1', '20', '4', 777]]], 'only what version 3 sells');
  const one = await m.apiItem(COL, '1');
  assert.deepEqual([one.listing.live, one.listing.listingId, one.listing.registration, one.earlier], [true, '4', 777, []], 'for sale here: its old price on version 1 and 2 is dead');
  const two = await m.apiItem(COL, '2');
  assert.deepEqual([two.listing, two.earlier.map((e) => [e.market, e.version, e.price, e.active])], [null, [[V2, '2.0.0', '3', true]]]);
  const items = await m.apiItems(COL, new URLSearchParams('status=listed'));
  assert.deepEqual(items.items.map((x) => [x.tokenId, x.listing.listingId, x.listing.registration]), [['1', '4', 777]]);
  const acc = await m.apiAccount(ALICE);
  assert.deepEqual(acc.earlier.prices.map((e) => [e.market, e.tokenId, e.price, e.active]), [[V2, '2', '3', true]], 'NFT 1 is for sale on version 3, so its old prices are not shown');
  assert.deepEqual([acc.credit, acc.earlier.credits], ['0', [{ market: V2, version: '2.0.0', credit: '1.5' }]]);
  // the price and the number come from one answer: re-priced a moment ago, the pair is still right
  chain.listings[V3][1] = listingV3({ seller: ALICE, price: parseEther('21'), expires: 0, feeBps: 200, royaltyBps: 300, id: 5, registration: 777 });
  m = make();
  assert.deepEqual((await m.apiInfo()).listings.map((l) => [l.price, l.listingId]), [['21', '5']]);
  // the old price has expired, or another wallet set it: nothing left to do
  chain.listings[V2][2] = listingV2({ seller: ALICE, price: parseEther('3'), expires: 1_000_000, feeBps: 200, royaltyBps: 300 });
  assert.deepEqual((await m.apiItem(COL, '2')).earlier, []);
  chain.listings[V2][2] = listingV2({ seller: BOB, price: parseEther('3'), expires: 0, feeBps: 200, royaltyBps: 300 });
  assert.deepEqual((await m.apiHeld(ALICE)).earlier.prices, []);
});

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE blocks (number INTEGER, ts INTEGER); CREATE TABLE contracts (address TEXT, verified_by TEXT); CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
           CREATE TABLE transfers (tx TEXT, log_idx INTEGER, block INTEGER, ts INTEGER, token TEXT, token_id TEXT, sender TEXT, recipient TEXT, value TEXT);
           CREATE TABLE tokens (address TEXT, kind TEXT, name TEXT, symbol TEXT, first_block INTEGER); CREATE TABLE txs (hash TEXT, sender TEXT, ts INTEGER, contract TEXT);`);
  db.prepare("INSERT INTO tokens VALUES (?, 'ERC-721', 'Reef', 'REEF', 1)").run(COL);
  for (const id of ['1', '2', '3']) db.prepare("INSERT INTO transfers VALUES (?, 0, 1, 100, ?, ?, ?, ?, NULL)").run('0xmint' + id, COL, id, A(0), ALICE);
  const log = (market, name, args, data, block, i) => ({ address: market, blockNumber: '0x' + block.toString(16), transactionHash: `0x${market.slice(-2)}${block}${i}`, logIndex: '0x' + i.toString(16), topics: encodeEventTopics({ abi: EVENTS, eventName: name, args }), data });
  const chain = {
    market: { address: V1, deployBlock: 10, version: undefined },
    head: 60,
    logs: {
      [V1]: [
        log(V1, 'Listed', { collection: COL, tokenId: 1n, seller: ALICE }, enc(['uint256', 'uint64'], [parseEther('5'), 0n]), 20, 0),
        log(V1, 'Sold', { collection: COL, tokenId: 3n, seller: BOB }, enc(['address', 'uint256', 'uint256', 'address', 'uint256'], [ALICE, parseEther('7'), parseEther('0.14'), BOB, 0n]), 21, 0),
      ],
      [V2]: [
        log(V2, 'Listed', { collection: COL, tokenId: 1n, seller: ALICE }, enc(['uint256', 'uint64'], [parseEther('9'), 0n]), 50, 0),
        log(V2, 'Listed', { collection: COL, tokenId: 2n, seller: ALICE }, enc(['uint256', 'uint64'], [parseEther('3'), 0n]), 51, 0),
      ],
    },
    listings: {
      [V1]: { 1: listingV1({ seller: ALICE, price: parseEther('5'), expires: 0 }) },
      [V2]: { 1: listingV2({ seller: ALICE, price: parseEther('9'), expires: 0, feeBps: 200, royaltyBps: 300 }), 2: listingV2({ seller: ALICE, price: parseEther('3'), expires: 0, feeBps: 200, royaltyBps: 300 }) },
    },
    approved: { 1: () => chain.market.address, 2: () => A(0), 3: () => A(0) }, // NFT 2: priced, not approved yet
  };
  const call = ({ to, data }) => {
    const s = data.slice(0, 10);
    const word = (i) => BigInt('0x' + data.slice(10 + 64 * i, 74 + 64 * i));
    if (to === COL) {
      if (s === S.ownerOf) return enc(['address'], [ALICE]);
      if (s === S.getApproved) return enc(['address'], [chain.approved[word(0)]()]);
      if (s === S.royaltyInfo) return enc(['address', 'uint256'], [BOB, (word(1) * 600n) / 10000n]); // raised to 6% since
      return '0x';
    }
    const l = chain.listings[to];
    if (s === S.feeBps) return enc(['uint16'], [500]); // raised to 5% since
    if (s === S.paused) return enc(['bool'], [false]);
    if (s === S.credits) return enc(['uint256'], [(chain.credits && chain.credits[to]) || 0n]);
    if (s === S.isLive) return enc(['bool'], [!!l[word(1)] && chain.approved[word(1)]() === to]);
    if (s === S.listings) return l[word(1)] || (to === V3 ? listingV3({ seller: A(0), price: 0n, expires: 0, feeBps: 0, royaltyBps: 0, id: 0 }) : to === V2 ? listingV2({ seller: A(0), price: 0n, expires: 0, feeBps: 0, royaltyBps: 0 }) : listingV1({ seller: A(0), price: 0n, expires: 0 }));
    throw new Error('unknown call ' + s);
  };
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + chain.head.toString(16);
    if (m === 'eth_getLogs') return chain.logs[p[0].address].filter((l) => Number(l.blockNumber) >= Number(p[0].fromBlock) && Number(l.blockNumber) <= Number(p[0].toBlock));
    if (m === 'eth_getBlockByNumber') return { timestamp: '0x64' };
    if (m === 'eth_call') return call(p[0]);
    throw new Error(m);
  };
  const make = () => createMarket({ db, rpc, rpcBatch: null, systemContracts: () => ({ market: chain.market, marketPrevious: chain.previous }), network: { symbol: 'OYS' }, httpError: (status, message) => Object.assign(new Error(message), { status }) });
  return { db, chain, make, log };
}

test('listings that ended elsewhere cannot empty the list (internal review 21 December 2026, L12)', async () => {
  const { chain, make, log } = setup();
  chain.market = { address: V2, deployBlock: 45, version: '2.0.0' };
  chain.head = 400;
  // 250 newer listings whose NFTs moved on (not live), above the one that is still for sale
  for (let i = 0; i < 250; i++) chain.logs[V2].push(log(V2, 'Listed', { collection: COL, tokenId: BigInt(100 + i), seller: BOB }, enc(['uint256', 'uint64'], [parseEther('1'), 0n]), 60 + i, 0));
  const info = await make().apiInfo();
  assert.deepEqual(info.listings.map((l) => [l.tokenId, l.price]), [['1', '9']], 'the live listing is found behind the dead ones');
});

test('an NFT with version 2: price, end, and the fee and royalty of the moment of listing', async () => {
  const { chain, make } = setup();
  chain.market = { address: V2, deployBlock: 45, version: '2.0.0' };
  const m = make();
  const info = await m.apiInfo();
  assert.equal(info.version, '2.0.0');
  assert.deepEqual(info.listings.map((l) => [l.tokenId, l.price]), [['1', '9']], 'NFT 2 has a price but no approval: not for sale yet');
  const one = await m.apiItem(COL, '1');
  assert.deepEqual([one.listing.price, one.listing.live, one.listing.approved, one.listing.maxFeeBps, one.listing.maxRoyaltyBps], ['9', true, true, 200, 300]);
  const two = await m.apiItem(COL, '2');
  assert.deepEqual([two.listing.price, two.listing.live, two.listing.approved], ['3', false, false]);
  assert.equal((await m.apiItem(COL, '3')).listing, null, 'an empty slot is no listing');
  const held = await m.apiHeld(ALICE);
  assert.deepEqual(held.nfts.map((n) => [n.tokenId, n.listed && n.listed.price, n.waiting && n.waiting.price]).sort(), [['1', '9', null], ['2', null, '3'], ['3', null, null]]);
});

test('from version 1 to version 2 and back: the listings of the market in the registry, the sales of both', async () => {
  const { db, chain, make } = setup();
  let m = make();
  let info = await m.apiInfo();
  assert.deepEqual([info.address, info.listings.map((l) => l.price), info.totals.sales, info.version], [V1, ['5'], 1, null]);
  assert.equal((await m.apiItem(COL, '1')).listing.maxFeeBps, null, 'version 1 keeps no ceilings');
  chain.market = { address: V2, deployBlock: 45, version: '2.0.0' };
  chain.previous = [{ address: A(0xa0), replacedAt: 'earlier, no block recorded' }, { address: V1, deployBlock: 10 }];
  m = make(); // the explorer restarts with the new registry
  info = await m.apiInfo();
  assert.deepEqual([info.address, info.listings.map((l) => l.price), info.totals.sales, info.totals.volume], [V2, ['9'], 1, 7], 'the old listing is gone, the old sale stays');
  assert.deepEqual(db.prepare('SELECT market, kind FROM market_events ORDER BY block').all().map((r) => [r.market, r.kind]), [[V1, 'sold'], [V2, 'listed'], [V2, 'listed']]);
  assert.deepEqual((await m.apiItem(COL, '3')).sales.map((s) => s.price), ['7'], 'the price history of an NFT goes on');
  // new events in both: a sale through version 2, and one through version 1, which still works on the chain
  const sale = (market, id, price, block) => chain.logs[market].push({ ...chain.logs[V1][1], address: market, blockNumber: '0x' + block.toString(16), transactionHash: '0xnew' + id, topics: encodeEventTopics({ abi: EVENTS, eventName: 'Sold', args: { collection: COL, tokenId: BigInt(id), seller: ALICE } }), data: enc(['address', 'uint256', 'uint256', 'address', 'uint256'], [BOB, parseEther(price), 0n, BOB, 0n]) });
  sale(V2, 1, '9', 70);
  sale(V1, 2, '4', 71);
  chain.head = 80;
  m = make();
  info = await m.apiInfo();
  assert.deepEqual([info.listings.length, info.totals.sales, info.totals.volume], [0, 3, 20]);
  chain.market = { address: V1, deployBlock: 10 };
  chain.previous = [];
  m = make();
  info = await m.apiInfo();
  assert.deepEqual([info.address, info.listings.map((l) => l.price), info.totals.sales], [V1, ['5'], 2], 'going back shows version 1 whole, and only version 1');
});

test('rows of an earlier explorer (no market column, or written after a step back) are read again', async () => {
  const { db, chain, make } = setup();
  db.exec(`CREATE TABLE market_events (block INTEGER NOT NULL, tx TEXT NOT NULL, log_idx INTEGER NOT NULL, ts INTEGER, kind TEXT NOT NULL, collection TEXT NOT NULL, token_id TEXT NOT NULL, seller TEXT, buyer TEXT,
             price TEXT, expires INTEGER, fee TEXT, royalty TEXT, royalty_to TEXT, PRIMARY KEY (tx, log_idx));
           INSERT INTO market_events (block, tx, log_idx, kind, collection, token_id, seller, price) VALUES (20, '0xold', 0, 'listed', '${COL}', '9', '${ALICE}', '1');`);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run(`market_scanned:${V1}`, '60');
  chain.market = { address: V2, deployBlock: 45, version: '2.0.0' };
  chain.previous = [{ address: V1, deployBlock: 10 }];
  const rows = () => db.prepare('SELECT COUNT(*) AS n, COUNT(market) AS m FROM market_events').get();
  let info = await make().apiInfo();
  assert.deepEqual([info.listings.map((l) => l.price), info.totals.sales, { ...rows() }], [['9'], 1, { n: 3, m: 3 }]);
  // an earlier explorer cleared the table and wrote its own note; then this one runs again
  db.exec('DELETE FROM market_events');
  db.prepare('INSERT INTO meta VALUES (?, ?)').run(`market_scanned:${V1}`, '60');
  info = await make().apiInfo();
  assert.deepEqual([info.listings.map((l) => l.price), info.totals.sales, { ...rows() }], [['9'], 1, { n: 3, m: 3 }]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meta WHERE k LIKE 'market_scanned:%'").get().n, 0);
});

test('a page number that is not whole (?page=1.5) reads page 1, not a database error (continuous audit 25 Dec 2026, F1)', async () => {
  const { make } = setup();
  const m = make();
  // SQLite refuses an OFFSET of 25 for page 1.5 ("datatype mismatch"), which the server answered with 502
  const a = await m.apiActivity(new URLSearchParams('page=1.5'));
  assert.equal(a.page, 1);
  assert.ok(a.events.length >= 1, 'the sale and listings are listed');
  assert.deepEqual((await m.apiActivity(new URLSearchParams('page=1'))).events, a.events);
  for (const p of ['2.9', '1e300', '-4.5', 'x']) {
    const r = await m.apiActivity(new URLSearchParams({ page: p }));
    assert.ok(Number.isSafeInteger(r.page) && r.page >= 1 && r.page <= 200, `page=${p} -> ${r.page}`);
  }
});
