'use strict';
const { sharedKeyBudget } = require('./key-budget.js');
// OysBio Intents beyond the one chain the OysBio bridge connects to. The bridge links OysBio Chain with Base; for another
// destination a remote deposit address (contracts/src/intents/OysBioRemoteDeposits.sol, on Base) sends the ETH on through Across,
// whose relayers fill from their own funds:
//   private withdrawal -> OysBio deposit address -> OysBio bridge -> remote deposit address on Base -> Across -> the recipient on
//   another chain of the registry
// The remote deposit address can only do what its terms say (recipient, chain, token and the least the recipient gets are all in
// the terms); this server picks the relay parameters of a fresh Across quote and pays the gas on Base.
// The second router is Intents 1Click, whose solvers also fill from their own funds. It reaches chains Across does not (Bitcoin,
// Solana, TRON, ...); where both serve a chain the better quote wins. Its quote gives a deposit address on Base; the remote
// deposit address pays all of it there (PAY) and 1Click swaps and delivers it, or pays it back to the refund address on Base.
// Unlike Across, the least the recipient gets is held by 1Click's quote, not by a contract of ours: the page checks that quote
// with 1Click itself before anything is sent.
//
// Registry: chain/<network>/contracts.json "intents.remote":
//   { chainId, domain, name, deposits, spokePool, wrappedNative, warp, homeDomain, acrossApi,
//     chains: [{ chainId, name, spokePool, wrappedNative, explorer, walletRpc, rpc: [...] }],
//     near: { api, originAsset, slippageBps, maxFeeBps, destinations: [{ id, name, asset, symbol, decimals, txUrl,
//             addressRe, sample, chainId? }] } }
const { encodeFunctionData, decodeFunctionResult, decodeEventLog, parseAbi, keccak256, toEventSelector } = require('viem');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HASH = /^0x[0-9a-fA-F]{64}$/;
const RE_UINT = /^[0-9]{1,77}$/;
const ZERO = '0x0000000000000000000000000000000000000000';
const lc = (a) => String(a || '').toLowerCase();
const hexn = (n) => '0x' + BigInt(n).toString(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ACROSS = 0;
const WARP = 1;
const PAY = 2;
const NO_QUOTE = { outputAmount: 0n, exclusiveRelayer: ZERO, quoteTimestamp: 0, fillDeadline: 0, exclusivityDeadline: 0 };
// a Intents quote must stay usable this long after the remote deposit address's own deadline
const NEAR_MARGIN = 3600;
// the longest an Across deposit made by a remote deposit address may wait for its fill (the contract allows 3 hours)
const FILL_WINDOW = 3600;
// the remote deposit address on Base stays open this long after the OysBio quote's deadline (the bridge delivery to
// Base takes a minute or two after the OysBio side settles)
const EXIT_EXTRA = 3600;
const MAX_EXCLUSIVITY = 600;

const STRUCTS = [
  'struct RemoteTerms { uint8 action; uint256 minAmountIn; uint256 destinationChainId; address recipient; address outputToken; uint256 minAmountOut; address refundTo; uint256 deadline; bytes32 quoteId; }',
  'struct AcrossQuote { uint256 outputAmount; address exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityDeadline; }',
];
const DEPOSITS = parseAbi([
  ...STRUCTS,
  'function addressOf(RemoteTerms t) view returns (address)',
  'function execute(RemoteTerms t, AcrossQuote q) payable returns (address)',
  'function refund(RemoteTerms t) returns (address)',
]);
const ACCOUNT = parseAbi(['event Executed(bytes32 indexed termsHash, address indexed caller, uint256 amountIn, uint256 amountOut, bytes32 messageId)']);
const EXECUTED = toEventSelector('Executed(bytes32,address,uint256,uint256,bytes32)');
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);

