// OysBio Intents from the page: the 1Click-style API (quotes, status) and an independent check of every deposit
// address the server gives. The address is recomputed here from the quote terms (CREATE2 of the factory, with the
// deposit account's creation code built into this page), so a server cannot hand the page an address bound to other
// terms: whatever reaches it can only go where the terms say, or back to the refund address.
import { encodeAbiParameters, keccak256, getContractAddress, concatHex, getAddress, pad } from 'viem';
import { api, post } from './api.js';
import { ACCOUNT_CREATION_CODE, ROUTER_ACCOUNT_CREATION_CODE, ACCOUNT_CREATION_CODE_1, ROUTER_ACCOUNT_CREATION_CODE_1, REMOTE_ACCOUNT_CREATION_CODE } from './intents-account.js';
import { PINS, pinMismatch } from './pins.js';

export const ACTIONS = { pay: 0, bridge: 1, shield: 2 };
const ZERO = '0x0000000000000000000000000000000000000000';
const ZERO32 = '0x' + '0'.repeat(64);
const TERMS = [{
  type: 'tuple',
  components: [
    { name: 'tokenIn', type: 'address' }, { name: 'minAmountIn', type: 'uint256' }, { name: 'tokenOut', type: 'address' }, { name: 'minAmountOut', type: 'uint256' },
    { name: 'action', type: 'uint8' }, { name: 'to', type: 'address' }, { name: 'destination', type: 'uint32' }, { name: 'remoteRecipient', type: 'bytes32' },
    { name: 'precommitment', type: 'uint256' }, { name: 'refundTo', type: 'address' }, { name: 'deadline', type: 'uint256' }, { name: 'quoteId', type: 'bytes32' },
  ],
}];

// The server's API names the intents provider's leg of a route (info.remote, quote.remote) and each far chain's asset
// after the provider (wire fields, unchanged); the page reads them only through this mapping, as `intents`.
const WIRE_LEG = 'near';
const WIRE_ASSET = 'nearAsset';
export function fromWire(o) {
  const r = o && typeof o === 'object' ? o.remote : null;
  if (!r || typeof r !== 'object') return o;
  const out = { ...r };
  if (WIRE_LEG in out) {
    out.intents = out[WIRE_LEG];
    delete out[WIRE_LEG];
  }
  if (Array.isArray(r.chains)) {
    out.chains = r.chains.map((x) => {
      if (!x || typeof x !== 'object' || !(WIRE_ASSET in x)) return x;
      const y = { ...x, intentsAsset: x[WIRE_ASSET] };
      delete y[WIRE_ASSET];
      return y;
    });
  }
  return { ...o, remote: out };
}

export const loadIntents = () => api('/intents').then(fromWire);
export const requestQuote = (body) => post('/intents/quote', body).then(fromWire);
export const quoteStatus = (dep) => api(`/intents/status?depositAddress=${dep}`);
export const reportDeposit = (dep, txHash, chain) => post('/intents/deposit-tx', { depositAddress: dep, txHash, chain }).catch(() => null);

function typed(t) {
  return {
    tokenIn: getAddress(t.tokenIn), minAmountIn: BigInt(t.minAmountIn), tokenOut: getAddress(t.tokenOut), minAmountOut: BigInt(t.minAmountOut),
    action: Number(t.action), to: getAddress(t.to), destination: Number(t.destination), remoteRecipient: t.remoteRecipient,
    precommitment: BigInt(t.precommitment), refundTo: getAddress(t.refundTo), deadline: BigInt(t.deadline), quoteId: t.quoteId,
  };
}
export const termsHash = (t) => keccak256(encodeAbiParameters(TERMS, [typed(t)]));
/** The terms as contract call arguments (refund and ragequit of a deposit address). */
export const termsArgs = typed;

/**
 * The deposit address of these terms, computed here. Router mode (info.mode "router"): the account of
 * OysBioRouterDeposits, made with the router, its wrapped coin and the privacy pool; otherwise the account of
 * OysBioIntentDeposits, made with the OysBio Intents ledger and the privacy pool. `code`: the creation code of the account,
 * the one of today's contracts unless an earlier factory is meant.
 */
