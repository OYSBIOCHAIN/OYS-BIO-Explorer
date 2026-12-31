// Pools and deposits: OYSD is a dollar coin by its listed address only, a token that could not be read is not kept, and the
// Liquidity page neither follows the price of an emptied pool nor opens a pool of unlisted tokens by itself.
//   node --test explorer/test/liquidity-pools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as guard from '../web/src/lib/dex-guard.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { createSwap } = require('../lib/swap.js');
const page = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

const W = '0x' + '1d'.repeat(20), D = '0x' + '78'.repeat(20), X = '0x' + 'f1'.repeat(20), F = '0x' + 'fa'.repeat(20);
const E = 10n ** 18n, U = 10n ** 6n;
const w = (v) => BigInt(v).toString(16).padStart(64, '0');
const str = (s) => '0x' + w(32) + w(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const ad = (n) => '0x' + (0xa000000 + n).toString(16).padStart(40, '0');

// pools: [token0, token1, reserve0, reserve1]; symbols by address; miss: how many reads of decimals() fail, per address
function world({ pools, symbols, decimals = {}, miss = {}, listed = [D], testnet = false }) {
  const reads = {};
  const one = (m, p) => {
    if (m === 'eth_blockNumber') return '0x5';
    if (m === 'eth_getLogs') return [];
    const { to, data } = p[0], s = data.slice(0, 10), i = pools.findIndex((_, k) => ad(k) === to);
    if (to === F) return '0x' + (s === '0x574f2ba3' ? w(pools.length) : s === '0x1e3dd18b' ? w(ad(Number(BigInt('0x' + data.slice(10))))) : w(0));
    if (i >= 0) {
      const [t0, t1, r0, r1] = pools[i];
      if (s === '0x0dfe1681') return '0x' + w(t0);
      if (s === '0xd21220a7') return '0x' + w(t1);
      if (s === '0x0902f1ac') return '0x' + w(r0) + w(r1) + w(1);
      if (s === '0x18160ddd') return '0x' + w(E);
      return '0x' + w(0);
    }
    if (s === '0x313ce567') {
      reads[to] = (reads[to] || 0) + 1;
      return reads[to] <= (miss[to] || 0) ? null : '0x' + w(decimals[to] ?? 18);
    }
    return str(symbols[to] || 'NONE');
  };
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT); CREATE TABLE blocks (number INTEGER PRIMARY KEY, ts INTEGER)');
  const swap = createSwap({
    db, rpc: async (m, p) => one(m, p), rpcBatch: async (c) => c.map(([m, p]) => one(m, p)), httpError: (s, m) => new Error(m), log: (m) => assert.fail(m), logos: null,
    systemContracts: () => ({ swap: { router: '0x' + '0b'.repeat(20), factory: F, woys: W, deployBlock: 1, listed } }),
    network: { chainId: testnet ? 69798 : 69797, testnet, symbol: 'OYS', name: 'OysBio Chain' },
  });
  return { swap, reads };
}
// the answer after `ms`, with the clock of the server moved on
async function later(swap, ms) {
  const real = Date.now, at = real();
  Date.now = () => at + ms;
  try { return await swap.apiInfo(); } finally { Date.now = real; }
}

test('an OYS/OYSD pool reads as OYS in dollars and gives the OYS price', async () => {
  const { swap } = world({ pools: [[W, D, 10000n * E, 3000n * U]], symbols: { [W]: 'WOYS', [D]: 'OYSD' }, decimals: { [D]: 6 } });
  await swap.apiInfo();
  const b = await later(swap, 31 * 60000);
  const p = b.pairs[0];
  assert.deepEqual([p.base, p.quote], [W, D]);
  assert.ok(Math.abs(p.price - 0.3) < 1e-12);
  assert.ok(Math.abs(p.liquidityUsd - 6000) < 1e-6);
  assert.ok(Math.abs(b.oysUsd - 0.3) < 1e-6);
  assert.equal(b.oysUsdToken, D);
  assert.equal(p.token1Symbol, 'OYSD', 'the name shown stays');
  assert.equal(b.tokens.find((t) => t.address === D).dollar, true);
});

test('the side of the pool does not matter: OYSD as the first token', async () => {
  const low = '0x' + '01'.repeat(20);
  const { swap } = world({ pools: [[low, W, 3000n * U, 10000n * E]], symbols: { [W]: 'WOYS', [low]: 'OYSD' }, decimals: { [low]: 6 }, listed: [low] });
  const p = (await swap.apiInfo()).pairs[0];
  assert.deepEqual([p.base, p.quote], [W, low]);
  assert.ok(Math.abs(p.price - 0.3) < 1e-12);
});

