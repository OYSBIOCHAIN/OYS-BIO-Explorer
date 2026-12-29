// The standard bridge between other chains: a smart router, so that users compare the price, the fee and the speed themselves.
// For one transfer it asks
// several routers at once and lists, for each, what arrives, what it costs and how long it takes; the user picks one.
// None of them needs liquidity of OysBio's: their solvers or relayers deliver from their own funds. OysBio's 2% goes to the
// OysBio vault through each router's own fee field (Relay app fee, Across app fee, deBridge affiliate fee, the Intents network
// app fee).
//
//   Relay, Across, deBridge: asked straight from this page (their APIs allow it), so the OysBio server is not in the
//     way. The wallet sends one transaction on the origin chain (and, for a token, an approval of exactly the amount).
//     Before anything is signed the page checks the router's answer against what was asked: the assets and the amount,
//     that the transaction goes to one of the router's contracts built into this page (pins.js), that it carries the
//     sender and the recipient, and the value. A router that answered otherwise is refused.
//   Intents: through the OysBio server (its partner key stays there), without the confidential setting; the page
//     checks the signed quote as for the private bridge (xchain-client.js) and shows a deposit address.
import { decodeAbiParameters, decodeFunctionData, encodeFunctionData, isAddress, parseAbi, parseAbiParameters } from 'viem';
import { sha256 } from '@noble/hashes/sha2';
import { base58 } from '@scure/base';
import { PINS } from './pins.js';

