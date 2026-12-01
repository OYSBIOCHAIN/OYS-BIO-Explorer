// The standard bridge between other chains: a smart router (since 30 November 2026), so that users compare the price,
// the fee and the speed themselves. For one transfer it asks
// several routers at once and lists, for each, what arrives, what it costs and how long it takes; the user picks one.
// None of them needs liquidity of OysBio's: their solvers or relayers deliver from their own funds. OysBio's 2% goes to
// the OysBio vault through each router's own fee field (Relay app fee, Across app fee, deBridge affiliate fee, NEAR
// Intents app fee).
//
//   Relay, Across, deBridge: asked straight from this page (their APIs allow it), so the OysBio server is not in the
//     way. The wallet sends one transaction on the origin chain (and, for a token, an approval of exactly the amount).
//     Before anything is signed the page checks the router's answer against what was asked: the assets and the amount,
//     that the transaction goes to one of the router's contracts built into this page (pins.js), that it carries the
//     sender and the recipient, and the value. A router that answered otherwise is refused.
//   NEAR Intents: through the OysBio server (its partner key stays there), without the confidential setting; the page
//     checks the signed quote as for the private bridge (xchain-client.js) and shows a deposit address.
import { decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { base58 } from '@scure/base';
import { PINS } from './pins.js';

export const ROUTER_NAMES = { relay: 'Relay', across: 'Across', debridge: 'deBridge', near: 'NEAR Intents' };
export const PLACEHOLDER = '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e';
const Z = '0x0000000000000000000000000000000000000000';
export const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)']);
const RELAY_DEPOSIT = parseAbi(['function depositNative(address depositor, bytes32 id)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)']);
// Across's two usual entry points, read in full when the answer uses them (audit 1 Dec 2026): the coin through the
// SpokePoolPeriphery, a token straight into the chain's SpokePool. Others (a swap before the bridge) keep the checks above.
const ACROSS_DEPOSIT = parseAbi([
  'function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  'function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
]);
const lc = (a) => String(a == null ? '' : a).toLowerCase();
const isEvm = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const same = (a, b) => (isEvm(a) || isEvm(b) ? lc(a) === lc(b) : String(a) === String(b));
const big = (v) => { try { return BigInt(v == null || v === '' ? 0 : v); } catch { return -1n; } };
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const standardPins = (chainId, pins = PINS) => (pins[Number(chainId)] && pins[Number(chainId)].xchain && pins[Number(chainId)].xchain.standard) || null;

/** The routers that can carry `from` -> `to`: known to the router on both sides; all but NEAR need an EVM origin. */
export function routersFor(sp, from, to, open) {
  const f = sp && sp.assets[from];
  const t = sp && sp.assets[to];
  if (!f || !t || from === to) return [];
  const out = ['relay', 'across', 'debridge'].filter((r) => open.includes(r) && f.chainId && f[r] && t[r]);
  if (open.includes('near')) out.push('near');
  return out;
}

/** The bytes of an address as they appear in a transaction (an EVM address, a Solana key, a TRON address). */
export function addressHex(a) {
  if (isEvm(a)) return a.slice(2).toLowerCase();
  try {
    const b = base58.decode(String(a));
    if (/^T/.test(a) && b.length === 25) return hex(b.slice(1, 21));
    if (b.length === 32) return hex(b);
  } catch {}
  return null;
}
const carries = (data, a) => { const h = addressHex(a); return !!h && lc(data).includes(h); };

function refuse(router, what) {
  throw new Error(`${ROUTER_NAMES[router]} answered with ${what}. Nothing was sent; choose another route.`);
}
async function getJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20000), credentials: 'omit' });
  let j = null;
  try { j = await res.json(); } catch {}
  if (!res.ok || !j) {
    const m = j && (j.message || j.errorMessage || j.error);
    throw new Error(m ? String(m).slice(0, 160) : `HTTP ${res.status}`);
  }
  return j;
}

// ---- each router: ask (firm when a sender is given), check, and say it in the same shape ----
// { router, amountIn, amountOut, minOut, timeSec, extraNative, costUsd, inUsd, nativeUsdPerWei, plan, track }
//   plan (firm only): { chainId, approve: { token, spender, amount } | null, tx: { to, data, value } }