test('a false coin with the name of a dollar coin is no dollar', async () => {
  for (const name of ['OYSD', 'oysd', 'USDC', 'USDT', 'USD', 'DAI', 'tUSDC']) {
    const { swap } = world({ pools: [[W, X, 100n * E, 900000n * U]], symbols: { [W]: 'WOYS', [D]: 'OYSD', [X]: name }, decimals: { [D]: 6, [X]: 6 } });
    await swap.apiInfo();
    const b = await later(swap, 31 * 60000);
    const p = b.pairs[0];
    assert.deepEqual([p.base, p.quote], [X, W], `${name}: priced in OYS`);
    assert.equal(p.liquidityUsd, null, name);
    assert.equal(b.oysUsd, null, name);
    assert.equal(b.tokens.find((t) => t.address === X).dollar, false, name);
  }
});

test('a coin that calls itself OYS does not take the place of the native coin', async () => {
  const { swap } = world({ pools: [[W, X, 100n * E, 5n * E]], symbols: { [W]: 'WOYS', [D]: 'OYSD', [X]: 'OYS' }, decimals: { [D]: 6 } });
  const p = (await swap.apiInfo()).pairs[0];
  assert.deepEqual([p.base, p.quote], [X, W]);
});

test('the listed test coins of the Testnet stay dollars', async () => {
  const { swap } = world({ pools: [[W, D, 10n * E, 3n * U]], symbols: { [W]: 'WOYS', [D]: 'tUSDC' }, decimals: { [D]: 6 }, testnet: true });
  const b = await swap.apiInfo();
  assert.ok(Math.abs(b.oysUsd - 0.3) < 1e-12);
  assert.equal(b.pairs[0].quote, D);
});

test('a listed token that could not be read gives no answer, and the next one is right', async () => {
  const { swap } = world({ pools: [[W, D, 10000n * E, 3000n * U]], symbols: { [W]: 'WOYS', [D]: 'OYSD' }, decimals: { [D]: 6 }, miss: { [D]: 1 } });
  await assert.rejects(swap.apiInfo(), /could not be read/);
  const b = await swap.apiInfo();
  assert.equal(b.tokens.find((t) => t.address === D).decimals, 6);
  assert.ok(Math.abs(b.pairs[0].price - 0.3) < 1e-12);
});

test('another token that could not be read is asked again after a while, not at every visit', async () => {
  const { swap, reads } = world({ pools: [[W, X, 10n * E, 5n * U]], symbols: { [W]: 'WOYS', [D]: 'OYSD', [X]: 'MEME' }, decimals: { [D]: 6, [X]: 6 }, miss: { [X]: 1 } });
  await swap.apiInfo();
  const soon = await later(swap, 60000);
  assert.equal(reads[X], 1);
  assert.equal(soon.pairs.length, 1);
  const b = await later(swap, 6 * 60000);
  assert.equal(reads[X], 2);
  assert.equal(b.pairs[0].base, X);
  assert.equal(b.tokens.find((t) => t.address === X).decimals, 6);
  await later(swap, 60 * 60000);
  assert.equal(reads[X], 2, 'read completely: kept');
});

test('a deposit does not follow what is left in an emptied pool', () => {
  const { depositCheck } = guard;
  // 10,000 OYS and 3,000 OYSD taken out completely leave this
  const left = { rA: 1825741859n, rB: 1n, empty: true };
  assert.deepEqual(depositCheck({ ...left, price: 547.7, known: 0.3 }), { state: 'blocked', why: 'emptied' });
  assert.equal(depositCheck({ ...left, price: 547.7, known: null }).state, 'blocked', 'one unit holds no price, known or not');
  assert.equal(depositCheck({ rA: 3n * E, rB: 900000n, empty: true, price: 0.3, known: 0.3 }).state, 'ok', 'repaired at the right price');
  assert.equal(depositCheck({ rA: 3n * E, rB: 1800000n, empty: true, price: 0.6, known: 0.3 }).state, 'blocked', 'at another price');
  assert.deepEqual(depositCheck({ rA: 1000n, rB: 2000n, empty: true }), { state: 'ask', why: 'leftover' }, 'no known price: a tick first');
});

