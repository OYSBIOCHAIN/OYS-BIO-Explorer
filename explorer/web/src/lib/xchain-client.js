// The private bridge between other chains (Intents), from the page: the explorer API asks the provider for quotes (with
// OysBio's partner key, which a confidential swap's state is only shown to) and passes on the provider's signed answer. The
// page checks that signature against the provider's own key (pinned in lib/pins.js) and then every signed field: the assets
// (pinned by their SHA-256, OYS-741), the amount, the recipient, the refund address, the deposit address and its deadline, and
// how much of the value is lost on the way. A server that changed the deposit address, the recipient or the amounts would be
// caught here, before anyone pays. (OysBio's fee and the confidential setting are not part of what is signed; a higher fee
// would show as a lower signed amount out, which the page bounds.)
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58 } from '@scure/base';
import { api, post } from './api.js';
import { PINS } from './pins.js';

export const loadXchain = () => api('/xchain');
// priv false: the standard bridge (no confidential setting at Intents)
export const estimateX = (from, to, amount, priv = true) => api(`/xchain/estimate?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&amount=${amount}${priv ? '' : '&private=0'}`);
export const requestXQuote = (body) => post('/xchain/quote', body);
export const xStatus = (depositAddress) => api(`/xchain/status?depositAddress=${encodeURIComponent(depositAddress)}`);
export const XTERMINAL = ['SUCCESS', 'REFUNDED', 'FAILED'];

/** true when `value` (text) is the one whose SHA-256 is `pin` (64 hex digits); a missing pin or value is never equal. */
export const pinned = (value, pin) => typeof value === 'string' && typeof pin === 'string' && pin.length === 64 && bytesToHex(sha256(utf8ToBytes(value))) === pin;

/** null when the API names the service, fee and assets built into this page; otherwise the reason. */
export function xchainPinMismatch(info, chainId, pins = PINS) {
  const p = pins[Number(chainId)] && pins[Number(chainId)].xchain;
  if (!p) return 'this page has no private bridge between chains for this network';
  if (!info || !info.enabled) return (info && info.reason) || 'not open';
  if (!pinned(info.api, p.apiHash) || info.confidentiality !== p.confidentiality || Number(info.feeBps) !== p.feeBps || String(info.feeRecipient).toLowerCase() !== p.feeRecipient) return 'the service or fee the server named is not the one this page knows';
  for (const a of info.assets || []) {
    if (!pinned(a.asset, p.assetHashes[a.id])) return `${a.chain} ${a.symbol} is not an asset this page knows`;
    if (a.token && (p.tokens || {})[a.id] !== String(a.token).toLowerCase()) return `the ${a.symbol} contract on ${a.chain} is not the one this page knows`;
  }
  return null;
}

// ---- 1Click's quote signature, as its SDK computes it (@defuse-protocol/one-click-sdk-typescript 0.1.26) ----
// json-stable-stringify: keys sorted, undefined members left out, no spaces
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stable(x))).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
}
const opt = (x) => (x ? x : undefined);
function signedFields(r) {
  const qr = r.quoteRequest || {};
  const q = r.quote || {};
  const req = {
    dry: qr.dry, swapType: qr.swapType, slippageTolerance: qr.slippageTolerance, originAsset: qr.originAsset, depositType: qr.depositType,
    destinationAsset: qr.destinationAsset, amount: qr.amount, refundTo: qr.refundTo, refundType: qr.refundType, recipient: qr.recipient,
    recipientType: qr.recipientType, deadline: qr.deadline, quoteWaitingTimeMs: opt(qr.quoteWaitingTimeMs), referral: opt(qr.referral),
    virtualChainRecipient: opt(qr.virtualChainRecipient), virtualChainRefundRecipient: opt(qr.virtualChainRefundRecipient), customRecipientMsg: opt(qr.customRecipientMsg),
  };
  const base = {
    amountIn: q.amountIn, amountInFormatted: q.amountInFormatted, amountInUsd: q.amountInUsd, minAmountIn: q.minAmountIn,
    amountOut: q.amountOut, amountOutFormatted: q.amountOutFormatted, amountOutUsd: q.amountOutUsd, minAmountOut: q.minAmountOut,
  };
  const quote = qr.dry ? base : {
    ...base, depositAddress: opt(q.depositAddress), depositMemo: opt(q.depositMemo), deadline: opt(q.deadline), timeWhenInactive: opt(q.timeWhenInactive),
    timeEstimate: opt(q.timeEstimate), refundFee: opt(q.refundFee), withdrawFee: opt(q.withdrawFee),
  };
  return { ...req, ...quote, timestamp: r.timestamp };
}
/** The text 1Click signs for a quote response: base58 of the sha256 of its signed fields, stably stringified. */
export const quoteHash = (r) => base58.encode(sha256(new TextEncoder().encode(stable(signedFields(r)))));
/** true when `r` ({ quoteRequest, quote, timestamp, signature }) carries 1Click's valid signature. */
export function quoteSigned(r, managerKey) {
  try {
    const hash = quoteHash(r);
    const sig = base58.decode(String(r.signature).replace(/^ed25519:/, ''));
    return ed25519.verify(sig, new TextEncoder().encode(hash), hexToBytes(managerKey));
  } catch {
    return false;
  }
}

