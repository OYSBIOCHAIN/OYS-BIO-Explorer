'use strict';
// The private bridge between other chains, through Intents 1Click (since 30 November 2026, with no liquidity of
// OysBio's; into and out of OysBio Chain comes later): from one chain to another (Base, Ethereum, Arbitrum, Robinhood Chain, Bitcoin,
// Solana, TRON, BNB Chain, Dogecoin), never into or out of OysBio Chain for now. 1Click's solvers fill from their own
// funds (no liquidity of OysBio's). Every quote is a confidential swap ("deposits and withdrawals cannot be tracked to
// each other", Intents docs) and carries OysBio's fee as a 1Click app fee to the OysBio vault.
//
// The user pays the deposit address of a quote on the origin chain (from any wallet or exchange); 1Click delivers to
// the recipient on the destination chain, or pays everything back to the refund address on the origin chain. This
// server only asks 1Click for quotes (with OysBio's partner key, which stays here) and passes on their state; it never
// holds funds. The page checks every quote with 1Click itself before it shows the deposit address
// (web/src/lib/xchain-client.js), so a server that lied about a quote would be caught.
//
// The standard bridge (since 30 November 2026, so that users compare the price, the fee and the speed themselves): the
// page compares routers itself (Relay, Across and deBridge are
// asked straight from the browser, web/src/lib/smart-bridge.js) and Intents through this server, then without the
// confidential setting. The registry's "standard" switch turns that mode, or single routers, off.
//
// Registry: chain/<network>/contracts.json "xchain":
//   { status, router, api, confidentiality, feeBps, feeRecipient, slippageBps, maxLossBps, quoteTtlSec,
//     assets: [{ id, chain, symbol, decimals, asset, evm, chainId?, token?, addressRe, addressHint, sample, txUrl }],
//     standard: { status: 'live', routers: ['relay', 'across', 'debridge', 'near'] } }
const { sharedKeyBudget } = require('./key-budget.js');
const { soundAddress } = require('./addresses.js');
const RE_UINT = /^[0-9]{1,40}$/;
const RE_EVM = /^0x[0-9a-fA-F]{40}$/;