export async function relayQuote({ sp, from, to, amount, sender, recipient, fetchImpl = fetch }) {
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

export async function acrossQuote({ sp, from, to, amount, sender, recipient, fetchImpl = fetch }) {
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
  const s = j.swapTx || {};
  const allowed = (sp.across.contracts[fc] || []);
  if (Number(s.chainId) !== fc) refuse('across', 'a transaction on another chain');
  if (!allowed.includes(lc(s.to))) refuse('across', 'a contract this page does not know');
  const value = big(s.value);
  if (fcur === Z ? value !== big(amount) : value !== 0n) refuse('across', 'another amount to pay');
  if (!carries(s.data, sender) || !carries(s.data, rcpt)) refuse('across', 'a transaction without your address or the recipient');
  let dep = null;
  try { dep = decodeFunctionData({ abi: ACROSS_DEPOSIT, data: s.data }); } catch {}
  if (dep) {
    const a = dep.args;
    const native = dep.functionName === 'depositNative';
    const payer = native ? lc(a[1]) : '0x' + lc(a[0]).slice(-40);
    const into = a[4];
    const chain = native ? a[7] : a[6];
    if (native && !allowed.includes(lc(a[0]))) refuse('across', 'a deposit into a pool this page does not know');
    if (payer !== lc(sender) || into !== big(amount) || chain !== BigInt(tc)) refuse('across', 'a deposit for another chain, payer or amount');
  }
  for (const a of j.approvalTxns || []) {
    let d;
    try { d = decodeFunctionData({ abi: ERC20, data: a.data }); } catch { refuse('across', 'an approval this page cannot read'); }
    if (d.functionName !== 'approve' || !same(a.to, fcur) || !same(d.args[0], s.to)) refuse('across', 'an approval for another contract');
  }
  out.plan = { chainId: fc, approve: fcur === Z ? null : { token: lc(fcur), spender: lc(s.to), amount: String(amount) }, tx: { to: lc(s.to), data: s.data, value: value.toString() } };
  return out;
}

export async function debridgeQuote({ sp, from, to, amount, sender, recipient, fetchImpl = fetch }) {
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
  const inUsd = num(si.approximateUsdValue);
  const outUsd = num(so.approximateUsdValue);
  const out = {
    router: 'debridge', amountIn: String(amount), amountOut: String(so.amount), minOut: String(so.amount), timeSec: num(j.order && j.order.approximateFulfillmentDelay), extraNative: fix.toString(),
    inUsd, costUsd: inUsd != null && outUsd != null ? inUsd - outUsd : null, nativeUsdPerWei: fcur === Z && inUsd != null && big(amount) > 0n ? inUsd / Number(amount) : null, plan: null, track: {},
  };
  if (!/^\d+$/.test(out.amountOut) || big(out.amountOut) <= 0n) refuse('debridge', 'no amount to deliver');
  if (!sender) return out;
  const tx = j.tx || {};
  if (!sp.debridge.contracts.includes(lc(tx.to))) refuse('debridge', 'a contract this page does not know');
  const value = big(tx.value);
  if (value !== fix + (fcur === Z ? big(amount) : 0n)) refuse('debridge', 'another amount to pay');
  if (!carries(tx.data, sender) || !carries(tx.data, recipient)) refuse('debridge', 'a transaction without your address or the recipient');
  if (!/^0x[0-9a-f]{64}$/i.test(String(j.orderId || ''))) refuse('debridge', 'no order id');
  out.plan = { chainId: fc, approve: fcur === Z ? null : { token: lc(fcur), spender: lc(tx.to), amount: String(amount) }, tx: { to: lc(tx.to), data: tx.data, value: value.toString() } };
  out.track = { orderId: j.orderId };
  return out;
}

/** NEAR Intents' estimate (from the OysBio server), in the same shape. */
export function fromNear(e) {
  const inUsd = num(e.amountInUsd);
  const outUsd = num(e.amountOutUsd);
  return { router: 'near', amountIn: String(e.amountIn), amountOut: String(e.amountOut), minOut: String(e.minAmountOut), timeSec: num(e.timeEstimate), extraNative: '0', inUsd, costUsd: inUsd != null && outUsd != null ? inUsd - outUsd : null, nativeUsdPerWei: null, plan: null, track: {} };
}

export const QUOTE = { relay: relayQuote, across: acrossQuote, debridge: debridgeQuote };

/**
 * Every route side by side: the cost in dollars (with deBridge's fixed fee in the coin of the origin chain, priced
 * from another router's answer), the share of the value it costs, and the labels "Best price" and "Fastest".
 */
export function rank(routes, maxLossBps = 500) {
  const ok = routes.filter((r) => !r.error);
  const perWei = ok.map((r) => r.nativeUsdPerWei).find((v) => v != null) ?? null;
  const inUsd = ok.map((r) => r.inUsd).find((v) => v != null && v > 0) ?? null;
  for (const r of ok) {
    const extra = big(r.extraNative);
    r.extraUsd = extra > 0n ? (perWei != null ? Number(extra) * perWei : null) : 0;
    r.totalUsd = r.costUsd != null && r.extraUsd != null ? r.costUsd + r.extraUsd : null;
    const base = r.inUsd || inUsd;
    r.costPct = r.totalUsd != null && base ? r.totalUsd / base : null;
    r.tooCostly = r.costPct != null && r.costPct > maxLossBps / 10000;
  }
  const usable = ok.filter((r) => !r.tooCostly);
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
