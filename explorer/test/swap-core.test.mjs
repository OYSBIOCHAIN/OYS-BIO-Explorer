// The DEX maths shared by the server and the pages (web/src/lib/swap-core.js): the router's own formulas, route search
// over several pools, exact output, price impact, and how a pool and a Swap event read as base/quote and buy/sell.
//   node --test explorer/test/swap-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountOut, amountIn, quote, paths, bestExactIn, bestExactOut, priceImpact, withSlippage, orient, poolPrice, tradeOf } from '../web/src/lib/swap-core.js';

const E = 10n ** 18n;
const U = 10n ** 6n;
const W = '0x' + 'a'.repeat(40); // WOYS
const USDC = '0x' + 'b'.repeat(40);
const ETH = '0x' + 'c'.repeat(40);
const LONE = '0x' + 'd'.repeat(40);
const pool = (address, t0, t1, r0, r1, s0, s1, d0, d1) => ({ address, token0: t0, token1: t1, reserve0: String(r0), reserve1: String(r1), token0Symbol: s0, token1Symbol: s1, token0Decimals: d0, token1Decimals: d1 });
const P1 = pool('0x01', W, USDC, 300000n * E, 90000n * U, 'WOYS', 'tUSDC', 18, 6); // 1 OYS = 0.30
const P2 = pool('0x02', ETH, W, 60n * E, 600000n * E, 'tETH', 'WOYS', 18, 18); // 1 ETH = 10,000 OYS
const PAIRS = [P1, P2];

test('amountOut / amountIn are UniswapV2Library to the wei (0.30% fee, rounding up on input)', () => {
  // values from the deployed router: getAmountsOut(1,000 tOYS, [WOYS, tUSDC]) = 298.109283 tUSDC
  assert.equal(amountOut(1000n * E, 300000n * E, 90000n * U), 298109283n);
  const need = amountIn(298109283n, 300000n * E, 90000n * U);
  assert.ok(amountOut(need, 300000n * E, 90000n * U) >= 298109283n, 'the input found buys at least the output');
  assert.ok(amountOut(need - 10n ** 12n, 300000n * E, 90000n * U) < 298109283n || need < 1000n * E + 1n);
  assert.equal(amountOut(0n, 1n, 1n), 0n);
  assert.equal(amountIn(100n, 10n, 100n), null, 'cannot take the whole reserve');
  assert.equal(quote(10n * E, 300000n * E, 90000n * U), 3n * U);
});

test('routes: direct when a pool exists, through WOYS when not, none for a token without pools', () => {
  assert.deepEqual(paths(PAIRS, W, USDC).map((r) => r.tokens), [[W, USDC]]);
  assert.deepEqual(paths(PAIRS, USDC, ETH).map((r) => r.tokens), [[USDC, W, ETH]]);
  assert.equal(paths(PAIRS, USDC, LONE).length, 0);
  const r = bestExactIn(PAIRS, USDC, ETH, 30n * U);
  assert.deepEqual(r.path, [USDC, W, ETH]);
  assert.equal(r.amounts[1], amountOut(30n * U, 90000n * U, 300000n * E));
  assert.equal(r.amounts[2], amountOut(r.amounts[1], 600000n * E, 60n * E));
  assert.equal(bestExactIn(PAIRS, USDC, LONE, 1n), null);
});

test('the best of two routes wins', () => {
  // a direct tUSDC/tETH pool priced far worse than the route through WOYS
  const bad = pool('0x03', USDC, ETH, 1000n * U, 1n * E / 100n, 'tUSDC', 'tETH', 6, 18);
  const r = bestExactIn([...PAIRS, bad], USDC, ETH, 30n * U);
  assert.deepEqual(r.path, [USDC, W, ETH]);
  const r2 = bestExactOut([...PAIRS, bad], USDC, ETH, E / 1000n);
  assert.deepEqual(r2.path, [USDC, W, ETH]);
  assert.equal(r2.amounts[2], E / 1000n);
});

test('exact output: the input pushed back through the route buys at least the output', () => {
  const r = bestExactOut(PAIRS, W, ETH, E / 100n);
  const back = amountOut(r.amounts[0], 600000n * E, 60n * E);
  assert.ok(back >= E / 100n);
});

test('price impact: tiny for a small order, large for a pool-sized one', () => {
  const small = priceImpact(PAIRS, bestExactIn(PAIRS, W, USDC, 100n * E));
  const big = priceImpact(PAIRS, bestExactIn(PAIRS, W, USDC, 100000n * E));
  assert.ok(small < 0.001, `small ${small}`);
  assert.ok(big > 0.2, `big ${big}`);
});

test('slippage limits', () => {
  assert.equal(withSlippage(10000n, 50), 9950n);
  assert.equal(withSlippage(10000n, 50, true), 10050n);
});

test('a pool reads as base/quote with the stable coin or the native coin as quote', () => {
  assert.equal(orient(P1).baseIs0, true, 'WOYS/tUSDC: WOYS is the base');
  assert.ok(Math.abs(poolPrice(P1) - 0.3) < 1e-12);
  assert.equal(orient(P2).baseIs0, true, 'tETH/WOYS: tETH is the base, priced in OYS');
  assert.ok(Math.abs(poolPrice(P2) - 10000) < 1e-9);
});

test('a Swap event reads as buy or sell of the base, with the price paid', () => {
  // the pool paid out 100 WOYS for 30 tUSDC: someone bought the base
  const buy = tradeOf(P1, { amount0In: 0n, amount1In: 30n * U, amount0Out: 100n * E, amount1Out: 0n });
  assert.equal(buy.side, 'buy');
  assert.equal(buy.base, 100);
  assert.equal(buy.quote, 30);
  assert.ok(Math.abs(buy.price - 0.3) < 1e-12);
  const sell = tradeOf(P1, { amount0In: 100n * E, amount1In: 0n, amount0Out: 0n, amount1Out: 29n * U });
  assert.equal(sell.side, 'sell');
  assert.equal(sell.quote, 29);
});