/**
 * The signed 1Click quote `signed`, checked against what the user asked for (want: { from, to, amount, recipient,
 * refundTo }, asset ids and the amount in the smallest unit). Returns the deposit address and the amounts.
 */
export const MAX_SLIPPAGE_BPS = 300;
export function verifyXQuote(signed, chainId, want, { pins = PINS, maxLossBps = 500, maxSlippageBps = MAX_SLIPPAGE_BPS, now = Date.now() } = {}) {
  const fail = (what) => { throw new Error(`The router does not confirm this quote (${what}). Do not send anything.`); };
  const p = pins[Number(chainId)] && pins[Number(chainId)].xchain;
  if (!p) fail('no private bridge on this page');
  if (!signed || !quoteSigned(signed, p.managerKey)) fail('signature');
  const qr = signed.quoteRequest;
  const q = signed.quote;
  const lc = (a) => String(a || '').toLowerCase();
  const same = (a, b) => (/^0x[0-9a-f]{40}$/i.test(String(b)) ? lc(a) === lc(b) : String(a) === String(b));
  if (qr.dry !== false || !q.depositAddress) fail('no deposit address');
  if (q.depositMemo) fail('a memo is needed');
  if (!pinned(qr.originAsset, p.assetHashes[want.from]) || !pinned(qr.destinationAsset, p.assetHashes[want.to])) fail('assets');
  if (qr.swapType !== 'EXACT_INPUT' || qr.depositType !== 'ORIGIN_CHAIN' || qr.refundType !== 'ORIGIN_CHAIN' || qr.recipientType !== 'DESTINATION_CHAIN') fail('kind of swap');
  if (String(qr.amount) !== String(want.amount) || String(q.amountIn) !== String(want.amount)) fail('amount');
  if (!same(qr.recipient, want.recipient)) fail('recipient');
  if (!same(qr.refundTo, want.refundTo)) fail('refund address');
  if (qr.virtualChainRecipient || qr.virtualChainRefundRecipient || qr.customRecipientMsg) fail('extra recipients');
  const ends = Math.min(Date.parse(qr.deadline), Date.parse(q.timeWhenInactive || q.deadline));
  if (!(ends > now + 10 * 60 * 1000)) fail('it ends too soon');
  const inUsd = Number(q.amountInUsd);
  const outUsd = Number(q.amountOutUsd);
  const lossBps = inUsd > 0 && outUsd >= 0 ? Math.round((1 - outUsd / inUsd) * 10000) : null;
  if (lossBps == null || lossBps > maxLossBps) fail(`more than ${maxLossBps / 100}% lost on the way`);
  if (!/^\d+$/.test(String(q.minAmountOut)) || BigInt(q.minAmountOut) <= 0n) fail('minimum received');
  // BR7 (22 Dec 2026): the slippage the quote was asked with, and the minimum it then promises, are bounded here; a
  // server that asked for a wide slippage would let a solver fill far below the amount shown
  const slip = qr.slippageTolerance;
  if (typeof slip !== 'number' || !Number.isInteger(slip) || slip < 0 || slip > maxSlippageBps) fail(`a slippage above ${maxSlippageBps / 100}%`);
  if (!/^\d+$/.test(String(q.amountOut)) || BigInt(q.minAmountOut) > BigInt(q.amountOut)) fail('amount received');
  if (BigInt(q.minAmountOut) * 10000n < BigInt(q.amountOut) * BigInt(10000 - maxSlippageBps)) fail(`a minimum more than ${maxSlippageBps / 100}% below the amount shown`);
  return { depositAddress: q.depositAddress, amountOut: String(q.amountOut), minAmountOut: String(q.minAmountOut), lossBps, endsAt: ends };
}