/** The "remote" section of the registry's "intents", or null where it is missing or incomplete. */
function remoteConfig(r, homeChainId) {
  if (!r || !Number.isInteger(r.chainId)) return null;
  for (const k of ['deposits', 'spokePool', 'wrappedNative', 'warp']) if (!RE_ADDR.test(r[k] || '')) return null;
  const urls = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((u) => /^https:\/\/[^\s/]+/.test(String(u || '')) || /^http:\/\/127\.0\.0\.1:\d+/.test(String(u || '')));
  const chains = (Array.isArray(r.chains) ? r.chains : [])
    .filter((x) => x && Number.isInteger(x.chainId) && x.chainId !== r.chainId && RE_ADDR.test(x.spokePool || '') && RE_ADDR.test(x.wrappedNative || ''))
    .map((x) => ({
      chainId: x.chainId, name: String(x.name || `chain ${x.chainId}`), spokePool: lc(x.spokePool), wrappedNative: lc(x.wrappedNative),
      explorer: String(x.explorer || ''), walletRpc: String(x.walletRpc || urls(x.rpc)[0] || ''), rpc: urls(x.rpc), symbol: 'ETH',
    }));
  // Intents 1Click: its destinations, each one asset on one chain
  let near = null;
  const n = r.near;
  if (n && /^https?:\/\/[^\s/]+/.test(String(n.api || '')) && /^nep\d+:[\w.:-]+$/.test(String(n.originAsset || '')) && Array.isArray(n.destinations)) {
    const destinations = n.destinations
      .filter((d) => d && /^[a-z0-9-]{2,16}$/.test(String(d.id || '')) && /^(nep\d+|1cs_v\d+):[\w.:-]+$/.test(String(d.asset || '')) && Number.isInteger(d.decimals))
      .map((d) => {
        let re = null;
        try { re = new RegExp(String(d.addressRe || '^0x[0-9a-fA-F]{40}$')); } catch {}
        return {
          id: String(d.id), name: String(d.name || d.id), asset: String(d.asset), symbol: String(d.symbol || ''), decimals: d.decimals, txUrl: String(d.txUrl || ''),
          addressRe: re, addressHint: String(d.addressHint || ''), sample: String(d.sample || ''), chainId: Number.isInteger(d.chainId) ? d.chainId : null,
          evm: !d.addressRe || String(d.addressRe) === '^0x[0-9a-fA-F]{40}$', rpc: urls(d.rpc),
        };
      })
      .filter((d) => d.addressRe);
    if (destinations.length) {
      near = {
        api: String(n.api).replace(/\/+$/, ''), originAsset: String(n.originAsset), destinations,
        slippageBps: Number.isInteger(n.slippageBps) ? n.slippageBps : 100, maxFeeBps: Number.isInteger(n.maxFeeBps) ? n.maxFeeBps : 300,
      };
    }
  }
  if (!chains.length && !near) return null;
  // every destination beyond Base, by id: an EVM chain by its chain id, another chain by its 1Click name; a chain both
  // routers serve has both, and its quotes compete
  const dests = chains.map((x) => ({
    id: String(x.chainId), chainId: x.chainId, name: x.name, symbol: 'ETH', decimals: 18, evm: true, txUrl: x.explorer ? `${x.explorer.replace(/\/+$/, '')}/tx/` : '',
    explorer: x.explorer, rpc: x.rpc, across: x, near: near ? near.destinations.find((d) => d.chainId === x.chainId) || null : null,
  }));
  for (const d of near ? near.destinations : []) {
    if (d.chainId != null && dests.some((x) => x.chainId === d.chainId)) continue;
    dests.push({ id: d.chainId != null ? String(d.chainId) : d.id, chainId: d.chainId, name: d.name, symbol: d.symbol, decimals: d.decimals, evm: d.evm, txUrl: d.txUrl, explorer: '', rpc: d.rpc, across: null, near: d });
  }
  return {
    chainId: r.chainId, domain: Number.isInteger(r.domain) ? r.domain : r.chainId, name: String(r.name || 'Base'),
    deposits: lc(r.deposits), spokePool: lc(r.spokePool), wrappedNative: lc(r.wrappedNative), warp: lc(r.warp),
    homeDomain: Number.isInteger(r.homeDomain) ? r.homeDomain : Number(homeChainId),
    across: String(r.acrossApi || 'https://app.across.to/api').replace(/\/+$/, ''), chains, near, dests,
    // the most an Across fee may take of a transfer before a quote is refused (basis points)
    maxFeeBps: Number.isInteger(r.maxFeeBps) ? r.maxFeeBps : 100,
    // how long the remote deposit address stays open after the OysBio quote's deadline (shorter in tests only)
    extraSec: Number.isInteger(r.extraSec) && r.extraSec >= 0 ? r.extraSec : EXIT_EXTRA,
  };
}

