// The page "Token release" (web/src/pages/Release.vue): its one configuration entry, the sums it shows, what the server reads
// (lib/release.js), and the words. The same page against the real contracts in a browser: release-ui.mjs.
//   node --test explorer/test/release.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi } from 'viem';
import * as C from '../web/src/lib/release-core.js';

const require = createRequire(import.meta.url);
const { createRelease } = require('../lib/release.js');
const src = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const reg = (net) => JSON.parse(fs.readFileSync(new URL(`../../chain/${net}/contracts.json`, import.meta.url), 'utf8'));
const OYS = 10n ** 18n, DAY = 86400, T0 = 1_800_000_000;

test('the one configuration entry names the contracts of the registry, or none where there is none', () => {
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net), c = (r.release || r.releaseTrial || {}).contracts || r.contracts || {}, e = C.RELEASE[Number(r.chainId)];
    assert.notEqual(e, undefined, net);
    if (!c.OysBioRelease) { assert.equal(e, null, `${net} has no release contract, so the page may name none`); continue; }
    assert.equal(e.address, c.OysBioRelease.address.toLowerCase(), net);
    assert.equal(e.reserve, c.OysBioPriceReserve.address.toLowerCase(), net);
    assert.ok(Number.isInteger(e.fromBlock) && e.fromBlock > 0 && e.fromBlock <= (c.OysBioRelease.block ?? e.fromBlock), 'nothing before the first block looked at may be missed');
  }
  assert.match(C.releaseMismatch(69797, { address: '0x' + '11'.repeat(20) }), /no release contract/);
  const t = C.RELEASE[69798];
  assert.equal(C.releaseMismatch(69798, { address: t.address.toUpperCase().replace('0X', '0x'), reserve: t.reserve }), null);
  assert.match(C.releaseMismatch(69798, { address: t.address, reserve: '0x' + '22'.repeat(20) }), /another release contract/);
  assert.match(C.releaseMismatch(69798, null), /another release contract/);
});

test('what is released when: the sum of the contract, to the smallest unit', () => {
  const info = { listingAt: T0, day: DAY };
  const sale = { granted: (30_000n * OYS + 7n).toString(), initialBps: 2000, parts: 533, startDay: 0 };
  const first = ((30_000n * OYS + 7n) * 2000n) / 10000n;
  assert.equal(C.releasedOn(sale, null), 0n);
  assert.equal(C.releasedOn(sale, 0), first);
  assert.equal(C.releasedOn(sale, 100), first + ((30_000n * OYS + 7n - first) * 100n) / 533n);
  assert.equal(C.releasedOn(sale, 533), 30_000n * OYS + 7n);
  const before = C.schedule(sale, info, T0 - 1);
  assert.deepEqual([before.today, before.released, before.next.day, before.next.at, before.next.amount], [null, 0n, 0, T0, first]);
  const mid = C.schedule(sale, info, T0 + 10 * DAY + 5);
  assert.equal(mid.today, 10);
  assert.equal(mid.next.at, T0 + 11 * DAY);
  assert.equal(mid.released + mid.next.amount, C.releasedOn(sale, 11));
  assert.deepEqual([mid.rows[0].day, mid.rows[1].day, mid.rows.at(-1).day, mid.rows.at(-1).released], [0, 30, 533, 30_000n * OYS + 7n]);
  assert.deepEqual(mid.rows.filter((r) => r.done).map((r) => r.day), [0]);
  const end = C.schedule(sale, info, T0 + 533 * DAY);
  assert.deepEqual([end.next, end.done], [null, true]);
  // an allocation without a first part: its first coins come the day after its start day
  const other = { granted: (900n * OYS).toString(), initialBps: 0, parts: 900, startDay: 540 };
  const o = C.schedule(other, info, T0);
  assert.deepEqual([o.next.day, o.next.amount, o.rows[0].day, o.lastDay], [541, OYS, 541, 1440]);
  // everything on the start day, and a position somebody staked himself
  assert.deepEqual(C.schedule({ granted: '5', initialBps: 10000, parts: 0, startDay: 0 }, info, T0).rows.map((r) => r.day), [0]);
  assert.deepEqual(C.schedule({ granted: '0', initialBps: 0, parts: 0, startDay: 0 }, info, T0).rows, []);
  // no listing time yet: days, no dates
  assert.equal(C.schedule(sale, { listingAt: null, day: DAY }, T0).next.at, null);
});

