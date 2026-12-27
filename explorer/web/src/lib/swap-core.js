// The OysBio DEX AMM (Uniswap V2 with three edits, contracts/vendor/uniswap-v2): ABIs and the exact integer maths of
// UniswapV2Library, shared by the explorer server (lib/swap.js) and the app pages (Swap, Trade, Liquidity).
// Everything here is plain functions over bigints so a quote on the page equals what the router computes.

const fn = (name, inputs, outputs = [], stateMutability = 'view') => ({
  type: 'function', name, stateMutability,
  inputs: inputs.map(([type, n]) => ({ type, name: n || '' })),
  outputs: outputs.map((type) => ({ type, name: '' })),
});
const ev = (name, inputs) => ({ type: 'event', name, anonymous: false, inputs: inputs.map(([type, n, indexed]) => ({ type, name: n, indexed: !!indexed })) });

export const ROUTER_ABI = [
  fn('getAmountsOut', [['uint256', 'amountIn'], ['address[]', 'path']], ['uint256[]']),
  fn('getAmountsIn', [['uint256', 'amountOut'], ['address[]', 'path']], ['uint256[]']),
  fn('swapExactTokensForTokens', [['uint256', 'amountIn'], ['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'nonpayable'),
  fn('swapTokensForExactTokens', [['uint256', 'amountOut'], ['uint256', 'amountInMax'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'nonpayable'),
  fn('swapExactETHForTokens', [['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'payable'),
  fn('swapETHForExactTokens', [['uint256', 'amountOut'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'payable'),
  fn('swapExactTokensForETH', [['uint256', 'amountIn'], ['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'nonpayable'),
  fn('swapTokensForExactETH', [['uint256', 'amountOut'], ['uint256', 'amountInMax'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], ['uint256[]'], 'nonpayable'),
  // AK-3: the minimum is checked against what reaches the recipient (a token that keeps part of every transfer)
  fn('swapExactTokensForTokensSupportingFeeOnTransferTokens', [['uint256', 'amountIn'], ['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], [], 'nonpayable'),
  fn('swapExactETHForTokensSupportingFeeOnTransferTokens', [['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], [], 'payable'),
  fn('swapExactTokensForETHSupportingFeeOnTransferTokens', [['uint256', 'amountIn'], ['uint256', 'amountOutMin'], ['address[]', 'path'], ['address', 'to'], ['uint256', 'deadline']], [], 'nonpayable'),
  fn('removeLiquidityETHSupportingFeeOnTransferTokens', [['address', 'token'], ['uint256', 'liquidity'], ['uint256', 'amountTokenMin'], ['uint256', 'amountETHMin'], ['address', 'to'], ['uint256', 'deadline']], ['uint256'], 'nonpayable'),
  fn('addLiquidity', [['address', 'tokenA'], ['address', 'tokenB'], ['uint256', 'amountADesired'], ['uint256', 'amountBDesired'], ['uint256', 'amountAMin'], ['uint256', 'amountBMin'], ['address', 'to'], ['uint256', 'deadline']], ['uint256', 'uint256', 'uint256'], 'nonpayable'),
  fn('addLiquidityETH', [['address', 'token'], ['uint256', 'amountTokenDesired'], ['uint256', 'amountTokenMin'], ['uint256', 'amountETHMin'], ['address', 'to'], ['uint256', 'deadline']], ['uint256', 'uint256', 'uint256'], 'payable'),
  fn('removeLiquidity', [['address', 'tokenA'], ['address', 'tokenB'], ['uint256', 'liquidity'], ['uint256', 'amountAMin'], ['uint256', 'amountBMin'], ['address', 'to'], ['uint256', 'deadline']], ['uint256', 'uint256'], 'nonpayable'),
  fn('removeLiquidityETH', [['address', 'token'], ['uint256', 'liquidity'], ['uint256', 'amountTokenMin'], ['uint256', 'amountETHMin'], ['address', 'to'], ['uint256', 'deadline']], ['uint256', 'uint256'], 'nonpayable'),
];
export const FACTORY_ABI = [
  fn('allPairsLength', [], ['uint256']),
  fn('allPairs', [['uint256']], ['address']),
  fn('getPair', [['address'], ['address']], ['address']),
  fn('feeTo', [], ['address']),
  fn('feeToSetter', [], ['address']),
];
export const PAIR_ABI = [
  fn('token0', [], ['address']),
  fn('token1', [], ['address']),
  fn('getReserves', [], ['uint112', 'uint112', 'uint32']),
  fn('totalSupply', [], ['uint256']),
  fn('balanceOf', [['address']], ['uint256']),
  fn('allowance', [['address'], ['address']], ['uint256']),
  fn('approve', [['address'], ['uint256']], ['bool'], 'nonpayable'),
  ev('Swap', [['address', 'sender', true], ['uint256', 'amount0In'], ['uint256', 'amount1In'], ['uint256', 'amount0Out'], ['uint256', 'amount1Out'], ['address', 'to', true]]),
  ev('Mint', [['address', 'sender', true], ['uint256', 'amount0'], ['uint256', 'amount1']]),
  ev('Burn', [['address', 'sender', true], ['uint256', 'amount0'], ['uint256', 'amount1'], ['address', 'to', true]]),
];
export const ERC20_ABI = [
  fn('name', [], ['string']),
  fn('symbol', [], ['string']),
  fn('decimals', [], ['uint8']),
  fn('balanceOf', [['address']], ['uint256']),
  fn('allowance', [['address'], ['address']], ['uint256']),
  fn('approve', [['address'], ['uint256']], ['bool'], 'nonpayable'),
];
export const WOYS_ABI = [
  fn('deposit', [], [], 'payable'),
  fn('withdraw', [['uint256', 'wad']], [], 'nonpayable'),
];
// The native coin in token lists and routes; WOYS stands in for it inside the pools.
export const NATIVE = 'native';
export const FEE_BPS = 30n;

// UniswapV2Library.getAmountOut / getAmountIn, to the wei.
export function amountOut(amountIn, rIn, rOut) {
  if (amountIn <= 0n || rIn <= 0n || rOut <= 0n) return 0n;
  const withFee = amountIn * 997n;
  return (withFee * rOut) / (rIn * 1000n + withFee);
}
export function amountIn(amountOutWanted, rIn, rOut) {
  if (amountOutWanted <= 0n || rIn <= 0n || rOut <= amountOutWanted) return null;
  return (rIn * amountOutWanted * 1000n) / ((rOut - amountOutWanted) * 997n) + 1n;
}
// UniswapV2Library.quote: the amount of B worth `a` of A at the pool price (adding liquidity).
export const quote = (a, rA, rB) => (rA > 0n ? (a * rB) / rA : 0n);

const lc = (a) => String(a || '').toLowerCase();
// The reserves of `pair` seen from token `t` (in, out).
function sides(pair, t) {
  return lc(pair.token0) === t ? [BigInt(pair.reserve0), BigInt(pair.reserve1), lc(pair.token1)] : [BigInt(pair.reserve1), BigInt(pair.reserve0), lc(pair.token0)];
}
// Every path from `a` to `b` through at most `maxHops` pools, each pool used once.
export function paths(pairs, a, b, maxHops = 3) {
  a = lc(a);
  b = lc(b);
  const out = [];
  const walk = (at, path, used) => {
    if (path.length - 1 >= maxHops) return;
    for (const p of pairs) {
      if (used.has(p.address)) continue;
      const t0 = lc(p.token0), t1 = lc(p.token1);
      if (at !== t0 && at !== t1) continue;
      const next = at === t0 ? t1 : t0;
      if (path.includes(next)) continue;
      const np = [...path, next];
      const nu = new Set(used).add(p.address);
      if (next === b) out.push({ tokens: np, pools: [...nu] });
      else walk(next, np, nu);
    }
  };
  walk(a, [a], new Set());
  return out;
}
const pairByAddress = (pairs) => new Map(pairs.map((p) => [p.address, p]));
// Best route for an exact input: the path that pays the most out. Returns { path, amounts } or null.
export function bestExactIn(pairs, a, b, amount) {
  const byAddr = pairByAddress(pairs);
  let best = null;
  for (const r of paths(pairs, a, b)) {
    const amounts = [amount];
    let ok = true;
    r.tokens.slice(0, -1).forEach((t, i) => {
      const [rIn, rOut] = sides(byAddr.get(r.pools[i]), t);
      const o = amountOut(amounts[i], rIn, rOut);
      if (o <= 0n) ok = false;
      amounts.push(o);
    });
    if (ok && (!best || amounts[amounts.length - 1] > best.amounts[best.amounts.length - 1])) best = { path: r.tokens, pools: r.pools, amounts };
  }
  return best;
}
// Best route for an exact output: the path that needs the least in.
export function bestExactOut(pairs, a, b, amount) {
  const byAddr = pairByAddress(pairs);
  let best = null;
  for (const r of paths(pairs, a, b)) {
    const amounts = new Array(r.tokens.length);
    amounts[r.tokens.length - 1] = amount;
    let ok = true;
    for (let i = r.tokens.length - 2; i >= 0 && ok; i--) {
      const [rIn, rOut] = sides(byAddr.get(r.pools[i]), r.tokens[i]);
      const need = amountIn(amounts[i + 1], rIn, rOut);
      if (need == null) ok = false;
      else amounts[i] = need;
    }
    if (ok && (!best || amounts[0] < best.amounts[0])) best = { path: r.tokens, pools: r.pools, amounts };
  }
  return best;
}
// Price impact of a route: how far the execution price is from the pools' prices before the trade (fee excluded), 0..1.
export function priceImpact(pairs, route) {
  if (!route) return 0;
  const byAddr = pairByAddress(pairs);
  // mid output = input pushed through the pool prices without fee or depth
  let mid = Number(route.amounts[0]);
  route.path.slice(0, -1).forEach((t, i) => {
    const [rIn, rOut] = sides(byAddr.get(route.pools[i]), t);
    mid = (mid * Number(rOut)) / Number(rIn);
  });
  const out = Number(route.amounts[route.amounts.length - 1]);
  const fee = 0.997 ** (route.path.length - 1);
  return mid > 0 ? Math.max(0, 1 - out / (mid * fee)) : 0;
}
export const withSlippage = (amount, bps, up = false) => (up ? (amount * (10000n + BigInt(bps))) / 10000n : (amount * (10000n - BigInt(bps))) / 10000n);

/**
 * The router call of a swap: { functionName, args, value } (AK-3). An exact input uses the router's "supporting
 * fee-on-transfer" functions, which compare `minOut` with what really reaches `to`: a token that keeps part of every
 * transfer makes the swap stop instead of paying less than "Minimum received". The router has no such function for an
 * exact output, so the page builds one only for trusted routes (dex-guard.js exactOutAllowed).
 */
export function swapCall({ from, to, exactOut, amountIn, amountOut, minOut, maxIn, path, recipient, deadline }) {
  if (!exactOut) {
    if (from === NATIVE) return { functionName: 'swapExactETHForTokensSupportingFeeOnTransferTokens', args: [minOut, path, recipient, deadline], value: amountIn };
    if (to === NATIVE) return { functionName: 'swapExactTokensForETHSupportingFeeOnTransferTokens', args: [amountIn, minOut, path, recipient, deadline], value: 0n };
    return { functionName: 'swapExactTokensForTokensSupportingFeeOnTransferTokens', args: [amountIn, minOut, path, recipient, deadline], value: 0n };
  }
  // the router refunds the coin it does not need (swapETHForExactTokens)
  if (from === NATIVE) return { functionName: 'swapETHForExactTokens', args: [amountOut, path, recipient, deadline], value: maxIn };
  if (to === NATIVE) return { functionName: 'swapTokensForExactETH', args: [amountOut, maxIn, path, recipient, deadline], value: 0n };
  return { functionName: 'swapTokensForExactTokens', args: [amountOut, maxIn, path, recipient, deadline], value: 0n };
}

// Which side of a pool is the price quoted in: stable coins first, then the native coin, then anything else.
const QUOTE_RANK = ['USDC', 'USDT', 'USD', 'DAI', 'OYS', 'WOYS', 'ETH', 'BTC'];
const rank = (sym) => {
  const s = String(sym || '').toUpperCase().replace(/^T(?=[A-Z])/, '');
  const i = QUOTE_RANK.indexOf(s);
  return i < 0 ? QUOTE_RANK.length : i;
};
// { base, quote, baseIs0 }: the price is "1 base = x quote".
export function orient(pair) {
  const r0 = rank(pair.token0Symbol), r1 = rank(pair.token1Symbol);
  const quoteIs0 = r0 < r1 || (r0 === r1 && lc(pair.token0) < lc(pair.token1));
  return { baseIs0: !quoteIs0 };
}
// Price of base in quote from reserves, as a JS number in display units.
export function poolPrice(pair) {
  const { baseIs0 } = orient(pair);
  const r0 = Number(pair.reserve0) / 10 ** pair.token0Decimals;
  const r1 = Number(pair.reserve1) / 10 ** pair.token1Decimals;
  return baseIs0 ? (r0 > 0 ? r1 / r0 : 0) : r1 > 0 ? r0 / r1 : 0;
}
// A Swap event as a trade: side (buy = base bought), base and quote amounts, the price paid.
export function tradeOf(pair, e) {
  const { baseIs0 } = orient(pair);
  const d0 = pair.token0Decimals, d1 = pair.token1Decimals;
  const in0 = Number(e.amount0In) / 10 ** d0, in1 = Number(e.amount1In) / 10 ** d1;
  const out0 = Number(e.amount0Out) / 10 ** d0, out1 = Number(e.amount1Out) / 10 ** d1;
  const net0 = out0 - in0, net1 = out1 - in1; // what left the pool
  const [base, quoteAmt] = baseIs0 ? [net0, net1] : [net1, net0];
  const side = base > 0 ? 'buy' : 'sell';
  const b = Math.abs(base), q = Math.abs(quoteAmt);
  return { side, base: b, quote: q, price: b > 0 ? q / b : 0 };
}