export const ROUTER_NAMES = { relay: 'Relay', across: 'Across', debridge: 'deBridge', intents: 'Intents' };
// The server's list of open routers (/api/xchain standard.routers): only names this page knows are offered.
export const openRouters = (list) => (Array.isArray(list) ? list.filter((r) => Object.hasOwn(ROUTER_NAMES, r)) : []);
export const PLACEHOLDER = '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e';
const Z = '0x0000000000000000000000000000000000000000';
export const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)']);
const RELAY_DEPOSIT = parseAbi(['function depositNative(address depositor, bytes32 id)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)']);
// Across's entry points, read in full (every one the API uses; nothing else is signed): the coin through the SpokePoolPeriphery,
// a token straight into the chain's SpokePool, a swap on the origin chain before the bridge (swapAndBridge).
const ACROSS_DEPOSIT = parseAbi([
  'struct AcrossFees { uint256 amount; address recipient; }',
  'struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }',
  'struct SwapAndDepositData { AcrossFees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }',
  'function swapAndBridge(SwapAndDepositData swapAndDepositData)',
  'function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  'function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
]);
// The instructions Across's MulticallHandler runs on the destination chain (OysBio's fee is paid there).
const ACROSS_INSTRUCTIONS = parseAbiParameters('((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)');
const ACROSS_HANDLER_CALLS = parseAbi(['function drainLeftoverTokens(address token, address destination)', 'function makeCallWithBalance(address target, bytes callData, uint256 value, (address token, uint256 offset)[] replacement)']);
const TOKEN_CALLS = parseAbi(['function transfer(address to, uint256 amount)', 'function withdraw(uint256 amount)']);
// Across's MulticallHandler per destination chain
const ACROSS_HANDLERS = { 4663: '0xa8ad2e87e2043711d8bec77e8bc3e2683c0ab6bd', default: '0x0f7ae28de1c8532170ad4ee566b5801485c13a0e' };
// the wrapped coin Across delivers when the coin itself is asked for
const WRAPPED_NATIVE = { 1: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 10: '0x4200000000000000000000000000000000000006', 56: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', 4663: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', 8453: '0x4200000000000000000000000000000000000006', 42161: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1' };
// deBridge's forwarder: a swap on the origin chain, then the order with what the swap gave (an asset deBridge carries)
const DLN_FORWARDER = parseAbi(['function strictlySwapAndCall(address _srcTokenIn, uint256 _srcAmountIn, bytes _srcTokenInPermitEnvelope, address _srcSwapRouter, bytes _srcSwapCalldata, address _srcTokenOut, uint256 _srcTokenExpectedAmountOut, address _srcTokenRefundRecipient, address _target, bytes _targetData)']);
const DLN_ORDER = parseAbi(['function createSaltedOrder((address giveTokenAddress, uint256 giveAmount, bytes takeTokenAddress, uint256 takeAmount, uint256 takeChainId, bytes receiverDst, address givePatchAuthoritySrc, bytes orderAuthorityAddressDst, bytes allowedTakerDst, bytes externalCall, bytes allowedCancelBeneficiarySrc) _orderCreation, uint64 _salt, bytes _affiliateFee, uint32 _referralCode, bytes _permitEnvelope, bytes _metadata)']);
const lc = (a) => String(a == null ? '' : a).toLowerCase();

// What an asset is worth, for the check of a swap on the origin chain: its kind and its decimals. The assets of the list by the
// end of their name, the tokens routers swap into by their address. Anything else cannot be checked and its route is refused.
const KIND_OF = { eth: ['eth', 18], usdc: ['usd', 6], usdt: ['usd', 6], bnb: ['bnb', 18], sol: ['sol', 9] };
const kindOf = (key) => KIND_OF[String(key).split('-').pop()] || null;
const MIDDLE = {
  1: { '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': ['usd', 6], '0xdac17f958d2ee523a2206206994597c13d831ec7': ['usd', 6] },
  56: { '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': ['usd', 18], '0x55d398326f99059ff775485246999027b3197955': ['usd', 18], '0x2170ed0880ac9a755fd29b2688956bd959f933f8': ['eth', 18] },
  8453: { '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': ['usd', 6] },
  42161: { '0xaf88d065e77c8cc2239327c5edb3a432268e5831': ['usd', 6], '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': ['usd', 6] },
};
function middleOf(chainId, token) {
  const a = lc(token);
  const coin = chainId === 56 ? ['bnb', 18] : ['eth', 18];
  if (a === Z || a === WRAPPED_NATIVE[chainId]) return coin;
  return (MIDDLE[chainId] || {})[a] || null;
}
/** The prices the checks use, from GET /api/prices: { usd, eth, bnb, sol } in US dollars (missing when not known). */
export function usdPrices(j) {
  const p = (k) => { const v = j && !j.stale && j.assets && j.assets[k] && Number(j.assets[k].usd); return v > 0 ? v : undefined; };
  return { usd: 1, eth: p('eth'), bnb: p('bnb'), sol: p('sol') };
}
const units = (amount, dec) => Number(big(amount)) / 10 ** dec;
/**
 * A swap on the origin chain gives at least `mid` (its [kind, decimals] and amount) for what the user pays, or nothing happens.
 * That has to be worth the payment, less the most a route may cost, whatever the router's answer says: by kind, else by price,
 * else at least what is delivered on the other side.
 */
function worthIt(router, { sp, from, to, amount, minOut, mid, midAmount, usd }) {
  const f = kindOf(from);
  const t = kindOf(to);
  const floor = 1 - Number(sp.maxLossBps || 500) / 10000;
  if (!mid) refuse(router, 'a swap into an asset this page does not know');
  const got = units(midAmount, mid[1]);
  let ok = false;
  if (f && f[0] === mid[0]) ok = got >= units(amount, f[1]) * floor;
  else if (f && usd && usd[f[0]] && usd[mid[0]]) ok = got * usd[mid[0]] >= units(amount, f[1]) * usd[f[0]] * floor;
  else if (t && t[0] === mid[0]) ok = got >= units(minOut, t[1]);
  else refuse(router, 'a swap whose value cannot be checked now');
  if (!ok) refuse(router, 'a swap that may give much less than you pay');
}
/**
 * What is delivered against what is paid, at the prices of this site (a router's own dollar values are only its word). Never
 * skipped: the same kind on both sides (ETH to ETH, a dollar to a dollar) needs no price; across kinds, a missing or stale
 * price refuses the route instead of letting any rate through.
 */
function fair(router, { sp, from, to, amount, minOut, usd }) {
  const f = kindOf(from);
  const t = kindOf(to);
  if (!f || !t) refuse(router, 'an asset whose value this page cannot check');
  const floor = 1 - Number(sp.maxLossBps || 500) / 10000;
  if (f[0] === t[0]) {
    if (units(minOut, t[1]) < units(amount, f[1]) * floor) refuse(router, 'much less than you pay');
    return;
  }
  if (!usd || !usd[f[0]] || !usd[t[0]]) refuse(router, 'a rate this page cannot check now (no current price); try again shortly');
  if (units(minOut, t[1]) * usd[t[0]] < units(amount, f[1]) * usd[f[0]] * floor) refuse(router, 'much less than you pay');
}
const isEvm = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const same = (a, b) => (isEvm(a) || isEvm(b) ? lc(a) === lc(b) : String(a) === String(b));
const big = (v) => { try { return BigInt(v == null || v === '' ? 0 : v); } catch { return -1n; } };
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const standardPins = (chainId, pins = PINS) => (pins[Number(chainId)] && pins[Number(chainId)].xchain && pins[Number(chainId)].xchain.standard) || null;

/** The routers that can carry `from` -> `to`: known to the router on both sides; all but Intents need an EVM origin. */
export function routersFor(sp, from, to, open) {
  const f = sp && sp.assets[from];
  const t = sp && sp.assets[to];
  if (!f || !t || from === to) return [];
  const out = ['relay', 'across', 'debridge'].filter((r) => open.includes(r) && f.chainId && f[r] && t[r]);
  if (open.includes('intents')) out.push('intents');
  return out;
}

/**
 * The bytes of an address as they appear in a transaction (an EVM address, a Solana key, a TRON address), or null. TRON addresses
 * and EVM addresses with capital letters carry a checksum: one with a typing error is no address.
 */
export function addressHex(a) {
  if (isEvm(a)) return isAddress(a) ? a.slice(2).toLowerCase() : null;
  try {
    const b = base58.decode(String(a));
    if (/^T/.test(a) && b.length === 25) return b[0] === 0x41 && hex(sha256(sha256(b.slice(0, 21))).slice(0, 4)) === hex(b.slice(21)) ? hex(b.slice(1, 21)) : null;
    if (b.length === 32) return hex(b);
  } catch {}
  return null;
}
const carries = (data, a) => { const h = addressHex(a); return !!h && lc(data).includes(h); };
// An EVM address held in a bytes32 (Across): the 12 bytes above it must be zero, or the word is not that address.
const word = (b) => { const h = lc(b); return /^0x0{24}[0-9a-f]{40}$/.test(h) ? '0x' + h.slice(26) : null; };

function refuse(router, what) {
  throw new Error(`${ROUTER_NAMES[router]} answered with ${what}. Nothing was sent; choose another route.`);
}
// Lists inside a transaction can name the same bytes again and again, so long data costs far more to read than to send: an answer with
// a text beyond this is not read at all.
export const MAX_ANSWER_TEXT = 48000; // 24 KB of transaction data
const longText = (v) => (typeof v === 'string' ? v.length > MAX_ANSWER_TEXT : !!v && typeof v === 'object' && Object.values(v).some(longText));
async function getJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20000), credentials: 'omit' });
  let j = null;
  try { j = await res.json(); } catch {}
  if (longText(j)) throw new Error('This route answered with more data than a transfer needs. Nothing was sent; choose another route.');
  if (!res.ok || !j) {
    const m = j && (j.message || j.errorMessage || j.error);
    throw new Error(m ? String(m).slice(0, 160) : `HTTP ${res.status}`);
  }
  return j;
}

