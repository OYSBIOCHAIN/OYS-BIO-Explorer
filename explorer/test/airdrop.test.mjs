import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
const { capOf, createAirdrop, readPoints, score, allocate, productsOf, WEEK } = createRequire(import.meta.url)('../lib/airdrop.js');

const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const DEX = A(0xd1), NFT = A(0xd2), FAUCET = A(0xfa);
const FROM = 1_800_000_000 - (1_800_000_000 % 86400);
const products = [[DEX, 'Exchange'], [NFT, 'NFT market']];
function index(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT, status INTEGER)');
  const q = db.prepare('INSERT INTO txs VALUES (?, ?, 0, ?, ?, ?, ?, ?)');
  rows.forEach(([day, sender, recipient, value = '0', status = 1], i) => q.run(String(i), i, FROM + day * 86400 + 60, sender, recipient, value, status));
  return db;
}
const read = (rows, more = {}) => readPoints(index(rows), { from: FROM, to: FROM + 10 * WEEK, products, skip: [FAUCET], ...more });

test('a week needs two days and a product; more transactions give nothing more', () => {
  const rows = [[0, A(1), DEX], [1, A(1), A(9)], ...Array.from({ length: 50 }, () => [1, A(1), DEX]), // two days, one product
    [0, A(2), DEX], [0, A(2), DEX], // one day
    [0, A(3), A(9)], [1, A(3), A(9)], // no product
    [0, A(4), DEX, '0', 0], [1, A(4), DEX, '0', 0], // failed
    [0, A(5), DEX], [2, A(5), NFT]];
  const r = read(rows);
  assert.deepEqual(r.rows.map((x) => [x.address, x.total]), [[A(5), 20], [A(1), 15]]);
  assert.equal(r.points, 35);
  assert.equal(r.people, 2);
});

test('weeks in a row add 10% each up to double, a gap starts again', () => {
  const w = (week, products = ['x']) => ({ week, days: 2, products });
  assert.deepEqual(score([w(0), w(1), w(2)]).weeks.map((x) => x.points), [15, 16.5, 18]);
  assert.deepEqual(score([w(0), w(1), w(3), w(4)]).weeks.map((x) => x.points), [15, 16.5, 15, 16.5]);
  assert.deepEqual(score([w(0), { week: 1, days: 1, products: ['x'] }, w(2)]).weeks.map((x) => x.points), [15, 0, 15]);
  assert.equal(score(Array.from({ length: 13 }, (_, i) => w(i))).weeks.at(-1).points, 30);
  assert.equal(score([w(0, ['a', 'b', 'c', 'd', 'e', 'f'])]).total, 30, 'at most four products');
});

test('addresses with the same first sender count once, also in a chain; the faucet ties nobody together', () => {
  const act = (a, extra = false) => [[1, a, DEX], [2, a, extra ? NFT : DEX]];
  const rows = [[0, A(100), A(1), '5'], [0, A(100), A(2), '5'], [0, A(2), A(3), '5'], [0, FAUCET, A(4), '5'], [0, FAUCET, A(5), '5'], [1, A(1), A(4), '5'],
    ...act(A(1)), ...act(A(2), true), ...act(A(3)), ...act(A(4)), ...act(A(5))];
  const r = read(rows);
  const by = Object.fromEntries(r.rows.map((x) => [x.address, x]));
  assert.equal(by[A(2)].counted, 20);
  assert.equal(by[A(1)].counted, 0);
  assert.equal(by[A(1)].groupedWith, A(2));
  assert.equal(by[A(3)].groupedWith, A(2));
  assert.equal(by[A(4)].counted, 15, 'a later payment from somebody in a group changes nothing');
  assert.equal(by[A(5)].counted, 15);
  assert.equal(r.people, 3);
  assert.equal(r.points, 50);
});

test('products, skipped addresses and what lies outside the season never have points', () => {
  const r = read([[0, FAUCET, DEX], [1, FAUCET, DEX], [0, DEX, NFT], [1, DEX, NFT], [-2, A(1), DEX], [-1, A(1), DEX], [70, A(1), DEX], [71, A(1), DEX]]);
  assert.equal(r.rows.length, 0);
});

