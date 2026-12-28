// Page side of the OysBio DEX (Trade, Swap, Liquidity): pools and balances from the explorer API, quotes computed with
// the router's own maths (swap-core.js) and confirmed by the router before sending, approvals, and the transactions,
// all sent from the visitor's wallet.
import { reactive } from 'vue';
import { encodeFunctionData, decodeFunctionResult, parseUnits, formatUnits } from 'viem';
import { api, post } from './api.js';
import { wallet, sendTransaction, waitForReceipt, network } from './wallet.js';
import { fundsMismatch } from './pins.js';
import { ROUTER_ABI, ERC20_ABI, PAIR_ABI, WOYS_ABI, NATIVE, bestExactIn, bestExactOut, priceImpact, withSlippage as rawSlippage, swapCall } from './swap-core.js';
import { trustedPool, routePairs, untrustedHops, storedSlippage, safeBps, removeOutputs, exactOutAllowed, importedTokenFacts } from './dex-guard.js';

// the tolerance always reaches BigInt as a whole number in range
const withSlippage = (amount, bps, up = false) => rawSlippage(amount, safeBps(bps), up);

export { NATIVE };
// readAt: when the pools were last read; stale: the last read failed, so the prices shown are from readAt
export const dex = reactive({ info: null, error: '', balances: {}, positions: [], loadedFor: null, readAt: 0, stale: false });

// Fixed gas limits with room: a pool writes its time-weighted price only when the block second changes, so an
// estimate taken in one block can fall short in the next. Only the gas used is paid.
export const GAS = { approve: 90_000n, wrap: 70_000n, hop: 140_000n, base: 110_000n, addNew: 4_200_000n, add: 320_000n, remove: 320_000n };

// tokens the visitor added by address: kept across the periodic refresh of the pool data
const imported = new Map();
export async function loadDex() {
  try {
    const fresh = await api('/swap');
    if (fresh.enabled) for (const t of imported.values()) if (!fresh.tokens.some((x) => x.address === t.address)) fresh.tokens.push(t);
    dex.info = fresh;
    dex.error = '';
    dex.readAt = Date.now();
    dex.stale = false;
  } catch (e) {
    if (!dex.info) dex.error = e.message;
    else dex.stale = true;
  }
  return dex.info;
}
export async function loadAccount() {
  if (!wallet.account || !dex.info || !dex.info.enabled) {
    dex.balances = {};
    dex.positions = [];
    dex.loadedFor = null;
    return;
  }
  const who = wallet.account;
  const a = await api(`/swap/account/${who}`);
  const balances = a.balances || {};
  // tokens added by address are not known to the server: their balances are read here
  for (const t of imported.values()) {
    if (balances[t.address] == null) balances[t.address] = String(await call(t.address, ERC20_ABI, 'balanceOf', [who]).catch(() => 0n));
  }
  // the account was changed meanwhile: its own answer is on its way, this one belongs to the account before
  if (wallet.account !== who) return;
  dex.balances = balances;
  dex.positions = a.positions || [];
  dex.loadedFor = who;
}

export const tokenOf = (addr) => (dex.info && dex.info.enabled ? dex.info.tokens.find((t) => t.address === String(addr || '').toLowerCase()) : null) || null;
// The pool address a token stands at: WOYS for the native coin.
export const poolSide = (addr) => (addr === NATIVE ? dex.info.woys : String(addr).toLowerCase());
// How a pool side shows on the page: the native coin instead of WOYS.
export const showToken = (addr) => tokenOf(addr === dex.info?.woys ? NATIVE : addr);
export const symbolOf = (addr) => (showToken(addr) || {}).symbol || '???';
export const pairLabel = (p) => `${symbolOf(p.base)}/${symbolOf(p.quote)}`;
export const decimalsOf = (addr) => (tokenOf(addr) || { decimals: 18 }).decimals;
export const balanceOf = (addr) => BigInt(dex.balances[addr] || 0);

export function toUnits(text, decimals) {
  const s = String(text ?? '').trim();
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return 0n;
  const [i, f = ''] = s.split('.');
  return parseUnits(`${i || '0'}.${f.slice(0, decimals) || '0'}`, decimals);
}
export const fromUnits = (v, decimals) => formatUnits(BigInt(v || 0), decimals);