// ---- each router: ask (firm when a sender is given), check, and say it in the same shape ----
// { router, amountIn, amountOut, minOut, timeSec, extraNative, costUsd, inUsd, nativeUsdPerWei, plan, track }
//   plan (firm only): { chainId, approve: { token, spender, amount } | null, tx: { to, data, value } }

export async function relayQuote({ sp, from, to, amount, sender, recipient, usd, fetchImpl = fetch }) {
  const f = sp.assets[from];
  const t = sp.assets[to];
  const [fc, fcur] = f.relay;
  const [tc, tcur] = t.relay;
  const user = sender || PLACEHOLDER;
  const rcpt = recipient || (t.chainId ? user : t.sample);
  const j = await getJson(fetchImpl, `${sp.relay.api}/quote`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user, recipient: rcpt, originChainId: fc, destinationChainId: tc, originCurrency: fcur, destinationCurrency: tcur, amount: String(amount), tradeType: 'EXACT_INPUT', appFees: [{ recipient: sp.feeRecipient, fee: String(sp.feeBps) }] }),
  });
  const d = j.details || {};
  const ci = d.currencyIn || {};
  const co = d.currencyOut || {};
  if (!ci.currency || Number(ci.currency.chainId) !== fc || !same(ci.currency.address, fcur) || String(ci.amount) !== String(amount)) refuse('relay', 'another asset or amount to pay');
  if (!co.currency || Number(co.currency.chainId) !== tc || !same(co.currency.address, tcur)) refuse('relay', 'another asset to deliver');
  if (!same(d.recipient, rcpt)) refuse('relay', 'another recipient');
  const out = { router: 'relay', amountIn: String(amount), amountOut: String(co.amount), minOut: String(co.minimumAmount || co.amount), timeSec: num(d.timeEstimate), extraNative: '0', inUsd: num(ci.amountUsd), costUsd: num(ci.amountUsd) != null && num(co.amountUsd) != null ? num(ci.amountUsd) - num(co.amountUsd) : null, nativeUsdPerWei: null, plan: null, track: {} };
  const gas = j.fees && j.fees.gas;
  if (gas && num(gas.amountUsd) && big(gas.amount) > 0n && gas.currency && Number(gas.currency.chainId) === fc) out.nativeUsdPerWei = num(gas.amountUsd) / Number(gas.amount);
  if (!/^\d+$/.test(out.amountOut) || big(out.amountOut) <= 0n) refuse('relay', 'no amount to deliver');
  if (!sender) return out;
  fair('relay', { sp, from, to, amount, minOut: out.minOut, usd });
  // the transactions: an approval (replaced by one for exactly the amount) and the deposit into Relay's depository
  let approve = null;
  let tx = null;
  for (const s of j.steps || []) {
    for (const it of s.items || []) {
      if (s.kind !== 'transaction' || !it.data) refuse('relay', `a step this page does not take (${s.id})`);
      if (Number(it.data.chainId) !== fc) refuse('relay', 'a transaction on another chain');
      if (s.id === 'approve') {
        let a;
        try { a = decodeFunctionData({ abi: ERC20, data: it.data.data }); } catch { refuse('relay', 'an approval this page cannot read'); }
        if (a.functionName !== 'approve' || !same(it.data.to, fcur) || !sp.relay.contracts.includes(lc(a.args[0]))) refuse('relay', 'an approval for another contract');
        approve = { token: lc(fcur), spender: lc(a.args[0]), amount: String(amount) };
      } else if (s.id === 'deposit') {
        if (tx) refuse('relay', 'more than one deposit');
        if (!sp.relay.contracts.includes(lc(it.data.to))) refuse('relay', 'a contract this page does not know');
        let c;
        try { c = decodeFunctionData({ abi: RELAY_DEPOSIT, data: it.data.data }); } catch { refuse('relay', 'a deposit this page cannot read'); }
        // (the id in the deposit is Relay's own deposit id, not the request id the status is asked by)
        if (!same(c.args[0], sender)) refuse('relay', 'another depositor');
        if (!/^0x[0-9a-f]{64}$/i.test(String(s.requestId || ''))) refuse('relay', 'no request id');
        const value = big(it.data.value);
        if (fcur === Z) {
          if (c.functionName !== 'depositNative' || value !== big(amount)) refuse('relay', 'another amount to pay');
        } else if (c.functionName !== 'depositErc20' || !same(c.args[1], fcur) || c.args[2] !== big(amount) || value !== 0n) refuse('relay', 'another token or amount to pay');
        tx = { to: lc(it.data.to), data: it.data.data, value: value.toString() };
        out.track = { requestId: s.requestId };
      } else refuse('relay', `a step this page does not take (${s.id})`);
    }
  }
  if (!tx) refuse('relay', 'no deposit');
  if (fcur !== Z && !approve) approve = { token: lc(fcur), spender: tx.to, amount: String(amount) };
  out.plan = { chainId: fc, approve, tx };
  return out;
}