test('amounts are read and written without a float, and never shown larger than they are', () => {
  assert.equal(C.toRaw('1.000000000000000001'), OYS + 1n);
  for (const bad of ['', '1e3', '-1', '1,5', '0x10', '1.0000000000000000001', '1 000', '.5', null, 'NaN']) assert.equal(C.toRaw(bad), null, String(bad));
  assert.equal(C.toRaw('0.61', 6), 610000n);
  assert.equal(C.toText(1_234_567_999n * OYS / 1000n), '1,234,567.99');
  assert.equal(C.toText(1n), 'under 0.01');
  assert.equal(C.toText(0n), '0');
  assert.equal(C.toRaw(C.toInput(123456789012345678901n)), 123456789012345678901n);
  assert.equal(C.returnFor(3n * OYS), 1_500_000n);
  assert.equal(C.returnFor(1n), 0n);
});

test('a request the contract would refuse is refused by the page, with the reason', () => {
  const p = { available: (100n * OYS).toString(), queued: '0' };
  assert.equal(C.requestProblem(p, 100n * OYS), null);
  assert.equal(C.requestProblem(p, 10n * OYS), null);
  assert.match(C.requestProblem(p, 100n * OYS + 1n), /at most 100/);
  assert.match(C.requestProblem(p, 9n * OYS), /at least 10 OYS/);
  assert.match(C.requestProblem(p, null), /Type an amount/);
  assert.equal(C.requestProblem({ available: (4n * OYS).toString(), queued: '0' }, 4n * OYS), null, 'the rest may be small');
  assert.match(C.requestProblem({ available: (4n * OYS).toString(), queued: '1' }, 4n * OYS), /at least 10 OYS/);
  assert.equal(C.askProblem(600000n), null);
  assert.match(C.askProblem(599999n), /\$0\.60/);
  for (const e of C.RELEASE_ABI.filter((x) => x.type === 'error')) assert.doesNotThrow(() => C.errorText(e.name, e.inputs.map((i) => (i.type === 'uint256' ? 5n : ''))));
  assert.match(C.errorText('NotEnoughDollars', [10n, 2_500_000n]), /\$2\.5 now/);
  const s = (o) => C.requestState({ left: '0', paid: '0', sold: '0', cancelled: '0', ...o });
  assert.deepEqual([s({ left: '5' }), s({ left: '5', paid: '1' }), s({ paid: '6' }), s({ cancelled: '6' }), s({ paid: '1', cancelled: '5' }), s({ sold: '6' })], ['waiting', 'partly', 'paid', 'cancelled', 'stopped', 'sold']);
});