function stringify(t) {
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
}
function parseTerms(json) {
  const t = typeof json === 'string' ? JSON.parse(json) : { ...json };
  for (const k of ['minAmountIn', 'destinationChainId', 'minAmountOut', 'deadline']) t[k] = BigInt(t[k]);
  t.action = Number(t.action);
  return t;
}

function createRemote({ solver, bridge, log, fetchImpl = fetch, nearKey = '', keyBudget = sharedKeyBudget(), maxGwei = 5 }) {
  // the highest price of gas (gwei, INTENTS_REMOTE_MAX_GWEI) this server pays on Base; above it nothing is signed and the
  // transfer is tried again in a later tick
  const MAX_FEE = BigInt(Math.round((Number.isFinite(maxGwei) && maxGwei > 0 ? maxGwei : 5) * 1e9));
  const rrpc = (method, params = []) => bridge.remoteRpc(method, params);
  async function rcall(to, abi, functionName, args = []) {
    const out = await rrpc('eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, 'latest']);
    return decodeFunctionResult({ abi, functionName, data: out });
  }
  // ETH and wrapped ETH at an address on Base (Across pays a contract in wrapped ETH; the deposit address unwraps it)
  async function held(r, address) {
    const [eth, weth] = await Promise.all([rrpc('eth_getBalance', [address, 'latest']), rcall(r.wrappedNative, ERC20, 'balanceOf', [address])]);
    return BigInt(eth) + BigInt(weth);
  }
  const addressOf = async (r, terms) => lc(await rcall(r.deposits, DEPOSITS, 'addressOf', [terms]));

  // ---- Across (app.across.to/api), read from this server ----
  async function across(r, path, params) {
    const url = `${r.across}/${path}?${new URLSearchParams(params)}`;
    const res = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'oysbio-explorer' }, signal: AbortSignal.timeout(10000) });
    let j = null;
    try { j = await res.json(); } catch {}
    if (!res.ok || !j || typeof j !== 'object') throw new Error(`Across: ${(j && (j.message || j.error)) || `HTTP ${res.status}`}`);
    return j;
  }
  const cache = new Map();
  /**
   * A fresh Across quote for `amount` of ETH from one chain to another ({ chainId, wrappedNative } each). Checked here:
   * whole numbers, an output not above the input, a fee within the registry's limit.
   */
  async function quote(r, from, to, amount, { cached = false } = {}) {
    const key = `${from.chainId}:${to.chainId}:${amount}`;
    const hit = cache.get(key);
    if (cached && hit && Date.now() - hit.at < 20000) return hit.q;
    const j = await across(r, 'suggested-fees', {
      originChainId: String(from.chainId), destinationChainId: String(to.chainId), inputToken: from.wrappedNative, outputToken: to.wrappedNative, amount: String(amount),
    });
    const fee = j.totalRelayFee && RE_UINT.test(String(j.totalRelayFee.total)) ? BigInt(j.totalRelayFee.total) : null;
    const out = RE_UINT.test(String(j.outputAmount || '')) ? BigInt(j.outputAmount) : fee != null && fee <= amount ? amount - fee : null;
    const ts = Number(j.timestamp);
    if (out == null || out > amount || !Number.isInteger(ts) || ts <= 0) throw new Error('Across gave no usable quote.');
    const lim = j.limits || {};
    let exclusive = RE_ADDR.test(String(j.exclusiveRelayer || '')) ? lc(j.exclusiveRelayer) : ZERO;
    let excl = Number(j.exclusivityDeadline || 0);
    // an absolute time (older answers) becomes the seconds from now; a long or odd one is dropped (anyone may fill)
    if (excl > 31536000) excl = Math.max(0, excl - Math.floor(Date.now() / 1000));
    if (exclusive === ZERO || !Number.isInteger(excl) || excl <= 0 || excl > MAX_EXCLUSIVITY) {
      exclusive = ZERO;
      excl = 0;
    }
    const q = {
      outputAmount: out, fee: amount - out, feeBps: amount > 0n ? Number(((amount - out) * 10000n) / amount) : 0,
      tooLow: !!j.isAmountTooLow, minDeposit: RE_UINT.test(String(lim.minDeposit || '')) ? BigInt(lim.minDeposit) : 0n,
      maxDeposit: RE_UINT.test(String(lim.maxDepositInstant || '')) ? BigInt(lim.maxDepositInstant) : null,
      exclusiveRelayer: exclusive, exclusivityDeadline: excl, quoteTimestamp: ts,
      fillDeadline: Number(j.fillDeadline) || ts + 7200, fillTimeSec: Number(j.estimatedFillTimeSec) || null,
      spokePool: RE_ADDR.test(String(j.spokePoolAddress || '')) ? lc(j.spokePoolAddress) : null,
    };
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), q });
    return q;
  }
  /** The state of the Across deposit made in transaction `hash` on Base: pending, filled, expired, refunded. */
  async function status(r, hash) {
    const j = await across(r, 'deposit/status', { depositTxHash: hash, originChainId: String(r.chainId) });
    return { status: String(j.status || 'pending'), fillTx: RE_HASH.test(String(j.fillTx || '')) ? lc(j.fillTx) : null, refundTx: RE_HASH.test(String(j.depositRefundTxHash || '')) ? lc(j.depositRefundTxHash) : null };
  }

  // Intents 1Click (1click.chaindefuser.com), read from this server
  // kind: 'estimate' (dry quote), 'quote' or 'status'; with the partner key the shared budget applies
  async function near(r, method, p, body, kind = 'status') {
    if (nearKey && !keyBudget.take(kind)) throw new Error('Intents: many requests right now, try again in a minute.');
    const headers = { accept: 'application/json', 'user-agent': 'oysbio-explorer', ...(body ? { 'content-type': 'application/json' } : {}), ...(nearKey ? { 'x-api-key': nearKey } : {}) };
    const res = await fetchImpl(`${r.near.api}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    let j = null;
    try { j = await res.json(); } catch {}
    if (!res.ok || !j || typeof j !== 'object') throw new Error(`Intents: ${(j && (j.message || j.error)) || `HTTP ${res.status}`}`);
    return j;
  }
  const nearCache = new Map();
  /**
   * A Intents quote: `amount` of ETH on Base (exactly that much) for the destination's asset, to `recipient`
   * there, paid back to `refundTo` on Base if it cannot be done. Checked here: the answer is for exactly what was asked,
   * in whole numbers, and (not dry) names a plain deposit address on Base, no memo. `deadline` in unix seconds.
   */
  async function nearQuote(r, d, amount, { recipient, refundTo, deadline, dry = false, cached = false }) {
    const key = `${d.id}:${amount}`;
    const hit = nearCache.get(key);
    if (dry && cached && hit && Date.now() - hit.at < 20000) return hit.q;
    const req = {
      dry: !!dry, swapType: 'EXACT_INPUT', slippageTolerance: r.near.slippageBps, originAsset: r.near.originAsset, depositType: 'ORIGIN_CHAIN',
      destinationAsset: d.asset, amount: String(amount), refundTo, refundType: 'ORIGIN_CHAIN', recipient, recipientType: 'DESTINATION_CHAIN',
      deadline: new Date(deadline * 1000).toISOString(),
    };
    const j = await near(r, 'POST', '/v0/quote', req, dry ? 'estimate' : 'quote');
    const q = j.quote || {};
    const qr = j.quoteRequest || {};
    for (const k of ['originAsset', 'destinationAsset', 'recipient', 'refundTo', 'swapType', 'depositType', 'recipientType', 'refundType']) {
      if (String(qr[k]) !== String(req[k])) throw new Error(`Intents answered for another ${k}.`);
    }
    if (String(qr.amount) !== req.amount || String(q.amountIn) !== req.amount) throw new Error('Intents answered for another amount.');
    if (!RE_UINT.test(String(q.amountOut || '')) || !RE_UINT.test(String(q.minAmountOut || '')) || BigInt(q.minAmountOut) > BigInt(q.amountOut)) throw new Error('Intents gave no usable quote.');
    const inUsd = Number(q.amountInUsd);
    const outUsd = Number(q.amountOutUsd);
    const out = {
      amountOut: BigInt(q.amountOut), minAmountOut: BigInt(q.minAmountOut), fillTimeSec: Number(q.timeEstimate) || null, correlationId: String(j.correlationId || ''),
      // the share of the value lost on the way (its fee, the destination chain's fee, the price), from 1Click's dollar values
      feeBps: inUsd > 0 && outUsd >= 0 ? Math.max(0, Math.round((1 - outUsd / inUsd) * 10000)) : null,
    };
    if (!dry) {
      if (!RE_ADDR.test(String(q.depositAddress || '')) || q.depositMemo) throw new Error('Intents gave no plain deposit address on Base.');
      out.depositAddress = lc(q.depositAddress);
      // the earlier of the deadline asked for (when its refund begins) and the time the deposit address goes inactive
      out.inactiveAt = Math.min(deadline, Math.floor(Date.parse(q.timeWhenInactive || q.deadline) / 1000));
      if (!Number.isFinite(out.inactiveAt)) throw new Error('Intents gave no deadline.');
    } else {
      if (nearCache.size > 500) nearCache.clear();
      nearCache.set(key, { at: Date.now(), q: out });
    }
    return out;
  }
  /** What 1Click says of a deposit address: its state, the transaction that delivered, what arrived, and its quote. */
  async function nearStatus(r, depositAddress) {
    const j = await near(r, 'GET', `/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`);
    const s = j.swapDetails || {};
    const dst = Array.isArray(s.destinationChainTxHashes) && s.destinationChainTxHashes[0] ? String(s.destinationChainTxHashes[0].hash || '') : '';
    return {
      status: String(j.status || ''), outTx: /^[\w:-]{8,128}$/.test(dst) ? dst : null, amountOut: RE_UINT.test(String(s.amountOut || '')) ? s.amountOut : null,
      refundReason: s.refundReason ? String(s.refundReason).slice(0, 200) : null,
    };
  }
  /** Tells 1Click the transaction that paid its deposit address (it is found without this too, a little later). */
  const nearSubmit = (r, txHash, depositAddress) => near(r, 'POST', '/v0/deposit/submit', { txHash, depositAddress }).catch(() => null);

  // the code at an address on another chain ('0x' for a wallet), or null where that chain cannot be read
  async function codeOn(chain, address) {
    for (const url of chain.rpc || []) {
      try {
        const res = await fetchImpl(url, {
          method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'oysbio-explorer' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [address, 'latest'] }), signal: AbortSignal.timeout(8000),
        });
        const j = await res.json();
        if (typeof j.result === 'string') return j.result;
      } catch {}
    }
    return null;
  }

  // ---- transactions on Base, signed by this server's keeper key ----
  // `mark` gets the hash before the transaction leaves. The wait for the receipt is short: the caller follows it in later ticks
  async function send(r, to, data, value = 0n, mark = null) {
    const [nonce, price, gas, tipHex] = await Promise.all([
      rrpc('eth_getTransactionCount', [solver.address, 'pending']),
      rrpc('eth_gasPrice'),
      rrpc('eth_estimateGas', [{ from: solver.address, to, data, ...(value ? { value: hexn(value) } : {}) }]),
      rrpc('eth_maxPriorityFeePerGas').catch(() => '0xf4240'),
    ]);
    if (BigInt(price) > MAX_FEE) throw new Error(`gas on ${r.name || 'Base'} costs ${BigInt(price)} wei now, above this server's limit of ${MAX_FEE}; it waits`);
    const asked = BigInt(tipHex) > 0n ? BigInt(tipHex) : 1_000_000n;
    const tip = BigInt(price) > 0n && asked > BigInt(price) ? BigInt(price) : asked; // never more tip than the whole price
    const most = BigInt(price) * 2n + tip;
    const ceil = MAX_FEE > BigInt(price) + tip ? MAX_FEE : BigInt(price) + tip;
    const raw = await solver.signTransaction({
      type: 'eip1559', chainId: r.chainId, nonce: Number(BigInt(nonce)), to, value, data,
      gas: (BigInt(gas) * 13n) / 10n + 50_000n, maxFeePerGas: most < ceil ? most : ceil, maxPriorityFeePerGas: tip,
    });
    const own = keccak256(raw);
    if (mark) mark(own);
    let hash = own;
    try {
      hash = (await rrpc('eth_sendRawTransaction', [raw])) || own;
    } catch (e) {
      // the answer was lost, or the node has it already: a transaction the node knows was sent
      if (!(await rrpc('eth_getTransactionByHash', [own]).catch(() => null))) throw e;
    }
    for (let i = 0; i < 8; i++) {
      const rc = await rrpc('eth_getTransactionReceipt', [hash]).catch(() => null);
      if (rc) return { hash, ok: rc.status === '0x1', logs: rc.logs || [] };
      await sleep(1500);
    }
    return { hash, ok: null, logs: [] };
  }
  const executedOf = (rc, account) => {
    for (const l of rc.logs) {
      if (lc(l.address) !== lc(account) || l.topics[0] !== EXECUTED) continue;
      try { return decodeEventLog({ abi: ACCOUNT, data: l.data, topics: l.topics }).args; } catch {}
    }
    return null;
  };
  /** Sends the deposit address's ETH into Across with the relay parameters of quote `a`. */
  function forwardAcross(r, terms, a, mark = null) {
    const now = Math.floor(Date.now() / 1000);
    const q = {
      outputAmount: a.outputAmount, exclusiveRelayer: a.exclusiveRelayer, quoteTimestamp: a.quoteTimestamp,
      // a short fill window: an unfilled deposit comes back to the refund address on Base sooner
      fillDeadline: Math.min(a.fillDeadline, now + FILL_WINDOW), exclusivityDeadline: a.exclusivityDeadline,
    };
    return send(r, r.deposits, encodeFunctionData({ abi: DEPOSITS, functionName: 'execute', args: [terms, q] }), 0n, mark);
  }
  const refund = (r, terms, mark = null) => send(r, r.deposits, encodeFunctionData({ abi: DEPOSITS, functionName: 'refund', args: [terms] }), 0n, mark);
  /** Pays all the deposit address's ETH to the one address of its terms (a Intents deposit address). */
  const forwardPay = (r, terms, mark = null) => send(r, r.deposits, encodeFunctionData({ abi: DEPOSITS, functionName: 'execute', args: [terms, NO_QUOTE] }), 0n, mark);

  return { rrpc, rcall, held, addressOf, quote, status, nearQuote, nearStatus, nearSubmit, codeOn, send, forwardAcross, forwardPay, refund, executedOf, log };
}

module.exports = { createRemote, remoteConfig, stringify, parseTerms, ACROSS, WARP, PAY, NEAR_MARGIN, EXIT_EXTRA, FILL_WINDOW, DEPOSITS };