export async function acrossQuote({ sp, from, to, amount, sender, recipient, usd, fetchImpl = fetch }) {
  const f = sp.assets[from];
  const t = sp.assets[to];
  const [fc, fcur] = f.across;
  const [tc, tcur] = t.across;
  const user = sender || PLACEHOLDER;
  const rcpt = recipient || user;
  const q = new URLSearchParams({ tradeType: 'exactInput', amount: String(amount), inputToken: fcur, originChainId: String(fc), outputToken: tcur, destinationChainId: String(tc), depositor: user, recipient: rcpt, appFee: String(sp.feeBps / 10000), appFeeRecipient: sp.feeRecipient });
  const j = await getJson(fetchImpl, `${sp.across.api}/swap/approval?${q}`);
  const it = j.inputToken || {};
  const ot = j.outputToken || {};
  if (Number(it.chainId) !== fc || !same(it.address, fcur) || String(j.inputAmount) !== String(amount)) refuse('across', 'another asset or amount to pay');
  if (Number(ot.chainId) !== tc || !same(ot.address, tcur)) refuse('across', 'another asset to deliver');
  const fee = j.fees && j.fees.total;
  const out = { router: 'across', amountIn: String(amount), amountOut: String(j.expectedOutputAmount), minOut: String(j.minOutputAmount || j.expectedOutputAmount), timeSec: num(j.expectedFillTime), extraNative: '0', inUsd: null, costUsd: fee ? num(fee.amountUsd) : null, nativeUsdPerWei: null, plan: null, track: {} };
  if (fee && fee.pct && out.costUsd != null && Number(fee.pct) > 0) out.inUsd = out.costUsd / (Number(fee.pct) / 1e18);
  if (!/^\d+$/.test(out.amountOut) || big(out.amountOut) <= 0n) refuse('across', 'no amount to deliver');
  if (!sender) return out;
  fair('across', { sp, from, to, amount, minOut: out.minOut, usd });
  const s = j.swapTx || {};
  const allowed = (sp.across.contracts[fc] || []);
  if (Number(s.chainId) !== fc) refuse('across', 'a transaction on another chain');
  if (!allowed.includes(lc(s.to))) refuse('across', 'a contract this page does not know');
  const value = big(s.value);
  if (fcur === Z ? value !== big(amount) : value !== 0n) refuse('across', 'another amount to pay');
  if (!carries(s.data, sender) || !carries(s.data, rcpt)) refuse('across', 'a transaction without your address or the recipient');
  let dep = null;
  try { dep = decodeFunctionData({ abi: ACROSS_DEPOSIT, data: s.data }); } catch {}
  if (!dep) refuse('across', 'a transaction this page cannot read');
  const a = dep.args;
  let d;
  if (dep.functionName === 'swapAndBridge') {
    // a swap on the origin chain first: the user's asset and amount go in, nothing is paid to anyone on the way
    const w = a[0];
    d = w.depositData;
    if (!(lc(w.swapToken) === lc(fcur) || (fcur === Z && value === big(amount))) || w.swapTokenAmount !== big(amount)) refuse('across', 'a swap of another asset or amount');
    if (w.submissionFees.amount !== 0n || w.minExpectedInputTokenAmount <= 0n || !allowed.includes(lc(w.spokePool))) refuse('across', 'a swap with a fee or a pool this page does not accept');
    const mid = middleOf(fc, d.inputToken);
    worthIt('across', { sp, from, to, amount, minOut: out.minOut, mid, midAmount: w.minExpectedInputTokenAmount, usd });
    // Across carries one asset: what the swap gives at least has to cover what the deposit promises on the other side
    const endToken = word(d.outputToken);
    if (!endToken) refuse('across', 'a deposit that delivers another asset');
    const end = middleOf(tc, endToken);
    if (!end || end[0] !== mid[0] || units(w.minExpectedInputTokenAmount, mid[1]) < units(d.outputAmount, end[1])) refuse('across', 'a swap that gives less than the deposit promises');
    d = { payer: lc(d.depositor), recipient: d.recipient, outputToken: d.outputToken, outputAmount: d.outputAmount, chain: d.destinationChainId, message: d.message, into: big(amount) };
  } else if (dep.functionName === 'depositNative') {
    if (!allowed.includes(lc(a[0]))) refuse('across', 'a deposit into a pool this page does not know');
    d = { payer: lc(a[1]), recipient: a[2], outputToken: a[5], outputAmount: a[6], chain: a[7], message: a[12], into: a[4] };
  } else {
    if (word(a[2]) !== lc(fcur)) refuse('across', 'a deposit of another asset');
    d = { payer: word(a[0]), recipient: a[1], outputToken: a[3], outputAmount: a[5], chain: a[6], message: a[11], into: a[4] };
  }
  if (d.payer !== lc(sender) || d.into !== big(amount) || d.chain !== BigInt(tc)) refuse('across', 'a deposit for another chain, payer or amount');
  acrossDelivery({ d, tc, tcur, rcpt, minOut: out.minOut, feeRecipient: sp.feeRecipient, feeBps: sp.feeBps });
  for (const a of j.approvalTxns || []) {
    let d;
    try { d = decodeFunctionData({ abi: ERC20, data: a.data }); } catch { refuse('across', 'an approval this page cannot read'); }
    if (d.functionName !== 'approve' || !same(a.to, fcur) || !same(d.args[0], s.to)) refuse('across', 'an approval for another contract');
  }
  out.plan = { chainId: fc, approve: fcur === Z ? null : { token: lc(fcur), spender: lc(s.to), amount: String(amount) }, tx: { to: lc(s.to), data: s.data, value: value.toString() } };
  return out;
}

