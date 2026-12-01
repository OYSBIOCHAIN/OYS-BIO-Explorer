// Smart routing of the bridge (web/src/lib/route-core.js): bridge only, bridge then swap, swap then bridge (one
// transaction with the swap bridge contract, two without), every pool path priced and the best first, and what blocks a
// plan or only warns.
//   node --test explorer/test/route-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRoutes, pricedPaths, assess, NATIVE, MAX_IMPACT, ARRIVAL_SWAP_GAS } from '../web/src/lib/route-core.js';
import { amountOut, withSlippage } from '../web/src/lib/swap-core.js';

const E = 10n ** 18n;
const U = 10n ** 6n;
const W = '0x' + 'a'.repeat(40); // WOYS
const USDC = '0x' + 'b'.repeat(40);
const SEP = '0x' + 'c'.repeat(40); // bridged sepETH
const USDT = '0x' + 'd'.repeat(40);
const LONE = '0x' + 'e'.repeat(40);
const SB = '0x' + 'f'.repeat(40);
const pool = (address, t0, t1, r0, r1) => ({ address, token0: t0, token1: t1, reserve0: String(r0), reserve1: String(r1) });
const P_USDC = pool('0x01', W, USDC, 300000n * E, 90000n * U); // 1 OYS = 0.30 USDC
const P_SEP = pool('0x02', W, SEP, 200n * E, E / 50n); // 0.02 sepETH + 200 OYS: 1 sepETH = 10,000 OYS
const P_STABLE = pool('0x03', USDC, USDT, 50000n * U, 50000n * U);
const PAIRS = [P_USDC, P_SEP, P_STABLE];
const ROUTE = { local: SEP, fee: { in: '7', out: '0' }, swapBridge: SB };
const base = { route: ROUTE, pairs: PAIRS, woys: W, slippageBps: 50 };

test('in, to the bridged token: bridge only, the same amount, the fee on top on the sending chain', () => {
  const { plans, error } = planRoutes({ ...base, dir: 'in', from: NATIVE, to: SEP, amount: E / 1000n });
  assert.equal(error, null);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].kind, 'bridge');
  assert.equal(plans[0].amountOut, E / 1000n);
  assert.equal(plans[0].legs[0].fee, 7n);
  assert.equal(plans[0].txs, 1);
});

test('in, to a token: bridge then swap, priced through the pools to the wei, slippage on the estimate, re-quoted later', () => {
  const amount = E / 1000n; // 0.001 sepETH
  const { plans } = planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDC, amount });
  const best = plans[0];
  assert.equal(best.kind, 'bridge-swap');
  assert.deepEqual(best.legs[1].path, [SEP, W, USDC]);
  const oys = amountOut(amount, E / 50n, 200n * E);
  const usdc = amountOut(oys, 300000n * E, 90000n * U);
  assert.equal(best.amountOut, usdc);
  assert.equal(best.minOut, withSlippage(usdc, 50));
  assert.equal(best.requote, true);
  assert.equal(best.atomic, false);
  assert.equal(best.txs, 2);
  // to tUSDT the only path runs on through the stable pool: three pools
  const usdt = planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDT, amount }).plans[0];
  assert.deepEqual(usdt.legs[1].path, [SEP, W, USDC, USDT]);
  assert.equal(usdt.amountOut, amountOut(usdc, 50000n * U, 50000n * U));
});

test('in, to the native coin: through WOYS and unwrapped', () => {
  const { plans } = planRoutes({ ...base, dir: 'in', from: NATIVE, to: NATIVE, amount: E / 1000n });
  assert.deepEqual(plans[0].legs[1].path, [SEP, W]);
  assert.equal(plans[0].legs[1].unwrap, true);
});

test('out, from a token: swap then bridge in one transaction with the swap bridge, two without it', () => {
  const amount = 30n * U; // 30 tUSDC
  const one = planRoutes({ ...base, dir: 'out', from: USDC, to: NATIVE, amount }).plans[0];
  assert.equal(one.kind, 'swap-bridge');
  assert.deepEqual(one.legs[0].path, [USDC, W, SEP]);
  assert.equal(one.legs[1].amountIn, one.amountOut);
  assert.equal(one.atomic, true);
  assert.equal(one.txs, 1);
  const two = planRoutes({ ...base, route: { ...ROUTE, swapBridge: null }, dir: 'out', from: USDC, to: NATIVE, amount }).plans[0];
  assert.equal(two.atomic, false);
  assert.equal(two.txs, 2);
  assert.equal(two.amountOut, one.amountOut);
});