// ---- the server's part, on a chain played here: it answers eth_call with the real ABI ----
const A1 = '0x' + 'a1'.repeat(20), R = '0x' + 'c0'.repeat(20), V = '0x' + 'c1'.repeat(20), USD = '0x' + 'c2'.repeat(20);
function chain() {
  const x = { head: 12_000, time: T0 + 10 * DAY, broken: false, down: false, logs: [], calls: [], rangeFrom: [] };
  const pos = { 3: { owner: A1, kind: 0, initialBps: 2000, parts: 533, startDay: 0, balance: 30_000n * OYS, granted: 30_000n * OYS, queued: 70n * OYS, earned: 0n, index: 0n } };
  x.req = [{ position: 9n, amount: 40n * OYS, ask: 0n }, { position: 3n, amount: 70n * OYS, ask: 700000n }, { position: 3n, amount: 0n, ask: 0n }];
  x.view = {
    [R]: { reserve: () => V, usd: () => USD, listingAt: () => BigInt(T0), day: () => BigInt(DAY), today: () => 10n, paused: () => false, brokenSince: () => 0n, room: () => 5n * OYS, outside: () => OYS, waiting: ([q]) => (q ? 0n : 110n * OYS), rewardPool: () => OYS, loaded: () => true,
      positionsOf: ([a]) => (a.toLowerCase() === A1 ? [3n] : []), owed: () => 0n, position: ([i]) => pos[i], releasedOf: () => 6_450n * OYS, pendingRewards: () => 2n * OYS, availableOf: () => 6_382n * OYS,
      head: () => 0n, queueLength: ([q]) => (q ? 0n : 3n), queueSlice: () => [0n, 1n, 2n], requestAt: ([i]) => x.req[Number(i)] },
    [V]: { capacity: () => { if (x.broken) throw new Error('x'); return 9n * OYS; } },
    [USD]: { balanceOf: () => { if (x.broken) throw new Error('x'); return 1_000_000n; }, symbol: () => 'tUSDC' },
  };
  const abi = { [R]: C.RELEASE_ABI, [V]: C.RESERVE_ABI, [USD]: erc20Abi };
  const block = (n) => ({ number: '0x' + Number(n).toString(16), timestamp: '0x' + (T0 + Number(n)).toString(16) });
  x.rpc = async (m, [q, tag] = []) => {
    if (x.down) throw new Error('node down');
    x.calls.push(m);
    if (m === 'eth_blockNumber') return '0x' + x.head.toString(16);
    if (m === 'eth_getBalance') return '0x64';
    if (m === 'eth_getBlockByNumber') return q === 'latest' ? { ...block(x.head), timestamp: '0x' + x.time.toString(16) } : block(q);
    if (m === 'eth_getLogs') { assert.equal(q.address, R); const [a, b] = [Number(q.fromBlock), Number(q.toBlock)]; assert.ok(b - a < 5000, 'a node answers at most 5000 blocks'); x.rangeFrom.push(a); return x.logs.filter((l) => Number(l.blockNumber) >= a && Number(l.blockNumber) <= b); }
    assert.equal(m, 'eth_call');
    assert.match(tag, /^0x/, 'one block for the whole answer');
    let call; // a function the contract does not have reverts, as on a node (ghaiPool of a contract before version 1.4.0)
    try { call = decodeFunctionData({ abi: abi[q.to.toLowerCase()], data: q.data }); } catch { throw new Error('execution reverted'); }
    const { functionName, args } = call;
    return encodeFunctionResult({ abi: abi[q.to.toLowerCase()], functionName, result: x.view[q.to.toLowerCase()][functionName](args || []) });
  };
  x.batch = async (calls, tolerant) => Promise.all(calls.map(([m, p]) => x.rpc(m, p).catch((e) => { if (tolerant && !x.down) return null; throw e; })));
  let i = 0;
  x.log = (blockNumber, eventName, args) => {
    const e = C.RELEASE_ABI.find((y) => y.type === 'event' && y.name === eventName), rest = e.inputs.filter((y) => !y.indexed);
    x.logs.push({ address: R, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x' + (i++).toString(16), transactionHash: '0x' + String(i).padStart(64, '0'), topics: encodeEventTopics({ abi: [e], eventName, args }), data: encodeAbiParameters(rest, rest.map((y) => args[y.name])) });
  };
  return x;
}
const server = (x, over = {}) => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
  return Object.assign(createRelease({ db, rpc: x.rpc, rpcBatch: x.batch, network: { chainId: 1, symbol: 'OYS' }, httpError: (code, m) => Object.assign(new Error(m), { code }), log: (m) => { if (!/no logs/.test(m)) throw new Error(m); }, pins: { 1: { address: R, reserve: V, fromBlock: 100 } }, ...over }), { db });
};

test('server: a network without the contract says so and asks the node nothing', async () => {
  const x = chain(), s = server(x, { pins: { 1: null } });
  assert.deepEqual(await s.apiInfo(), { enabled: false });
  assert.deepEqual((await s.apiAccount(A1)).positions, []);
  assert.equal(x.calls.length, 0);
});

test('server: the state, and a dollar that cannot be read is told apart from a node that is down', async () => {
  const x = chain();
  const i = await server(x).apiInfo();
  assert.deepEqual([i.enabled, i.reserve, i.usdSymbol, i.room, i.reserveDollars, i.dollar.readable, i.waiting.sale], [true, V, 'tUSDC', (5n * OYS).toString(), '1000000', true, (110n * OYS).toString()]);
  const s = server(x);
  x.broken = true;
  const b = await s.apiInfo();
  assert.deepEqual([b.dollar.readable, b.capacity, b.reserveDollars], [false, null, null]);
  x.down = true;
  await assert.rejects(server(x).apiInfo());
  const y = chain();
  y.view[R].reserve = () => USD;
  await assert.rejects(server(y).apiInfo(), /another reserve/);
});

test('server: a wallet sees its position, its place in the queue and what became of every request', async () => {
  const x = chain(), s = server(x);
  x.log(150, 'ExitRequested', { request: 0n, position: 9n, amount: 40n * OYS, ask: 0n });
  x.log(7000, 'ExitRequested', { request: 1n, position: 3n, amount: 80n * OYS, ask: 700000n });
  x.log(7001, 'ExitRequested', { request: 2n, position: 3n, amount: 50n * OYS, ask: 0n });
  x.log(7002, 'Exited', { request: 1n, position: 3n, owner: A1, amount: 10n * OYS, delivered: true });
  x.log(7003, 'Exited', { request: 2n, position: 3n, owner: A1, amount: 50n * OYS, delivered: false });
  const a = await s.apiAccount('0x' + 'A1'.repeat(20));
  assert.equal(a.positions.length, 1);
  assert.deepEqual([a.positions[0].id, a.positions[0].kind, a.positions[0].balance, a.positions[0].rewards], [3, 'sale', (30_002n * OYS).toString(), (2n * OYS).toString()]);
  assert.deepEqual(a.requests.map((r) => [r.id, r.state, r.ahead, r.left, r.kept]), [[1, 'partly', (40n * OYS).toString(), (70n * OYS).toString(), '0'], [2, 'paid', null, '0', (50n * OYS).toString()]]);
  assert.equal(a.requests[1].last.at, T0 + 7003);
  assert.deepEqual(x.rangeFrom, [100, 5100, 10100], 'from the block of the contract, in pieces a node answers');
  assert.deepEqual((await s.apiAccount('0x' + 'b2'.repeat(20))).positions, []);
  await assert.rejects(s.apiAccount('0x12'), /Bad address/);
});

test('server: the history goes on where it was, and forgets what the chain took back', async () => {
  const x = chain(), a = server(x);
  x.log(11_990, 'ExitRequested', { request: 1n, position: 3n, amount: 80n * OYS, ask: 0n });
  x.log(11_995, 'ExitRequested', { request: 2n, position: 3n, amount: 50n * OYS, ask: 0n });
  assert.equal((await a.apiAccount(A1)).requests.length, 2);
  x.logs.pop();
  x.head += 5;
  x.rangeFrom.length = 0;
  const again = createRelease({ db: a.db, rpc: x.rpc, rpcBatch: x.batch, network: { chainId: 1, symbol: 'OYS' }, httpError: Error, pins: { 1: { address: R, reserve: V, fromBlock: 100 } } });
  assert.deepEqual((await again.apiAccount(A1)).requests.map((r) => r.id), [1]);
  assert.deepEqual(x.rangeFrom, [12_000 - 63]);
});

test('server: without the history the position still shows, and the page is told', async () => {
  const x = chain(), rpc = x.rpc, s = server(x, { rpc: (m, p) => (m === 'eth_getLogs' ? Promise.reject(new Error('no logs')) : rpc(m, p)) });
  const a = await s.apiAccount(A1);
  assert.equal(a.requests, null);
  assert.equal(a.positions.length, 1);
});

test('the page is known where a page of the app must be known, and is read before a wallet connects', () => {
  assert.match(src('server.js'), /const APP_PAGE = .*\|release\|/);
  assert.match(src('server.js'), /rateLimit\(req, 'release-account'/);
  const net = src('web/src/lib/net.js');
  for (const s of ['APP_PAGES', 'OPEN_PAGES']) assert.match(net, new RegExp(`export const ${s} = new Set\\(\\[[^\\]]*'release'`));
  assert.match(src('web/src/router.js'), /path: '\/release', name: 'release'/);
  assert.match(src('web/src/App.vue'), /RELEASE\[current\.value && current\.value\.chainId\] \?/, 'in the menu only where the contract is');
  assert.match(src('web/src/pages/Earn.vue'), /to="\/release"/);
});

test('the words of the page promise nothing', () => {
  const v = src('web/src/pages/Release.vue'), words = v.slice(v.indexOf('<template>'), v.indexOf('<style')) + src('web/src/lib/release-core.js');
  assert.doesNotMatch(words, /presale|guaranteed price|profit|guaranteed return|will rise|independent audit|supervalidator|risk-free/i);
  assert.match(words, /target 7% a year from the reward pool, not guaranteed/);
  assert.match(words, /not a market price, and the reserve can be empty/);
});