export function depositAddressOf(t, info, code = info.mode === 'router' ? ROUTER_ACCOUNT_CREATION_CODE : ACCOUNT_CREATION_CODE) {
  const h = termsHash(t);
  const router = info.mode === 'router';
  const args = router
    ? encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }], [getAddress(info.router), getAddress(info.wrappedNative), getAddress(info.privacy.entrypoint), getAddress(info.privacy.pool), h])
    : encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }], [getAddress(info.verifier), getAddress(info.privacy.entrypoint), getAddress(info.privacy.pool), h]);
  return getContractAddress({ opcode: 'CREATE2', from: getAddress(info.deposits), salt: h, bytecode: concatHex([code, args]) }).toLowerCase();
}

/**
 * True when `depositor` is the deposit address of these terms, under the contracts the API names now or under an
 * earlier deployment built into this page (pins[chainId].intentsLegacy, solver or router mode). An earlier deposit address is
 * still the depositor of what it shielded, so taking such a deposit back must keep working after a switch.
 */
export function isDepositAddressOf(t, info, depositor, pins = PINS) {
  const d = String(depositor || '').toLowerCase();
  if (depositAddressOf(t, info) === d) return true;
  const legacy = (pins[Number(info && info.chainId)] || {}).intentsLegacy || [];
  return legacy.some((l) => (l.mode === 'router'
    ? depositAddressOf(t, { ...info, mode: 'router', router: l.router, wrappedNative: l.wrappedNative, deposits: l.deposits }, ROUTER_ACCOUNT_CREATION_CODE_1)
    : depositAddressOf(t, { ...info, mode: 'solver', verifier: l.verifier, deposits: l.deposits }, ACCOUNT_CREATION_CODE_1)) === d);
}

/**
 * null when the contracts the Intents API names (mode, ledger or router and its wrapped coin, deposit factory, bridge
 * route, privacy pool) are the ones built into this page for its chain; otherwise the reason.
 */
export function intentsPinMismatch(info, pins = PINS) {
  const p = info && info.privacy ? info.privacy : {};
  const b = info && info.bridge ? info.bridge : {};
  const chainId = info && info.chainId;
  return pinMismatch(chainId, 'intents', {
    mode: (info && info.mode) || 'solver', verifier: info && info.verifier, deposits: info && info.deposits, router: info && info.router,
    wrappedNative: info && info.wrappedNative, route: b.route, destination: b.destination,
  }, pins) || pinMismatch(chainId, 'privacy', { entrypoint: p.entrypoint, pool: p.pool }, pins, ['entrypoint', 'pool']);
}

/**
 * Checks a quote before anything is sent to its deposit address: the address belongs to the terms, and the terms are
 * what the page asked for. Throws with a plain reason otherwise.
 * want: { tokenIn, tokenOut ('native' or address), action, amountIn, recipient, refundTo, precommitment, minOut }
 * pins: the contract addresses this page knows per chain (tests pass their own)
 */
export function checkQuote(q, info, want, pins = PINS) {
  const t = q.terms;
  const lc = (a) => String(a || '').toLowerCase();
  const tok = (k) => (k === 'native' ? ZERO : lc(k));
  // the ledger or router, factory, privacy pool and bridge route the address is computed from must be the ones built
  // into this page: the server that answers the quote does not get to name them
  const pin = intentsPinMismatch(info, pins);
  if (pin) throw new Error(`OysBio Intents: ${pin}. Nothing was sent.`);
  if (lc(q.deposits) && lc(q.deposits) !== lc(info.deposits)) throw new Error('The quote names another deposit factory. Nothing was sent.');
  if (depositAddressOf(t, info) !== lc(q.depositAddress)) throw new Error('The deposit address does not belong to the quote. Nothing was sent.');
  const fail = (what) => { throw new Error(`The quote does not match what you asked for (${what}). Nothing was sent.`); };
  if (lc(t.tokenIn) !== tok(want.tokenIn)) fail('token paid');
  if (lc(t.tokenOut) !== tok(want.tokenOut)) fail('token received');
  if (Number(t.action) !== ACTIONS[want.action]) fail('delivery');
  if (BigInt(t.minAmountIn) !== BigInt(want.amountIn)) fail('amount');
  if (lc(t.refundTo) !== lc(want.refundTo)) fail('refund address');
  if (want.action === 'pay' && lc(t.to) !== lc(want.recipient)) fail('recipient');
  if (want.action === 'bridge' && lc(t.remoteRecipient) !== lc(pad(want.recipient, { size: 32 }))) fail('recipient');
  if (want.action === 'bridge' && Number(t.destination) !== Number(info.bridge.destination)) fail('destination chain');
  if (want.action === 'shield' && BigInt(t.precommitment) !== BigInt(want.precommitment)) fail('private balance key');
  if (want.action !== 'pay' && lc(t.to) !== ZERO) fail('recipient');
  if (want.action !== 'bridge' && (Number(t.destination) !== 0 || t.remoteRecipient !== ZERO32)) fail('destination chain');
  if (want.minOut != null && BigInt(t.minAmountOut) < BigInt(want.minOut)) fail('minimum received');
  if (Number(t.deadline) * 1000 < Date.now() + 5 * 60 * 1000) fail('deadline too close');
  // the deadline is also when a deposit that cannot settle is refunded: a far one would hold the funds that long
  const ttl = Number.isInteger(info.quoteTtlSec) ? info.quoteTtlSec : 1800;
  if (Number(t.deadline) * 1000 > Date.now() + (ttl + 600) * 1000) fail('deadline too far');
  return true;
}