// What the deposit delivers on the destination chain, and to whom. The recipient is the user's address, or Across's
// MulticallHandler with instructions that pay OysBio's fee, may unwrap the delivered coin, and hand the rest to the
// recipient. A swap on the destination chain (which hands the asset to a router first) is refused: another route can
// carry that pair.
function acrossDelivery({ d, tc, tcur, rcpt, minOut, feeRecipient, feeBps }) {
  const outTok = word(d.outputToken);
  const want = tcur === Z ? WRAPPED_NATIVE[tc] : lc(tcur);
  if (!want || outTok !== want) refuse('across', 'a deposit that delivers another asset');
  if (d.outputAmount < big(minOut)) refuse('across', 'less than the amount shown');
  const to = word(d.recipient);
  if (!to) refuse('across', 'a deposit to another recipient');
  if (!d.message || d.message === '0x') {
    if (to !== lc(rcpt)) refuse('across', 'a deposit to another recipient');
    return;
  }
  const handler = ACROSS_HANDLERS[tc] || ACROSS_HANDLERS.default;
  if (to !== handler) refuse('across', 'a deposit to another recipient');
  let ins;
  try { [ins] = decodeAbiParameters(ACROSS_INSTRUCTIONS, d.message); } catch { refuse('across', 'instructions this page cannot read'); }
  if (![Z, lc(rcpt)].includes(lc(ins.fallbackRecipient))) refuse('across', 'instructions with another fallback recipient');
  // OysBio's fee, with a margin for rounding; anything above it is not a fee
  const cap = (d.outputAmount * BigInt(feeBps + 50)) / 10000n;
  const fee = lc(feeRecipient);
  // what the handler still holds, in the order of the calls: the delivered asset, and the coin once it is unwrapped. The handler
  // is a public contract: what is left there after the last call can be taken by anybody.
  const holds = { asset: true, coin: false };
  // every payment to the fee address together, not each on its own, stays within the cap
  let feePaid = 0n;
  const payFee = (v) => { feePaid += v; if (feePaid > cap) refuse('across', 'a fee above OysBio\'s'); };
  for (const c of ins.calls) {
    const target = lc(c.target);
    let x = null;
    if (target === handler) {
      try { x = decodeFunctionData({ abi: ACROSS_HANDLER_CALLS, data: c.callData }); } catch { refuse('across', 'instructions this page cannot read'); }
      if (c.value !== 0n) refuse('across', 'instructions that move coins elsewhere');
      if (x.functionName === 'drainLeftoverTokens') {
        if (lc(x.args[1]) !== lc(rcpt)) refuse('across', 'instructions that hand the asset to someone else');
        if (lc(x.args[0]) === outTok) holds.asset = false;
        if (lc(x.args[0]) === Z) holds.coin = false;
      } else {
        let inner = null;
        try { inner = decodeFunctionData({ abi: TOKEN_CALLS, data: x.args[1] }); } catch {}
        if (lc(x.args[0]) !== outTok || !inner || inner.functionName !== 'withdraw' || x.args[2] !== 0n) refuse('across', 'instructions with a call this page does not accept');
        // the amount to unwrap: written in the call, or replaced by the whole balance of the delivered asset, nothing else
        const whole = x.args[3].length === 1 && lc(x.args[3][0].token) === outTok && x.args[3][0].offset === 4n;
        if (x.args[3].length && !whole) refuse('across', 'instructions with a call this page does not accept');
        holds.coin = true;
        if (whole) holds.asset = false;
      }
    } else if (target === outTok) {
      try { x = decodeFunctionData({ abi: TOKEN_CALLS, data: c.callData }); } catch { refuse('across', 'instructions this page cannot read'); }
      if (x.functionName !== 'transfer' || c.value !== 0n) refuse('across', 'instructions with a call this page does not accept');
      if (lc(x.args[0]) === fee) payFee(x.args[1]); else if (lc(x.args[0]) !== lc(rcpt)) refuse('across', 'instructions that hand the asset to someone else');
    } else if (c.value > 0n) {
      if (target !== fee || (c.callData && c.callData !== '0x')) refuse('across', 'instructions that move coins elsewhere');
      payFee(c.value);
    }
    // any other call carries no value and is not to the delivered asset: it cannot move what the handler holds
  }
  if (holds.asset || holds.coin) refuse('across', 'instructions that never hand the asset to the recipient');
}

