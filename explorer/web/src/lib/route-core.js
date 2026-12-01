// Smart routing for the bridge: how to get from what the visitor holds on one chain to what they want on the other,
// through the bridge route and the OysBio DeFi pools. Every pool path (up to three pools) is priced with the router's own
// maths (swap-core.js) and the plans come back best first, with what each one costs, how many signatures it takes and
// what can stop it. Plain functions over bigints: the Bridge page and the tests use the same code.
//
//   in  (remote chain -> OysBio): bridge the remote coin, then (optionally) swap the bridged token on OysBio DeFi once it
//       has arrived. The swap is a second transaction on OysBio, re-quoted at that moment.
//   out (OysBio -> remote chain): (optionally) swap any OysBio DeFi token into the bridged token, then bridge it. With the
//       route's swap bridge contract both happen in one transaction; without it, as two.
import { paths, amountOut, priceImpact, withSlippage } from './swap-core.js';

export const NATIVE = 'native';
const lc = (a) => String(a || '').toLowerCase();

// Above this the plan is refused: the pool is too small for the amount. Above WARN_IMPACT the page warns.
export const MAX_IMPACT = 0.15;
export const WARN_IMPACT = 0.03;
// Gas the second step of "bridge, then swap" needs on OysBio (an approval and a swap through up to three pools).
export const ARRIVAL_SWAP_GAS = 90_000n + 110_000n + 3n * 140_000n;

// Every pool path from token a to token b priced for an exact input, best first.
export function pricedPaths(pairs, a, b, amount, max = 6) {
  const byAddr = new Map(pairs.map((p) => [p.address, p]));
  const out = [];
  for (const r of paths(pairs, a, b)) {
    const amounts = [amount];
    let ok = true;
    for (let i = 0; i < r.tokens.length - 1 && ok; i++) {
      const p = byAddr.get(r.pools[i]);
      const t = r.tokens[i];
      const [rIn, rOut] = lc(p.token0) === t ? [BigInt(p.reserve0), BigInt(p.reserve1)] : [BigInt(p.reserve1), BigInt(p.reserve0)];
      const o = amountOut(amounts[i], rIn, rOut);
      if (o <= 0n) ok = false;
      amounts.push(o);
    }
    if (!ok) continue;
    const route = { path: r.tokens, pools: r.pools, amounts };
    out.push({ ...route, impact: priceImpact(pairs, route) });
  }
  out.sort((x, y) => (y.amounts[y.amounts.length - 1] > x.amounts[x.amounts.length - 1] ? 1 : y.amounts[y.amounts.length - 1] < x.amounts[x.amounts.length - 1] ? -1 : x.path.length - y.path.length));
  return out.slice(0, max);
}

/**
 * All the ways to move `amount` of `from` to `to` across the bridge, best first.
 * @param {object} o
 * @param {'in'|'out'} o.dir
 * @param {string} o.from  'in': NATIVE (the remote coin); 'out': NATIVE (the OysBio coin) or a token address
 * @param {string} o.to    'out': NATIVE (the remote coin); 'in': NATIVE (the OysBio coin) or a token address
 * @param {bigint} o.amount in units of `from`
 * @param {object} o.route { local: bridged token address, fee: { in, out } in wei, swapBridge: address or null }
 * @param {Array} o.pairs OysBio DeFi pools ({ address, token0, token1, reserve0, reserve1 })
 * @param {string} o.woys the wrapped OysBio coin
 * @param {number} o.slippageBps
 * @returns {{ plans: object[], error: string|null }}
 */
export function planRoutes({ dir, from, to, amount, route, pairs = [], woys, slippageBps = 50 }) {
  if (!route || !route.local) return { plans: [], error: 'No bridge route.' };
  if (typeof amount !== 'bigint' || amount <= 0n) return { plans: [], error: null };
  const bridged = lc(route.local);
  const side = (t) => (t === NATIVE ? lc(woys) : lc(t));
  const fee = BigInt((route.fee && route.fee[dir]) || 0);
  if (dir === 'in') {
    const bridgeLeg = { type: 'bridge', amountIn: amount, amountOut: amount, fee };
    if (lc(to) === bridged) return { plans: [{ kind: 'bridge', legs: [bridgeLeg], amountOut: amount, minOut: amount, impact: 0, atomic: true, txs: 1 }], error: null };
    const found = pricedPaths(pairs, bridged, side(to), amount);
    if (!found.length) return { plans: [], error: 'No OysBio DeFi pool connects the bridged token to this token yet.' };
    return {
      plans: found.map((s) => {
        const outAmt = s.amounts[s.amounts.length - 1];
        return {
          kind: 'bridge-swap', legs: [bridgeLeg, { type: 'swap', ...s, unwrap: to === NATIVE }], amountOut: outAmt,
          minOut: withSlippage(outAmt, slippageBps), impact: s.impact, atomic: false, txs: 2, requote: true,
        };
      }),
      error: null,
    };
  }
  if (dir === 'out') {
    if (lc(from) === bridged) {
      return { plans: [{ kind: 'bridge', legs: [{ type: 'bridge', amountIn: amount, amountOut: amount, fee }], amountOut: amount, minOut: amount, impact: 0, atomic: true, txs: 1 }], error: null };
    }
    const found = pricedPaths(pairs, side(from), bridged, amount);
    if (!found.length) return { plans: [], error: 'No OysBio DeFi pool connects this token to the bridged token yet.' };
    const atomic = !!route.swapBridge;
    return {
      plans: found.map((s) => {
        const outAmt = s.amounts[s.amounts.length - 1];
        return {
          kind: 'swap-bridge', legs: [{ type: 'swap', ...s, wrapIn: from === NATIVE }, { type: 'bridge', amountIn: outAmt, amountOut: outAmt, fee }],
          amountOut: outAmt, minOut: withSlippage(outAmt, slippageBps), impact: s.impact, atomic, txs: atomic ? 1 : 2,
        };
      }),
      error: null,
    };
  }
  return { plans: [], error: 'Unknown direction.' };
}

/**
 * What stops a plan, and what the visitor should know before signing.
 * @param {object} plan from planRoutes
 * @param {object} c { dir, health: the API's health of this direction, gasBalance: the visitor's OysBio coin (wei, for
 *                    the arrival swap), gasPrice: OysBio gas price (wei) }
 * @returns {{ block: string|null, warn: string[] }}
 */
export function assess(plan, { health, gasBalance = null, gasPrice = null } = {}) {
  const warn = [];
  if (!plan) return { block: null, warn };
  if (health && health.state === 'down') return { block: health.note || 'This direction is paused.', warn };
  if (plan.amountOut <= 0n) return { block: 'The amount is too small to receive anything.', warn };
  if (plan.impact > MAX_IMPACT) return { block: `Price impact ${(plan.impact * 100).toFixed(1)}%: the pool is too small for this amount. Try a smaller amount.`, warn };
  if (health && ['slow', 'low', 'unknown'].includes(health.state) && health.note) warn.push(health.note);
  if (plan.impact > WARN_IMPACT) warn.push(`Price impact ${(plan.impact * 100).toFixed(1)}%: you receive noticeably less than the pool price.`);
  if (plan.kind === 'bridge-swap' && gasBalance != null && gasPrice != null && gasBalance < ARRIVAL_SWAP_GAS * gasPrice) {
    warn.push('The swap after arrival is a transaction on OysBio Chain and needs a little of its coin for gas, which this wallet does not have yet.');
  }
  return { block: null, warn };
}