// ---- beyond Base: the remote deposit address on Base that sends the ETH on through the router (Across) ----
const REMOTE_TERMS = [{
  type: 'tuple',
  components: [
    { name: 'action', type: 'uint8' }, { name: 'minAmountIn', type: 'uint256' }, { name: 'destinationChainId', type: 'uint256' }, { name: 'recipient', type: 'address' },
    { name: 'outputToken', type: 'address' }, { name: 'minAmountOut', type: 'uint256' }, { name: 'refundTo', type: 'address' }, { name: 'deadline', type: 'uint256' }, { name: 'quoteId', type: 'bytes32' },
  ],
}];
const remoteTyped = (t) => ({
  action: Number(t.action), minAmountIn: BigInt(t.minAmountIn), destinationChainId: BigInt(t.destinationChainId), recipient: getAddress(t.recipient),
  outputToken: getAddress(t.outputToken), minAmountOut: BigInt(t.minAmountOut), refundTo: getAddress(t.refundTo), deadline: BigInt(t.deadline), quoteId: t.quoteId,
});
/**
 * The remote deposit address of these terms on Base (OysBioRemoteDeposits), computed here from the contracts built into
 * this page (pins[chainId].remote: the factory, the Across SpokePool, its wrapped ETH, the bridge route, OysBio's domain).
 */
export function remoteDepositAddressOf(t, r) {
  const h = keccak256(encodeAbiParameters(REMOTE_TERMS, [remoteTyped(t)]));
  const args = encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'bytes32' }],
    [getAddress(r.spokePool), getAddress(r.wrappedNative), getAddress(r.warp), Number(r.homeDomain), h],
  );
  return getContractAddress({ opcode: 'CREATE2', from: getAddress(r.deposits), salt: h, bytecode: concatHex([REMOTE_ACCOUNT_CREATION_CODE, args]) }).toLowerCase();
}

/**
 * null when the route beyond Base the Intents API names (factory, SpokePool, wrapped ETH, bridge route, chains) is the
 * one built into this page; otherwise the reason. Only the far chains are switched off by a mismatch.
 */
export function remotePinMismatch(info, pins = PINS) {
  info = fromWire(info);
  const r = info && info.remote;
  if (!r) return 'no route beyond the bridge';
  const want = pins[Number(info.chainId)] && pins[Number(info.chainId)].remote;
  if (!want) return 'this page has no route beyond the bridge for this chain';
  for (const k of ['deposits', 'spokePool', 'wrappedNative', 'warp']) if (String(r[k] || '').toLowerCase() !== want[k]) return `the ${k} the server named is not the one this page knows`;
  if (Number(r.homeDomain) !== Number(want.homeDomain) || Number(r.chainId) !== Number(want.chainId)) return 'the chain the server named is not the one this page knows';
  if (r.intents && (!want.intents || r.intents.api !== want.intents.api || r.intents.originAsset !== want.intents.originAsset)) return 'the router that the server named is not the one this page knows';
  for (const x of r.chains || []) {
    const id = x.id != null ? String(x.id) : String(x.chainId);
    const p = want.chains[id];
    if (!p) return `${x.name || id} is not a destination this page knows`;
    if (x.wrappedNative && String(x.wrappedNative).toLowerCase() !== p.wrappedNative) return `${x.name || id} is not a destination this page knows`;
    if (x.intentsAsset && x.intentsAsset !== p.intents) return `${x.name || id} is not a destination this page knows`;
  }
  return null;
}