// deBridge's order, read in full: given asset and amount, taken asset, chain and at least the amount shown, the
// recipient (who may also cancel on the destination), no external call, no permit, and OysBio's affiliate fee only.
function dlnOrder({ data, sender, recipient, fcur, tc, tcur, amount, minOut, feeRecipient, feeBps }) {
  let dec = null;
  try { dec = decodeFunctionData({ abi: DLN_ORDER, data }); } catch {}
  if (!dec) refuse('debridge', 'a transaction this page cannot read');
  const [o, , aff, , permit] = dec.args;
  const bytesOf = (a) => { const h = addressHex(a); return h ? '0x' + h : null; };
  if (lc(o.giveTokenAddress) !== lc(fcur) || o.giveAmount !== big(amount)) refuse('debridge', 'an order for another asset or amount');
  if (o.takeChainId !== BigInt(tc) || lc(o.takeTokenAddress) !== bytesOf(tcur) || o.takeAmount < big(minOut)) refuse('debridge', 'an order for another asset, chain or less than the amount shown');
  const rcpt = bytesOf(recipient);
  if (!rcpt || lc(o.receiverDst) !== rcpt || lc(o.orderAuthorityAddressDst) !== rcpt) refuse('debridge', 'an order for another recipient');
  if (lc(o.givePatchAuthoritySrc) !== lc(sender) || ![ '0x', lc(sender)].includes(lc(o.allowedCancelBeneficiarySrc))) refuse('debridge', 'an order someone else can change or cancel');
  if (o.externalCall !== '0x' || permit !== '0x') refuse('debridge', 'an order with a call this page does not accept');
  if (aff && aff !== '0x') {
    const h = lc(aff).slice(2);
    const who = '0x' + h.slice(0, 40);
    const fee = h.length === 104 ? BigInt('0x' + h.slice(40)) : -1n;
    if (who !== lc(feeRecipient) || fee < 0n || fee > (big(amount) * BigInt(feeBps)) / 10000n + 1n) refuse('debridge', 'a fee to someone else or above OysBio\'s');
  }
}