test('out, from the bridged token: bridge only; from the native coin: wrapped into the first pool', () => {
  const b = planRoutes({ ...base, dir: 'out', from: SEP, to: NATIVE, amount: E / 2000n }).plans;
  assert.equal(b.length, 1);
  assert.equal(b[0].kind, 'bridge');
  const n = planRoutes({ ...base, dir: 'out', from: NATIVE, to: NATIVE, amount: 5n * E }).plans[0];
  assert.deepEqual(n.legs[0].path, [W, SEP]);
  assert.equal(n.legs[0].wrapIn, true);
});

test('a direct pool that pays more beats the path through WOYS, and the other path stays as an alternative', () => {
  // a deep direct sepETH/tUSDC pool at a slightly better price than through WOYS
  const direct = pool('0x04', SEP, USDC, 10n * E, 30500n * U);
  const { plans } = planRoutes({ ...base, pairs: [...PAIRS, direct], dir: 'in', from: NATIVE, to: USDC, amount: E / 1000n });
  assert.deepEqual(plans[0].legs[1].path, [SEP, USDC]);
  assert.ok(plans.some((p) => p.legs[1].path.length === 3));
  const priced = pricedPaths([...PAIRS, direct], SEP, USDC, E / 1000n);
  for (let i = 1; i < priced.length; i++) assert.ok(priced[i - 1].amounts.at(-1) >= priced[i].amounts.at(-1), 'best first');
});

test('no pool path, no amount, no route', () => {
  assert.match(planRoutes({ ...base, dir: 'in', from: NATIVE, to: LONE, amount: E }).error, /No OysBio DeFi pool/);
  assert.match(planRoutes({ ...base, dir: 'out', from: LONE, to: NATIVE, amount: E }).error, /No OysBio DeFi pool/);
  assert.deepEqual(planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDC, amount: 0n }), { plans: [], error: null });
  assert.equal(planRoutes({ ...base, route: null, dir: 'in', from: NATIVE, to: USDC, amount: E }).error, 'No bridge route.');
});

test('assess: a paused direction or a pool too small blocks; slow, low and price impact warn; missing gas for the arrival swap warns', () => {
  const small = planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDC, amount: E / 10000n }).plans[0];
  assert.deepEqual(assess(small, { health: { state: 'ok' } }), { block: null, warn: [] });
  assert.match(assess(small, { health: { state: 'down', note: 'Deliveries to Sepolia are paused' } }).block, /paused/);
  const big = planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDC, amount: E / 100n }).plans[0];
  assert.ok(big.impact > MAX_IMPACT);
  assert.match(assess(big, { health: { state: 'ok' } }).block, /Price impact/);
  const mid = planRoutes({ ...base, dir: 'in', from: NATIVE, to: USDC, amount: E / 1000n }).plans[0];
  assert.ok(mid.impact > 0.03 && mid.impact < MAX_IMPACT);
  const a = assess(mid, { health: { state: 'slow', note: '1 transfer waiting longer than usual' } });
  assert.equal(a.block, null);
  assert.equal(a.warn.length, 2);
  const g = assess(small, { health: { state: 'ok' }, gasBalance: 0n, gasPrice: 1_000_000_000n });
  assert.match(g.warn[0], /needs a little of its coin for gas/);
  assert.equal(assess(small, { health: { state: 'ok' }, gasBalance: ARRIVAL_SWAP_GAS * 1_000_000_000n, gasPrice: 1_000_000_000n }).warn.length, 0);
  const bridgeOnly = planRoutes({ ...base, dir: 'in', from: NATIVE, to: SEP, amount: E }).plans[0];
  assert.equal(assess(bridgeOnly, { health: { state: 'ok' }, gasBalance: 0n, gasPrice: 1n }).warn.length, 0, 'bridge only needs no OysBio gas');
});