/** The far destinations of the Intents API that this page knows (lib/pins.js), with how to check their addresses. */
export function knownDestinations(info, pins = PINS) {
  info = fromWire(info);
  const r = info && info.remote;
  const want = r && pins[Number(info.chainId)] && pins[Number(info.chainId)].remote;
  if (!r || !want || remotePinMismatch(info, pins)) return [];
  return (r.chains || []).map((x) => {
    const id = x.id != null ? String(x.id) : String(x.chainId);
    const p = want.chains[id];
    return { ...x, id, re: p.re ? new RegExp(p.re) : /^0x[0-9a-fA-F]{40}$/, evm: !p.re };
  });
}

/**
 * Checks the leg beyond Base of a bridge quote before anything is sent: the remote deposit address belongs to its
 * terms under the contracts built into this page, and the terms send the ETH through Across to the asked recipient on
 * the asked chain, in that chain's wrapped ETH (Across pays a wallet plain ETH), at no less than `minOut`, with refunds
 * to `refundTo` on Base. Then the OysBio side must bridge to exactly that remote deposit address (checkQuote).
 * want: { chainId, recipient, refundTo, amountIn (what the OysBio side bridges), minOut, tokenIn, tokenOut }
 */
export function checkRemoteQuote(q, info, want, pins = PINS) {
  const lc = (a) => String(a || '').toLowerCase();
  const fail = (what) => { throw new Error(`The quote does not match what you asked for (${what}). Nothing was sent.`); };
  const p = pins[Number(info.chainId)] && pins[Number(info.chainId)].remote;
  if (!p) throw new Error('This page has no route beyond the bridge for this chain. Nothing was sent.');
  const id = String(want.id != null ? want.id : want.chainId);
  const far = p.chains[id];
  if (!far) throw new Error(`This page does not know the destination ${id}. Nothing was sent.`);
  const r = fromWire(q).remote;
  if (!r || !r.terms) fail('no route to the chain you chose');
  if (lc(r.deposits) !== p.deposits) throw new Error('The quote names another deposit factory on Base. Nothing was sent.');
  if (remoteDepositAddressOf(r.terms, p) !== lc(r.depositAddress)) throw new Error('The deposit address on Base does not belong to the quote. Nothing was sent.');
  const t = r.terms;
  const refundTo = want.remoteRefundTo || want.refundTo;
  if (lc(t.refundTo) !== lc(refundTo)) fail('refund address');
  if (BigInt(t.minAmountIn) !== BigInt(want.amountIn)) fail('amount');
  if (Number(t.action) === 2) {
    // Intents: everything to its deposit address on Base; what happens next is in its quote, which the page asks
    // Intents itself about (verifyIntentsQuote) before anything is sent
    if (!far.intents || !p.intents || !r.intents) fail('router');
    if (BigInt(t.destinationChainId) !== 0n || lc(t.outputToken) !== ZERO || BigInt(t.minAmountOut) !== 0n) fail('delivery');
    if (lc(t.recipient) !== lc(r.intents.depositAddress) || !/^0x[0-9a-f]{40}$/.test(lc(t.recipient))) fail('deposit address of the router');
  } else {
    if (Number(t.action) !== 0 || !far.wrappedNative) fail('delivery');
    if (BigInt(t.destinationChainId) !== BigInt(id)) fail('destination chain');
    if (lc(t.recipient) !== lc(want.recipient)) fail('recipient');
    if (lc(t.outputToken) !== far.wrappedNative) fail('token received');
    if (BigInt(t.minAmountOut) < BigInt(want.minOut)) fail('minimum received');
  }
  const ttl = Number.isInteger(info.quoteTtlSec) ? info.quoteTtlSec : 1800;
  // the Base side stays open after the OysBio side (for the bridge delivery), but not for days
  if (Number(t.deadline) < Number(q.terms.deadline) + 600) fail('deadline on Base too close');
  if (Number(t.deadline) * 1000 > Date.now() + (ttl + 3 * 3600) * 1000) fail('deadline on Base too far');
  return checkQuote(q, info, { tokenIn: want.tokenIn, tokenOut: want.tokenOut, amountIn: want.amountIn, refundTo: want.refundTo, recipient: r.depositAddress, minOut: want.amountIn, action: 'bridge' }, pins);
}

/**
 * Does the leg beyond Base pay a deposit address? Then that address has to be confirmed (verifyIntentsQuote) before anything is sent. This
 * goes by the terms, which the deposit address is computed from, never by the name of the router that the server wrote beside them.
 */
export const paysDeposit = (q) => Number(q && q.remote && q.remote.terms && q.remote.terms.action) !== 0;