export async function debridgeQuote({ sp, from, to, amount, sender, recipient, usd, fetchImpl = fetch }) {
  const f = sp.assets[from];
  const t = sp.assets[to];
  const [fc, fcur] = f.debridge;
  const [tc, tcur] = t.debridge;
  const q = new URLSearchParams({ srcChainId: String(fc), srcChainTokenIn: fcur, srcChainTokenInAmount: String(amount), dstChainId: String(tc), dstChainTokenOut: tcur, dstChainTokenOutAmount: 'auto', affiliateFeePercent: String(sp.feeBps / 100), affiliateFeeRecipient: sp.feeRecipient, prependOperatingExpenses: 'false' });
  if (sender) {
    q.set('dstChainTokenOutRecipient', recipient);
    q.set('senderAddress', sender);
    q.set('srcChainOrderAuthorityAddress', sender);
    q.set('srcChainRefundAddress', sender);
    q.set('dstChainOrderAuthorityAddress', recipient);
  }
  const j = await getJson(fetchImpl, `${sp.debridge.api}/dln/order/${sender ? 'create-tx' : 'quote'}?${q}`);
  const e = j.estimation || {};
  const si = e.srcChainTokenIn || {};
  const so = e.dstChainTokenOut || {};
  if (Number(si.chainId) !== fc || !same(si.address, fcur) || String(si.amount) !== String(amount)) refuse('debridge', 'another asset or amount to pay');
  if (Number(so.chainId) !== tc || !same(so.address, tcur)) refuse('debridge', 'another asset to deliver');
  const fix = big(j.fixFee);
  if (fix < 0n) refuse('debridge', 'an unreadable protocol fee');
  // the fixed fee has a ceiling built into this page, per origin chain (pins.js maxFixFee)
  const maxFix = sp.debridge.maxFixFee && sp.debridge.maxFixFee[fc];
  if (maxFix == null || fix > big(maxFix)) refuse('debridge', 'a fixed protocol fee above what this page accepts');
  const inUsd = num(si.approximateUsdValue);
  const outUsd = num(so.approximateUsdValue);
  const out = {
    router: 'debridge', amountIn: String(amount), amountOut: String(so.amount), minOut: String(so.amount), timeSec: num(j.order && j.order.approximateFulfillmentDelay), extraNative: fix.toString(),
    inUsd, costUsd: inUsd != null && outUsd != null ? inUsd - outUsd : null, nativeUsdPerWei: fcur === Z && inUsd != null && big(amount) > 0n ? inUsd / Number(amount) : null, nativeCoin: middleOf(fc, Z)[0], plan: null, track: {},
  };
  if (!/^\d+$/.test(out.amountOut) || big(out.amountOut) <= 0n) refuse('debridge', 'no amount to deliver');
  if (!sender) return out;
  fair('debridge', { sp, from, to, amount, minOut: out.minOut, usd });
  const tx = j.tx || {};
  if (!sp.debridge.contracts.includes(lc(tx.to))) refuse('debridge', 'a contract this page does not know');
  const value = big(tx.value);
  if (value !== fix + (fcur === Z ? big(amount) : 0n)) refuse('debridge', 'another amount to pay');
  if (!carries(tx.data, sender) || !carries(tx.data, recipient)) refuse('debridge', 'a transaction without your address or the recipient');
  let fwd = null;
  try { fwd = decodeFunctionData({ abi: DLN_FORWARDER, data: tx.data }); } catch {}
  if (fwd) {
    // the user's asset and amount go into the swap; the order is placed with the swap's result in the DLN contract.
    // What the swap gives above the expected amount goes to the refund address deBridge names (its own, not the user's), so the
    // expected amount has to be worth what the user pays.
    const [tin, ain, permitIn, , , tout, expOut, , target, inner] = fwd.args;
    if (lc(tin) !== lc(fcur) || ain !== big(amount) || permitIn !== '0x') refuse('debridge', 'a swap of another asset or amount');
    if (lc(target) === lc(tx.to) || !sp.debridge.contracts.includes(lc(target))) refuse('debridge', 'an order in a contract this page does not know');
    worthIt('debridge', { sp, from, to, amount, minOut: out.minOut, mid: middleOf(fc, tout), midAmount: expOut, usd });
    dlnOrder({ data: inner, sender, recipient, fcur: tout, tc, tcur, amount: expOut.toString(), minOut: out.minOut, feeRecipient: sp.feeRecipient, feeBps: sp.feeBps });
  } else dlnOrder({ data: tx.data, sender, recipient, fcur, tc, tcur, amount, minOut: out.minOut, feeRecipient: sp.feeRecipient, feeBps: sp.feeBps });
  if (!/^0x[0-9a-f]{64}$/i.test(String(j.orderId || ''))) refuse('debridge', 'no order id');
  out.plan = { chainId: fc, approve: fcur === Z ? null : { token: lc(fcur), spender: lc(tx.to), amount: String(amount) }, tx: { to: lc(tx.to), data: tx.data, value: value.toString() } };
  out.track = { orderId: j.orderId };
  return out;
}

/** Intents' estimate (from the OysBio server), in the same shape. */
export function fromIntents(e) {
  const inUsd = num(e.amountInUsd);
  const outUsd = num(e.amountOutUsd);
  return { router: 'intents', amountIn: String(e.amountIn), amountOut: String(e.amountOut), minOut: String(e.minAmountOut), timeSec: num(e.timeEstimate), extraNative: '0', inUsd, costUsd: inUsd != null && outUsd != null ? inUsd - outUsd : null, nativeUsdPerWei: null, plan: null, track: {} };
}

export const QUOTE = { relay: relayQuote, across: acrossQuote, debridge: debridgeQuote };

/**
 * Every route side by side: the cost in dollars (with deBridge's fixed fee in the coin of the origin chain, priced
 * from another router's answer), the share of the value it costs, and the labels "Best price" and "Fastest".
 */