test('one side 0 is blocked; both sides 0 is a new pool', () => {
  const { depositCheck } = guard;
  for (const empty of [true, false]) {
    assert.deepEqual(depositCheck({ rA: 1n, rB: 0n, empty }), { state: 'blocked', why: 'one-sided' });
    assert.deepEqual(depositCheck({ rA: 0n, rB: 5n * E, empty }), { state: 'blocked', why: 'one-sided' });
    assert.equal(depositCheck({ rA: 0n, rB: 0n, empty }).state, 'new');
  }
});

test('a price far from the known one, or almost nothing behind it, needs a tick', () => {
  const { depositCheck } = guard;
  const full = { rA: 10000n * E, rB: 3000n * U };
  assert.equal(depositCheck({ ...full, price: 0.3, known: 0.3, share: 0.5 }).state, 'ok');
  assert.equal(depositCheck({ ...full, price: 0.31, known: 0.3 }).state, 'ok');
  for (const price of [0.28, 0.32, 0.003, 30]) assert.deepEqual(depositCheck({ ...full, price, known: 0.3 }), { state: 'ask', why: 'far' }, String(price));
  assert.equal(depositCheck({ ...full, price: null, known: 0.3 }).state, 'ok', 'a pair without a dollar coin');
  assert.deepEqual(depositCheck({ ...full, share: 0.95 }), { state: 'ask', why: 'tiny' });
  assert.deepEqual(depositCheck({ rA: 0n, rB: 0n, price: 0.2, known: 0.3 }), { state: 'ask', why: 'far' }, 'the amounts of a new pool');
});

const TOKENS = [{ address: 'native', symbol: 'OYS', native: true }, { address: W, symbol: 'WOYS' }, { address: D, symbol: 'OYSD', listed: true }, { address: X, symbol: 'OYSD' }];
const tokenOf = (a) => TOKENS.find((t) => t.address === String(a).toLowerCase()) || null;
const REAL = { address: ad(1), token0: W, token1: D, base: W, quote: D }, FAKE = { address: ad(2), token0: W, token1: X, base: W, quote: X };
const label = (p) => `OYS/${tokenOf(p.quote).symbol}`;

test('the Liquidity page opens a trusted pool by itself, another one only by its address', () => {
  const { pickDeposit } = guard;
  assert.equal(pickDeposit([FAKE, REAL], '', tokenOf, W), REAL);
  assert.equal(pickDeposit([FAKE, REAL], 'oys-oysd', tokenOf, W), REAL);
  assert.equal(pickDeposit([FAKE, REAL], FAKE.address.toUpperCase().replace('0X', '0x'), tokenOf, W), FAKE);
  assert.equal(pickDeposit([FAKE], '', tokenOf, W), null);
  assert.equal(pickDeposit([], undefined, tokenOf, W), null);
});

test('the address of a market opens the same market again', () => {
  const o = { label, tokenOf, woys: W, quoteSymbol: (p) => tokenOf(p.quote).symbol };
  assert.equal(guard.marketQuery(REAL, [REAL], o), 'OYS-OYSD');
  assert.equal(guard.marketQuery(FAKE, [FAKE], o), FAKE.address, 'a name never opens an unlisted pool');
  for (const list of [[REAL], [FAKE], [FAKE, REAL]]) for (const p of list) assert.equal(guard.pickPool(list, guard.marketQuery(p, list, o), o), p);
});

test('Trade starts with OYS against OYSD before other listed pairs', () => {
  const other = { address: ad(3), token0: W, token1: D, base: D, quote: W };
  assert.equal(guard.pickPool([other, REAL], '', { label, tokenOf, woys: W, quoteSymbol: (p) => tokenOf(p.quote).symbol }), REAL);
});

test('the pages use the checks and name unlisted coins', () => {
  const lq = page('pages/Liquidity.vue');
  assert.match(lq, /pickDeposit\(pools\.value, String\(route\.query\.pool \|\| ''\), tokenOf, dex\.info\.woys\)/);
  assert.doesNotMatch(lq, /pools\.value\[0\]/);
  assert.match(lq, /if \(!follows\.value\) return;/);
  assert.match(lq, /if \(blocked\.value\) return \{ label: '[^']+', ok: false \};\s*if \(!mayGo\.value\) return \{ label: '[^']+', ok: false \};/);
  for (const t of ['lq-blocked', 'lq-ask', 'lq-tick', 'unlisted', 'pool-unlisted']) assert.ok(lq.includes(`data-test="${t}"`), t);
  assert.ok(page('pages/Swap.vue').includes('data-test="pool-unlisted"'));
  assert.match(page('pages/Trade.vue'), /marketQuery\(p, pools\.value, \{ label: pairLabel, tokenOf, woys: dex\.info\.woys \}\)/);
});