/**
 * The Intents leg of a quote, checked with Intents itself (not with the server that made the quote): its
 * deposit address must carry a quote for exactly this amount of ETH on Base, to this recipient, in the destination's
 * asset built into this page, paid back to this refund address on Base, open well past the deadline on Base, and
 * losing at most `maxLossBps` of the value on the way. Returns what the recipient gets and at least gets.
 */
export async function verifyIntentsQuote(q, info, want, { pins = PINS, fetchImpl = fetch, maxLossBps = 500 } = {}) {
  const fail = (what) => { throw new Error(`The router does not confirm the quote (${what}). Nothing was sent.`); };
  const p = pins[Number(info.chainId)] && pins[Number(info.chainId)].remote;
  const far = p && p.chains[String(want.id)];
  if (!p || !p.intents || !far || !far.intents) fail('no such route on this page');
  const leg = fromWire(q).remote;
  const dep = leg && leg.intents && leg.intents.depositAddress;
  const res = await fetchImpl(`${p.intents.api}/v0/status?depositAddress=${encodeURIComponent(dep)}`, { headers: { accept: 'application/json' } });
  if (!res.ok) fail(`answer ${res.status}`);
  const j = await res.json();
  const qr = (j.quoteResponse && j.quoteResponse.quoteRequest) || {};
  const qq = (j.quoteResponse && j.quoteResponse.quote) || {};
  const lc = (a) => String(a || '').toLowerCase();
  if (j.status !== 'PENDING_DEPOSIT') fail(`state ${j.status}`);
  if (lc(qq.depositAddress) !== lc(dep)) fail('deposit address');
  if (qr.originAsset !== p.intents.originAsset || qr.destinationAsset !== far.intents) fail('assets');
  if (qr.swapType !== 'EXACT_INPUT' || qr.depositType !== 'ORIGIN_CHAIN' || qr.refundType !== 'ORIGIN_CHAIN' || qr.recipientType !== 'DESTINATION_CHAIN') fail('kind of swap');
  if (String(qr.amount) !== String(want.amountIn) || String(qq.amountIn) !== String(want.amountIn)) fail('amount');
  const sameAddr = (a, b) => (/^0x/i.test(String(b)) ? lc(a) === lc(b) : String(a) === String(b));
  if (!sameAddr(qr.recipient, want.recipient)) fail('recipient');
  if (lc(qr.refundTo) !== lc(want.remoteRefundTo || want.refundTo)) fail('refund address');
  if (qr.virtualChainRecipient || qr.virtualChainRefundRecipient || (Array.isArray(qr.appFees) && qr.appFees.length)) fail('extra recipients or fees');
  const ends = Math.min(Date.parse(qr.deadline), Date.parse(qq.timeWhenInactive || qq.deadline));
  if (!(ends > Number(q.remote.terms.deadline) * 1000 + 10 * 60 * 1000)) fail('it ends too soon');
  const inUsd = Number(qq.amountInUsd);
  const outUsd = Number(qq.amountOutUsd);
  if (!(inUsd > 0) || !(outUsd >= 0) || (1 - outUsd / inUsd) * 10000 > maxLossBps) fail(`more than ${maxLossBps / 100}% lost on the way`);
  if (!/^\d+$/.test(String(qq.minAmountOut)) || BigInt(qq.minAmountOut) <= 0n) fail('minimum received');
  return { amountOut: String(qq.amountOut), minAmountOut: String(qq.minAmountOut), lossBps: Math.round((1 - outUsd / inUsd) * 10000) };
}

export const TERMINAL = ['SUCCESS', 'REFUNDED', 'FAILED', 'EXPIRED'];
// a quote that ended this way never deposited into the privacy pool, so its deposit index was not used
export const UNUSED = ['REFUNDED', 'FAILED', 'EXPIRED'];

/**
 * The first deposit index to try for a new "add" to the private balance: past every deposit found on the chain
 * (scannedNext) and past every index a quote still holds. A quote that ended without depositing gives its index back,
 * so unpaid quotes cannot push later deposits beyond the window a balance scan looks through.
 * jobs: the page's payments ({ kind, index, final, dep, txs }).
 */
export function firstFreeIndex(scannedNext, jobs) {
  const held = jobs
    .filter((j) => j && j.kind === 'add' && Number.isInteger(j.index) && !UNUSED.includes(j.final || '') && (j.dep || (j.txs && j.txs.deposit)))
    .map((j) => j.index + 1);
  return Math.max(scannedNext, ...held);
}