export function rank(routes, maxLossBps = 500, { usd } = {}) {
  const ok = routes.filter((r) => !r.error);
  const quoted = ok.map((r) => r.nativeUsdPerWei).find((v) => v != null) ?? null;
  const inUsd = ok.map((r) => r.inUsd).find((v) => v != null && v > 0) ?? null;
  for (const r of ok) {
    const extra = big(r.extraNative);
    // another router's coin price first, else this site's price of the origin chain's coin (18 decimals)
    const perWei = quoted ?? (r.nativeCoin && usd && usd[r.nativeCoin] > 0 ? usd[r.nativeCoin] / 1e18 : null);
    r.extraUsd = extra > 0n ? (perWei != null ? Number(extra) * perWei : null) : 0;
    // a fixed fee in the coin that cannot be priced now is not offered (it could be any share)
    if (r.extraUsd === null) { r.error = 'its fixed protocol fee cannot be priced right now'; r.tooCostly = false; r.totalUsd = null; r.costPct = null; continue; }
    r.totalUsd = r.costUsd != null && r.extraUsd != null ? r.costUsd + r.extraUsd : null;
    const base = r.inUsd || inUsd;
    r.costPct = r.totalUsd != null && base ? r.totalUsd / base : null;
    r.tooCostly = r.costPct != null && r.costPct > maxLossBps / 10000;
  }
  const usable = ok.filter((r) => !r.error && !r.tooCostly);
  const byCost = usable.filter((r) => r.totalUsd != null).sort((a, b) => a.totalUsd - b.totalUsd);
  // without prices: the most delivered, but not a route whose fixed fee in the coin could not be priced
  const best = byCost[0] || [...usable].filter((r) => r.extraUsd !== null).sort((a, b) => (big(b.amountOut) > big(a.amountOut) ? 1 : -1))[0];
  const fast = usable.filter((r) => r.timeSec != null).sort((a, b) => a.timeSec - b.timeSec)[0];
  for (const r of ok) { r.best = r === best; r.fastest = !!fast && r === fast && usable.length > 1; }
  // cheapest first, then those without a price, then the ones that cost too much, then those with no route
  const order = (r) => (r.error ? 3 : r.tooCostly ? 2 : r.totalUsd == null ? 1 : 0);
  return [...routes].sort((a, b) => order(a) - order(b) || (a.totalUsd ?? 0) - (b.totalUsd ?? 0));
}

export const approveData = (spender, amount) => encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [spender, BigInt(amount)] });
export const allowanceData = (owner, spender) => encodeFunctionData({ abi: ERC20, functionName: 'allowance', args: [owner, spender] });

// ---- following a transfer ----
export const S_TERMINAL = ['done', 'refunded', 'failed'];
/** { state: 'run' | 'done' | 'refunded' | 'failed', label, outTx } for a transfer sent through Relay, Across or deBridge. */
export async function routeStatus(job, sp, fetchImpl = fetch) {
  if (job.router === 'relay') {
    const j = await getJson(fetchImpl, `${sp.relay.api}/intents/status/v3?requestId=${encodeURIComponent(job.track.requestId)}`);
    const s = String(j.status || '');
    const outTx = Array.isArray(j.txHashes) && j.txHashes.length ? String(j.txHashes[j.txHashes.length - 1]) : null;
    if (s === 'success') return { state: 'done', label: 'Delivered', outTx };
    if (/refund/.test(s)) return { state: 'refunded', label: 'Refunded', outTx: null };
    if (s === 'failure') return { state: 'failed', label: 'Failed', outTx: null };
    return { state: 'run', label: s === 'waiting' ? 'Waiting for your payment' : s === 'delayed' ? 'Delayed' : 'On its way', outTx: null };
  }
  if (job.router === 'across') {
    let j;
    try {
      j = await getJson(fetchImpl, `${sp.across.api}/deposit/status?originChainId=${job.chainId}&depositTxnRef=${job.hash}`);
    } catch {
      return { state: 'run', label: 'On its way', outTx: null };
    }
    const s = String(j.status || '');
    if (s === 'filled') return { state: 'done', label: 'Delivered', outTx: j.fillTxnRef || j.fillTx || null };
    if (s === 'refunded') return { state: 'refunded', label: 'Refunded', outTx: null };
    if (s === 'expired') return { state: 'run', label: 'Expired: the refund is on its way', outTx: null };
    return { state: 'run', label: 'On its way', outTx: null };
  }
  if (job.router === 'debridge') {
    let j;
    try {
      j = await getJson(fetchImpl, `${sp.debridge.api}/dln/order/${job.track.orderId}/status`);
    } catch {
      return { state: 'run', label: 'On its way', outTx: null };
    }
    const s = String(j.status || '');
    if (['Fulfilled', 'SentUnlock', 'ClaimedUnlock'].includes(s)) return { state: 'done', label: 'Delivered', outTx: null };
    if (/Cancel/.test(s)) return { state: 'refunded', label: 'Cancelled and paid back', outTx: null };
    return { state: 'run', label: 'On its way', outTx: null };
  }
  return { state: 'run', label: '', outTx: null };
}
/** Where the user can follow a transfer on the router's own site. */
export function trackUrl(job) {
  if (job.router === 'relay' && job.track && job.track.requestId) return `https://relay.link/transaction/${job.track.requestId}`;
  if (job.router === 'debridge' && job.track && job.track.orderId) return `https://app.debridge.finance/order?orderId=${job.track.orderId}`;
  if (job.router === 'across' && job.hash) return `https://app.across.to/transactions?search=${job.hash}`;
  return null;
}