test('the pool is shared by points, with a cap and a minimum, and never exceeded', () => {
  const E = 10n ** 18n;
  const p = (address, points) => ({ address, points });
  assert.deepEqual(allocate([p('a', 30), p('b', 10)], 100n * E, { cap: 100n * E }).map((x) => x.amount), [75n * E, 25n * E]);
  assert.deepEqual(allocate([p('a', 80), p('b', 10), p('c', 10)], 100n * E, { cap: 40n * E }).map((x) => x.amount), [40n * E, 30n * E, 30n * E]);
  assert.deepEqual(allocate([p('a', 50), p('b', 49), p('c', 1)], 100n * E, { cap: 100n * E, min: 10n * E }).map((x) => x.address), ['a', 'b']);
  assert.deepEqual(allocate([p('a', 1), p('b', 1)], 100n * E, { cap: 10n * E }).reduce((n, x) => n + x.amount, 0n), 20n * E, 'the cap also holds when coins stay over');
  assert.deepEqual(allocate([], 100n, { cap: 10n }), []);
  // the limit of 0.5%: 1,500 OYS of the first season; with fewer than 200 addresses a part of the season is not shared out
  assert.equal(capOf(300000n * E), 1500n * E);
  const share = (n) => allocate(Array.from({ length: n }, (_, i) => p(String(i).padStart(4, '0'), i ? 10 : 100000)), 300000n * E, { cap: capOf(300000n * E) });
  assert.equal(share(100).reduce((s, x) => s + x.amount, 0n), 150000n * E);
  assert.equal(share(1000)[0].amount, 1500n * E);
  assert.ok(300000n * E - share(1000).reduce((s, x) => s + x.amount, 0n) < 1000n, 'with many addresses the whole season is shared out');
  let seed = 5; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let k = 0; k < 300; k++) {
    const list = Array.from({ length: 1 + Math.floor(rnd() * 60) }, (_, i) => p(String(i).padStart(3, '0'), rnd() ** 4 * 500));
    const pool = BigInt(Math.floor(rnd() * 1e6)) * E + 1n, cap = pool / BigInt(1 + Math.floor(rnd() * 20)) + 1n, min = pool / 500n;
    const got = allocate(list, pool, { cap, min });
    assert.ok(got.reduce((n, x) => n + x.amount, 0n) <= pool);
    assert.ok(got.every((x) => x.amount <= cap && x.amount >= min));
  }
});

test('the API: closed without a season, one address with its share, a wrong address refused', async () => {
  const httpError = (status, m) => Object.assign(new Error(m), { status });
  assert.deepEqual(await createAirdrop({ season: null, httpError }).apiInfo(), { enabled: false });
  const registry = () => ({ contracts: { UniswapV2Router02: { address: DEX }, OysBioNFTMarketV3: { address: NFT } } });
  assert.deepEqual([...productsOf(registry())], [[DEX, 'Exchange'], [NFT, 'NFT market']]);
  const api = createAirdrop({ db: index([[0, A(1), DEX], [1, A(1), DEX], [0, A(2), DEX], [1, A(2), DEX]]), registry, httpError, season: { from: FROM, to: FROM + 4 * WEEK }, now: () => (FROM + 8 * 86400) * 1000 });
  const i = await api.apiInfo();
  assert.deepEqual([i.people, i.points, i.week, i.weeks], [2, 30, 1, 4]);
  assert.equal((await api.apiAccount(A(1))).share, 0.5);
  assert.deepEqual((await api.apiAccount(A(7).toUpperCase().replace('0X', '0x'))).weeks, []);
  await assert.rejects(api.apiAccount('0x12'), /not an address/);
  // before the first day: the rules are shown, nothing is read and nobody has points
  const early = createAirdrop({ db: null, registry, httpError, season: { from: FROM, to: FROM + 120 * 86400 }, now: () => (FROM - 60) * 1000 });
  const e = await early.apiInfo();
  assert.deepEqual([e.enabled, e.started, e.week, e.weeks, e.people, e.products.length], [true, false, null, 17, 0, 2]);
  assert.deepEqual([(await early.apiAccount(A(1))).counted, (await early.apiAccount(A(1))).weeks], [0, []]);
  await assert.rejects(early.apiAccount('0x12'), /not an address/);
  const last = createAirdrop({ db: index([]), registry, httpError, season: { from: FROM, to: FROM + 120 * 86400 }, now: () => (FROM + 119.5 * 86400) * 1000 });
  assert.equal((await last.apiInfo()).week, 16, 'the short end of a season is no week of its own');
});