function createXchain({ NETWORK, network, systemContracts, envFor, httpError, rateLimit, readJson, log, fetchImpl = fetch, keyBudget = sharedKeyBudget() }) {
  const key = envFor('INTENTS_NEAR_KEY', NETWORK) || '';

  function config() {
    const reg = systemContracts();
    const c = reg && reg.xchain;
    if (!c || c.status !== 'live' || !/^https:\/\/[^\s/]+/.test(String(c.api || '')) || !RE_EVM.test(String(c.feeRecipient || ''))) return null;
    const assets = (Array.isArray(c.assets) ? c.assets : [])
      .filter((a) => a && /^[a-z0-9-]{2,24}$/.test(String(a.id || '')) && /^(nep\d+|1cs_v\d+):[\w.:-]+$/.test(String(a.asset || '')) && Number.isInteger(a.decimals))
      .map((a) => {
        let re = null;
        try { re = new RegExp(String(a.addressRe || '^0x[0-9a-fA-F]{40}$')); } catch {}
        return {
          id: a.id, chain: String(a.chain || ''), symbol: String(a.symbol || ''), decimals: a.decimals, asset: a.asset, evm: !!a.evm, chainId: Number.isInteger(a.chainId) ? a.chainId : null,
          token: RE_EVM.test(String(a.token || '')) ? a.token.toLowerCase() : null, re, addressRe: String(a.addressRe || ''), addressHint: String(a.addressHint || ''),
          sample: String(a.sample || ''), txUrl: String(a.txUrl || ''), walletRpc: String(a.walletRpc || ''), explorer: String(a.explorer || ''),
        };
      })
      .filter((a) => a.re && a.sample && a.re.test(a.sample));
    if (assets.length < 2) return null;
    return {
      api: String(c.api).replace(/\/+$/, ''), router: String(c.router || 'Intents'), confidentiality: ['basic', 'advanced'].includes(c.confidentiality) ? c.confidentiality : 'advanced',
      feeBps: Number.isInteger(c.feeBps) && c.feeBps >= 0 && c.feeBps <= 300 ? c.feeBps : 200, feeRecipient: c.feeRecipient.toLowerCase(),
      slippageBps: Number.isInteger(c.slippageBps) ? c.slippageBps : 100, maxLossBps: Number.isInteger(c.maxLossBps) ? c.maxLossBps : 500,
      ttl: Number.isInteger(c.quoteTtlSec) ? c.quoteTtlSec : 3600, assets,
      standard: c.standard && c.standard.status === 'live' ? (Array.isArray(c.standard.routers) ? c.standard.routers : []).filter((r) => ['relay', 'across', 'debridge', 'near'].includes(r)) : [],
    };
  }

  // kind: 'estimate' (a dry quote anyone may ask for), 'quote' or 'status'; with the partner key the shared budget applies (OYS-313)
  async function near(c, method, p, body, kind = 'status') {
    if (key && !keyBudget.take(kind)) throw httpError(503, kind === 'estimate' ? 'Many estimates are being asked for right now. Try again in a minute.' : 'The bridge is busy right now. Try again in a minute.');
    const headers = { accept: 'application/json', 'user-agent': 'oysbio-explorer', ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { 'x-api-key': key } : {}) };
    const res = await fetchImpl(`${c.api}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    let j = null;
    try { j = await res.json(); } catch {}
    if (!res.ok || !j || typeof j !== 'object') throw httpError(res.status >= 500 || !res.status ? 503 : 409, `Intents: ${(j && (j.message || j.error)) || `HTTP ${res.status}`}`);
    return j;
  }

  // private (confidential) unless the request says otherwise; the standard mode only while the registry lists the Intents solvers
  function privacyOf(c, v) {
    const priv = !(v === false || v === 'false' || v === '0' || v === 0);
    if (!priv && !c.standard.includes('near')) throw httpError(404, 'The standard bridge through Intents is not open on this network.');
    return priv;
  }

  function parseAsk(c, b, live) {
    const from = c.assets.find((a) => a.id === String(b.from || ''));
    const to = c.assets.find((a) => a.id === String(b.to || ''));
    if (!from || !to) throw httpError(400, `from and to must be among ${c.assets.map((a) => a.id).join(', ')}.`);
    if (from.id === to.id) throw httpError(400, 'from and to are the same asset.');
    if (!RE_UINT.test(String(b.amount || '')) || BigInt(b.amount) <= 0n) throw httpError(400, 'amount must be a whole number of the smallest unit.');
    const recipient = live ? String(b.recipient || '').trim() : to.sample;
    const refundTo = live ? String(b.refundTo || '').trim() : from.sample;
    if (live && (recipient.length > 128 || !to.re.test(recipient))) throw httpError(400, `recipient must be an address on ${to.chain}${to.addressHint ? ` (${to.addressHint})` : ''}.`);
    const typo = (what, asset) => httpError(400, `The ${what} has a typing error (it is no valid address on ${asset.chain}). Copy it again from the source.`);
    if (live && !soundAddress(recipient, to.evm)) throw typo('recipient', to);
    if (live && (refundTo.length > 128 || !from.re.test(refundTo))) throw httpError(400, `refundTo must be an address on ${from.chain}${from.addressHint ? ` (${from.addressHint})` : ''}: a transfer that cannot be completed goes back there.`);
    if (live && !soundAddress(refundTo, from.evm)) throw typo('refund address', from);
    return { from, to, amount: BigInt(b.amount), recipient, refundTo, priv: privacyOf(c, b.private) };
  }

  function request(c, ask, dry) {
    return {
      dry, swapType: 'EXACT_INPUT', slippageTolerance: c.slippageBps, originAsset: ask.from.asset, depositType: 'ORIGIN_CHAIN', destinationAsset: ask.to.asset,
      amount: ask.amount.toString(), refundTo: ask.refundTo, refundType: 'ORIGIN_CHAIN', recipient: ask.recipient, recipientType: 'DESTINATION_CHAIN',
      deadline: new Date(Date.now() + c.ttl * 1000).toISOString(), ...(ask.priv ? { confidentiality: c.confidentiality } : {}),
      ...(c.feeBps > 0 ? { appFees: [{ recipient: c.feeRecipient, fee: c.feeBps }] } : {}),
    };
  }

  // the answer must be for exactly what was asked; returns the numbers the page shows
  function checked(c, ask, req, j) {
    const q = j.quote || {};
    const qr = j.quoteRequest || {};
    for (const k of ['originAsset', 'destinationAsset', 'recipient', 'refundTo', 'swapType', 'depositType', 'recipientType', 'refundType']) {
      if (String(qr[k]) !== String(req[k])) throw httpError(502, `Intents answered for another ${k}.`);
    }
    if (String(qr.amount) !== req.amount || String(q.amountIn) !== req.amount) throw httpError(502, 'Intents answered for another amount.');
    if (!RE_UINT.test(String(q.amountOut || '')) || !RE_UINT.test(String(q.minAmountOut || ''))) throw httpError(502, 'Intents gave no usable quote.');
    const inUsd = Number(q.amountInUsd);
    const outUsd = Number(q.amountOutUsd);
    const lossBps = inUsd > 0 && outUsd >= 0 ? Math.max(0, Math.round((1 - outUsd / inUsd) * 10000)) : null;
    return {
      from: ask.from.id, to: ask.to.id, amountIn: req.amount, amountOut: String(q.amountOut), minAmountOut: String(q.minAmountOut), amountInUsd: q.amountInUsd || null, amountOutUsd: q.amountOutUsd || null,
      lossBps, tooLow: lossBps == null || lossBps > c.maxLossBps, feeBps: c.feeBps, timeEstimate: Number(q.timeEstimate) || null, router: c.router, confidentiality: ask.priv ? c.confidentiality : 'none', private: ask.priv,
    };
  }

  function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, chainId: Number(network.chainId), reason: 'The private bridge between chains is not open on this network.' };
    return {
      enabled: true, chainId: Number(network.chainId), router: c.router, api: c.api, confidentiality: c.confidentiality, feeBps: c.feeBps, feeRecipient: c.feeRecipient, maxLossBps: c.maxLossBps, quoteTtlSec: c.ttl,
      // the intents route is called `intents` on the wire (OYS-741); wallets already in use read that name as well
      standard: { routers: c.standard.map((r) => (r === 'near' ? 'intents' : r)) },
      assets: c.assets.map((a) => ({ id: a.id, chain: a.chain, symbol: a.symbol, decimals: a.decimals, asset: a.asset, evm: a.evm, chainId: a.chainId, token: a.token, addressHint: a.addressHint, txUrl: a.txUrl, walletRpc: a.walletRpc, explorer: a.explorer })),
    };
  }

  const cache = new Map();
  async function apiEstimate(req, params) {
    rateLimit(req, 'xchain-estimate', 60, 60);
    const c = config();
    if (!c) throw httpError(404, 'The private bridge between chains is not open on this network.');
    const ask = parseAsk(c, { from: params.get('from'), to: params.get('to'), amount: params.get('amount'), private: params.get('private') }, false);
    const k = `${ask.from.id}:${ask.to.id}:${ask.amount}:${ask.priv ? 'p' : 's'}`;
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < 20000) return hit.v;
    const r = request(c, ask, true);
    const v = checked(c, ask, r, await near(c, 'POST', '/v0/quote', r, 'estimate'));
    if (cache.size > 500) cache.clear();
    cache.set(k, { at: Date.now(), v });
    return v;
  }

  async function apiQuote(req) {
    rateLimit(req, 'xchain-quote', 10, 60);
    const c = config();
    if (!c) throw httpError(404, 'The private bridge between chains is not open on this network.');
    const ask = parseAsk(c, await readJson(req), true);
    const r = request(c, ask, false);
    const j = await near(c, 'POST', '/v0/quote', r, 'quote');
    const v = checked(c, ask, r, j);
    const q = j.quote || {};
    if (!q.depositAddress || typeof q.depositAddress !== 'string' || q.depositAddress.length > 128) throw httpError(502, 'Intents gave no deposit address.');
    if (q.depositMemo) throw httpError(502, 'Intents asked for a memo with the deposit; this page does not take those.');
    if (v.tooLow) throw httpError(409, `This amount would lose ${(v.lossBps / 100).toFixed(2)}% on the way (fees there are mostly fixed); send more.`);
    quoted.delete(q.depositAddress);
    quoted.set(q.depositAddress, true);
    if (quoted.size > 5000) quoted.delete(quoted.keys().next().value);
    log(`Xchain: quote ${ask.from.id} -> ${ask.to.id}${ask.priv ? '' : ' (standard)'}`);
    // 1Click's signed answer as it came, for the page to check the signature itself
    const signed = { quoteRequest: j.quoteRequest, quote: j.quote, timestamp: j.timestamp, signature: j.signature };
    return { ...v, depositAddress: q.depositAddress, deadline: q.deadline || null, timeWhenInactive: q.timeWhenInactive || null, recipient: ask.recipient, refundTo: ask.refundTo, signed };
  }

  // deposit addresses quoted by this server since it started (after a restart the others have a small share of the key), and the
  // last answer for each address, kept for a few seconds
  const quoted = new Map();
  const answers = new Map();
  async function apiStatus(req, params) {
    rateLimit(req, 'xchain-status', 240, 60);
    const c = config();
    if (!c) throw httpError(404, 'The private bridge between chains is not open on this network.');
    const dep = String(params.get('depositAddress') || '');
    if (!/^[\w:-]{8,128}$/.test(dep)) throw httpError(400, 'depositAddress is required.');
    const hit = answers.get(dep);
    if (hit && Date.now() - hit.at < 5000) return hit.v;
    // what one address may spend of the key's status share: three bridge jobs followed by one page (every 6 s each), not the
    // whole share (internal review, 21 December 2026, L13: one address within its own 240 a minute used up the 180 of everybody)
    rateLimit(req, 'xchain-status-key', 30, 60);
    const v = readStatus(await near(c, 'GET', `/v0/status?depositAddress=${encodeURIComponent(dep)}`, undefined, quoted.has(dep) ? 'status' : 'lookup'));
    if (answers.size > 2000) answers.clear();
    answers.set(dep, { at: Date.now(), v });
    return v;
  }
  function readStatus(j) {
    const s = j.swapDetails || {};
    const hashes = (x) => (Array.isArray(x) ? x.map((h) => String((h && h.hash) || '')).filter((h) => /^[\w:-]{8,128}$/.test(h)) : []);
    return {
      status: String(j.status || ''), updatedAt: j.updatedAt || null, depositedAmount: s.depositedAmount || null, amountOut: s.amountOut || null,
      refundedAmount: s.refundedAmount || null, refundReason: s.refundReason ? String(s.refundReason).slice(0, 200) : null,
      originTxs: hashes(s.originChainTxHashes), destinationTxs: hashes(s.destinationChainTxHashes),
    };
  }

  return { apiInfo, apiEstimate, apiQuote, apiStatus, config };
}

module.exports = { createXchain };