// Numbers on the page: enough digits to be useful, never a long tail.
export function num(v, maxFrac) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const a = Math.abs(n);
  const d = maxFrac ?? (a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8);
  if (a < 10 ** -d) return `< ${(10 ** -d).toFixed(d)}`;
  return n.toLocaleString('en-US', { maximumFractionDigits: d });
}
export function money(v, unit = '$') {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const s = a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : n.toLocaleString('en-US', { maximumFractionDigits: a >= 1 ? 2 : 4 });
  return unit === '$' ? `$${s}` : `${s} ${unit}`;
}
// the fee split as the factory reports it: 0.30% per pool, of which 0.05% goes to the protocol when it is on
export const feeText = () => {
  const i = dex.info;
  if (!i || i.protocolFee !== 'on') return '0.30% of every swap, all to liquidity providers';
  return '0.30% of every swap: 0.25% to liquidity providers, 0.05% to the OysBio FeeVault';
};
export const lpFee = () => (dex.info && dex.info.protocolFee === 'on' ? '0.25%' : '0.30%');
export const isListed = (addr) => { const t = tokenOf(addr); return !!t && !!(t.listed || t.native); };
// a pool whose two sides the OysBio list names (or the native coin / WOYS): the only ones chosen by default
export const isTrustedPool = (p) => !!dex.info && trustedPool(p, tokenOf, dex.info.woys);
export const percent = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${(Number(v) * 100).toFixed(d)}%`);

// pools as swap-core wants them
const pools = () => (dex.info && dex.info.enabled ? dex.info.pairs : []);

// A quote for "sell exactly `amount` of `from`" or "buy exactly `amount` of `to`". Same-pool wrap and unwrap of the
// native coin are 1:1 and use WOYS directly.
export function quoteRoute(from, to, amount, exactOut = false) {
  if (!dex.info || !from || !to || from === to || amount <= 0n) return null;
  const a = poolSide(from), b = poolSide(to);
  if (a === b) return { wrap: from === NATIVE ? 'wrap' : 'unwrap', path: [a], amounts: [amount, amount], impact: 0 };
  // Middle hops go only through tokens the OysBio list names. Only when no such route exists is a route through other tokens
  // offered, and the ticket then names those tokens with their addresses.
  const best = (list) => (exactOut ? bestExactOut(list, a, b, amount) : bestExactIn(list, a, b, amount));
  const r = best(routePairs(pools(), a, b, tokenOf, dex.info.woys)) || best(pools());
  if (!r) return null;
  return { ...r, impact: priceImpact(pools(), r), unlistedHops: untrustedHops(r.path, tokenOf, dex.info.woys) };
}

async function call(to, abi, functionName, args = [], from) {
  const r = await post('/call', { to, data: encodeFunctionData({ abi, functionName, args }), ...(from ? { from } : {}) });
  if (r.error) throw new Error(r.error);
  return decodeFunctionResult({ abi, functionName, data: r.result });
}
// The router's own numbers for a route, just before sending (pools may have moved since the page loaded).
export async function confirmRoute(route, exactOut) {
  if (route.wrap) return route.amounts;
  const fnName = exactOut ? 'getAmountsIn' : 'getAmountsOut';
  const amount = exactOut ? route.amounts[route.amounts.length - 1] : route.amounts[0];
  return call(dex.info.router, ROUTER_ABI, fnName, [amount, route.path]);
}

export async function allowance(token, spender, owner = wallet.account) {
  return call(token, ERC20_ABI, 'allowance', [owner, spender]);
}

// me: the account that reviewed it. The wallet may have been switched since; then nothing is sent.
async function send(me, to, data, value, gas) {
  const h = await sendTransaction({ to, data, value, gas, expect: me });
  const r = await waitForReceipt(h);
  if (!r || r.status !== '0x1') throw new Error('The transaction failed or is still pending. Check it on the explorer.');
  return h;
}
// Approve `spender` for exactly `amount` of `token` when the current allowance is short (never an unlimited
// approval: nothing stays approved after the transaction uses it). Returns true when a transaction was needed.
export async function approveIfNeeded(token, spender, amount, onStep, me = wallet.account) {
  const current = await allowance(token, spender, me);
  if (current >= amount) return false;
  onStep && onStep('approve');
  const data = (v) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [spender, v] });
  // A few tokens (USDT on Ethereum is the known one) refuse to change an allowance that is not zero. When a trial
  // run of the approval fails for a token that already has a smaller allowance, the allowance is set to zero first.
  if (current > 0n) {
    const trial = await post('/call', { to: token, data: data(amount), from: me }).catch(() => ({}));
    if (trial.error) await send(me, token, data(0n), 0n, GAS.approve);
  }
  await send(me, token, data(amount), 0n, GAS.approve);
  return true;
}

// The router and wrapped OYS the API names must be the ones built into the page for this chain; nothing is signed otherwise.
// Returns [router, woys].
async function pinnedDex() {
  const id = (await network()).chainId;
  const bad = fundsMismatch(id, 'dexRouter', dex.info.router) || fundsMismatch(id, 'dexWoys', dex.info.woys);
  if (bad) throw new Error(bad);
  return [dex.info.router, dex.info.woys];
}

const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 20 * 60);

// Swap with the slippage tolerance in basis points. Returns the transaction hash.
export async function executeSwap({ from, to, route, exactOut, slippageBps, onStep }) {
  const me = wallet.account;
  const [R] = await pinnedDex();
  if (route.wrap === 'wrap') {
    onStep && onStep('swap');
    return send(me, dex.info.woys, encodeFunctionData({ abi: WOYS_ABI, functionName: 'deposit' }), route.amounts[0], GAS.wrap);
  }
  if (route.wrap === 'unwrap') {
    onStep && onStep('swap');
    return send(me, dex.info.woys, encodeFunctionData({ abi: WOYS_ABI, functionName: 'withdraw', args: [route.amounts[0]] }), 0n, GAS.wrap);
  }
  // An exact output only on a route of trusted tokens: the router cannot see a token keeping part of a transfer.
  if (exactOut && !exactOutAllowed(route.path, tokenOf, dex.info.woys)) throw new Error(EXACT_OUT_REFUSED);
  // The limits are the ones the visitor reviewed on the ticket (route.amounts): "Minimum received" or "Maximum paid".
  // The router's fresh numbers only stop a swap that could no longer meet them, before anything is signed.
  const shownIn = route.amounts[0], shownOut = route.amounts[route.amounts.length - 1];
  const fresh = await confirmRoute(route, exactOut);
  const minOut = withSlippage(shownOut, slippageBps);
  const maxIn = withSlippage(shownIn, slippageBps, true);
  if (!exactOut && fresh[fresh.length - 1] < minOut) throw new Error('INSUFFICIENT_OUTPUT_AMOUNT: the price moved beyond your slippage tolerance.');
  if (exactOut && fresh[0] > maxIn) throw new Error('EXCESSIVE_INPUT_AMOUNT: the price moved beyond your slippage tolerance.');
  const amtIn = exactOut ? fresh[0] : shownIn;
  const amtOut = shownOut;
  const gas = GAS.base + GAS.hop * BigInt(route.path.length - 1);
  const path = route.path;
  if (from !== NATIVE) await approveIfNeeded(from, R, exactOut ? maxIn : amtIn, onStep, me);
  onStep && onStep('swap');
  const c = swapCall({ from, to, exactOut, amountIn: amtIn, amountOut: amtOut, minOut, maxIn, path, recipient: me, deadline: deadline() });
  return send(me, R, encodeFunctionData({ abi: ROUTER_ABI, functionName: c.functionName, args: c.args }), c.value, gas);
}
export const EXACT_OUT_REFUSED = 'A token on this route is not on the OysBio list, so an exact amount to receive cannot be guaranteed. Type the amount you pay instead.';

// The pool for two tokens (either may be the native coin), or null.
export function poolFor(a, b) {
  if (!dex.info || !dex.info.enabled) return null;
  const x = poolSide(a), y = poolSide(b);
  return dex.info.pairs.find((p) => (p.token0 === x && p.token1 === y) || (p.token0 === y && p.token1 === x)) || null;
}
// Reserves of a pool seen from token a: [reserveA, reserveB].
export function reservesFrom(p, a) {
  const x = poolSide(a);
  return p.token0 === x ? [BigInt(p.reserve0), BigInt(p.reserve1)] : [BigInt(p.reserve1), BigInt(p.reserve0)];
}

export async function addLiquidity({ a, b, amountA, amountB, slippageBps, isNew, onStep }) {
  const me = wallet.account;
  const [R] = await pinnedDex();
  if (a !== NATIVE) await approveIfNeeded(a, R, amountA, onStep, me);
  if (b !== NATIVE) await approveIfNeeded(b, R, amountB, onStep, me);
  onStep && onStep('add');
  const gas = isNew ? GAS.addNew : GAS.add;
  const min = (x) => (isNew ? x : withSlippage(x, slippageBps));
  if (a === NATIVE || b === NATIVE) {
    const [token, amtT, amtN] = a === NATIVE ? [b, amountB, amountA] : [a, amountA, amountB];
    return send(me, R, encodeFunctionData({ abi: ROUTER_ABI, functionName: 'addLiquidityETH', args: [token, amtT, min(amtT), min(amtN), me, deadline()] }), amtN, gas);
  }
  return send(me, R, encodeFunctionData({ abi: ROUTER_ABI, functionName: 'addLiquidity', args: [a, b, amountA, amountB, min(amountA), min(amountB), me, deadline()] }), 0n, gas);
}

// Remove `lp` pool tokens of pool p; the native side comes back as the coin.
export async function removeLiquidity({ p, lp, slippageBps, onStep }) {
  const me = wallet.account;
  const [R] = await pinnedDex();
  // The minimums come from the pool itself, read just before signing, not from the API's copy.
  const [[r0, r1], supply] = await Promise.all([call(p.address, PAIR_ABI, 'getReserves'), call(p.address, PAIR_ABI, 'totalSupply')]);
  const [out0, out1] = removeOutputs(lp, r0, r1, supply);
  if ((await call(p.address, PAIR_ABI, 'allowance', [me, R])) < lp) {
    onStep && onStep('approve');
    await send(me, p.address, encodeFunctionData({ abi: PAIR_ABI, functionName: 'approve', args: [R, lp] }), 0n, GAS.approve);
  }
  onStep && onStep('remove');
  const w = dex.info.woys;
  if (p.token0 === w || p.token1 === w) {
    const [token, outT, outN] = p.token0 === w ? [p.token1, out1, out0] : [p.token0, out0, out1];
    // the "supporting fee-on-transfer" form passes on the tokens the router really received, so the pool tokens of a token that
    // keeps part of every transfer can still be taken out
    return send(me, R, encodeFunctionData({ abi: ROUTER_ABI, functionName: 'removeLiquidityETHSupportingFeeOnTransferTokens', args: [token, lp, withSlippage(outT, slippageBps), withSlippage(outN, slippageBps), me, deadline()] }), 0n, GAS.remove);
  }
  return send(me, R, encodeFunctionData({ abi: ROUTER_ABI, functionName: 'removeLiquidity', args: [p.token0, p.token1, lp, withSlippage(out0, slippageBps), withSlippage(out1, slippageBps), me, deadline()] }), 0n, GAS.remove);
}

// A token by address that is not in the list yet (pasted by the visitor): read its symbol and decimals from the chain.
export async function importToken(address) {
  const a = String(address).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw new Error('Paste a token contract address (0x followed by 40 characters).');
  if (tokenOf(a)) return tokenOf(a);
  const [symbol, decimals, name] = await Promise.all([call(a, ERC20_ABI, 'symbol'), call(a, ERC20_ABI, 'decimals'), call(a, ERC20_ABI, 'name').catch(() => '')]);
  // hidden characters removed and decimals checked, as the server does for the tokens it lists
  const t = { address: a, ...importedTokenFacts({ symbol, decimals, name }), imported: true, logo: null };
  imported.set(a, t);
  dex.info.tokens.push(t);
  if (wallet.account) dex.balances[a] = String(await call(a, ERC20_ABI, 'balanceOf', [wallet.account]).catch(() => 0n));
  return t;
}

// Slippage tolerance kept for the visit (basis points).
export const prefs = reactive({ slippageBps: 50 });
try {
  const s = storedSlippage(localStorage.getItem('oys_slippage_bps'));
  if (s != null) prefs.slippageBps = s;
} catch {
}
export function setSlippage(bps) {
  if (storedSlippage(bps) == null) return;
  prefs.slippageBps = bps;
  try {
    localStorage.setItem('oys_slippage_bps', String(bps));
  } catch {
  }
}
