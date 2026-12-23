'use strict';
// The Portfolio page of the app (2 December 2026): what one address holds on OysBio Chain Mainnet and on the other
// chains of web/src/lib/market-assets.json (Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain, Robinhood Chain), with
// the prices of lib/prices.js, so the page can show the total in the visitor's currency and how it moved in 24 hours
// and 7 days. Balances are read live: on OysBio Chain from this explorer (its node and its token index), elsewhere from
// the public RPC listed for each chain, one batch per chain, for the coin and the listed tokens only. Nothing is stored:
// an answer is kept 30 seconds in memory so a page that refreshes does not ask the chains again.
const ASSETS = require('../web/src/lib/market-assets.json');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const RE_HEX = /^0x[0-9a-fA-F]*$/;
const TTL_MS = 30000;
const MAX_CACHE = 500;
// fresh reads (not from the cache) for all visitors together, per minute: each asks six public RPCs, which must not
// be flooded through this server
const MAX_FRESH_PER_MIN = 120;
// and for one client (an IP, an IPv6 /64), so a few clients cannot use the whole budget (continuous audit 22 Dec 2026, F3)
const MAX_FRESH_PER_CLIENT = 10;
const MAX_CLIENTS = 5000;
// OYS-227: a network (an IPv4 /24, an IPv6 /48) gets at most a quarter of the minute, and the last quarter of the minute
// is kept for networks that asked fewer than 3 fresh reads in it: a few networks cannot leave everybody else with "busy"
const PER_NET_SHARE = 4;
const QUIET_NET = 3;
const { netOf } = require('./chat.js');

function big(hex) {
  if (typeof hex !== 'string' || !RE_HEX.test(hex)) return null;
  return hex === '0x' ? 0n : BigInt(hex);
}

function createPortfolio({ network, own, prices, httpError, rateLimit, log = () => {}, fetchImpl = fetch, now = Date.now, chains = ASSETS.chains, maxFreshPerMin = MAX_FRESH_PER_MIN, maxFreshPerClient = MAX_FRESH_PER_CLIENT, clientKey = (req) => String((req && req.socket && req.socket.remoteAddress) || '?') }) {
  const cache = new Map();
  const fresh = { start: 0, n: 0 };
  const freshBy = new Map(); // client -> reads in the current minute (cleared with the minute)
  const freshNet = new Map(); // network of the client -> reads in the current minute (OYS-227)

  // one JSON-RPC batch per chain; a node that refuses batches is asked call by call
  async function rpcAll(url, calls) {
    const body = calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c[0], params: c[1] }));
    const post = async (b) => {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'oysbio-explorer' }, body: JSON.stringify(b), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    };
    let out = await post(body).catch(() => null);
    if (!Array.isArray(out)) out = await Promise.all(body.map((b) => post(b).catch(() => ({ id: b.id, error: { message: 'failed' } }))));
    const byId = new Map(out.map((x) => [x && x.id, x]));
    return body.map((b) => { const x = byId.get(b.id); return x && !x.error ? x.result : undefined; });
  }

  async function chainBalances(c, a) {
    const data = '0x70a08231' + a.slice(2).padStart(64, '0');
    const res = await rpcAll(c.rpc, [['eth_getBalance', [a, 'latest']], ...c.tokens.map((t) => ['eth_call', [{ to: t.address, data }, 'latest']])]);
    const coin = big(res[0]);
    if (coin == null) throw new Error('no answer from the RPC');
    const assets = [];
    if (coin > 0n) assets.push({ symbol: c.native.symbol, name: c.native.name, kind: 'native', address: null, decimals: 18, balance: coin.toString(), price: c.native.price });
    let missing = 0;
    c.tokens.forEach((t, i) => {
      const b = big(res[i + 1]);
      if (b == null) { missing++; return; }
      if (b > 0n) assets.push({ symbol: t.symbol, name: t.symbol, kind: 'token', address: t.address, decimals: t.decimals, balance: b.toString(), price: t.price });
    });
    return { assets, partial: missing > 0 };
  }

  async function ownBalances(a) {
    const { balance, holdings } = await own(a);
    const assets = [];
    if (BigInt(balance || '0') > 0n) assets.push({ symbol: network.symbol, name: network.symbol, kind: 'native', address: null, decimals: 18, balance: String(balance), price: 'oys' });
    for (const h of holdings || []) {
      if (h.kind !== 'ERC-20' || BigInt(h.balance || '0') <= 0n) continue;
      const woys = h.wrapped === true;
      assets.push({ symbol: String(h.symbol || '?').slice(0, 16), name: String(h.name || h.symbol || 'Token').slice(0, 48), kind: 'token', address: h.token, decimals: Number.isInteger(h.decimals) ? h.decimals : 18, balance: String(h.balance), price: woys ? 'oys' : null });
    }
    return { assets, partial: false };
  }

  async function read(a) {
    const list = [{ key: 'oysbio', name: network.name || 'OysBio Chain', chainId: Number(network.chainId), oysbio: true }, ...chains.map((c) => ({ key: c.key, name: c.name, chainId: c.chainId, c }))];
    const rows = await Promise.all(list.map(async (x) => {
      try {
        const r = x.oysbio ? await ownBalances(a) : await chainBalances(x.c, a);
        return { key: x.key, name: x.name, chainId: x.chainId, ok: true, partial: r.partial, assets: r.assets };
      } catch (e) {
        log(`Portfolio: ${x.name} unreadable (${e.message})`);
        return { key: x.key, name: x.name, chainId: x.chainId, ok: false, partial: false, assets: [], error: 'This chain could not be read just now.' };
      }
    }));
    return rows;
  }

  async function apiPortfolio(req, params) {
    if (network.testnet) throw httpError(404, 'The portfolio values Mainnet assets; Testnet coins have no value.');
    const addr = String(params.get('address') || '');
    if (!RE_ADDR.test(addr)) throw httpError(400, 'address must be 0x followed by 40 hex characters.');
    const a = addr.toLowerCase();
    rateLimit(req, 'portfolio', 30, 60);
    const t = now();
    let hit = cache.get(a);
    if (!hit || t - hit.at > TTL_MS) {
      if (t - fresh.start >= 60000) { fresh.start = t; fresh.n = 0; freshBy.clear(); freshNet.clear(); }
      const who = clientKey(req);
      const mine = freshBy.get(who) || 0;
      if (mine >= maxFreshPerClient) throw httpError(429, 'You asked for many portfolios in a short time. Try again in a minute.');
      const net = netOf(who);
      const ours = freshNet.get(net) || 0;
      const reserve = Math.floor(maxFreshPerMin / 4);
      if (fresh.n >= maxFreshPerMin || ours >= Math.max(maxFreshPerClient, Math.floor(maxFreshPerMin / PER_NET_SHARE)) || (fresh.n >= maxFreshPerMin - reserve && ours >= QUIET_NET)) throw httpError(429, 'The portfolio is busy right now. Try again in a minute.');
      fresh.n++;
      if (freshBy.size < MAX_CLIENTS || freshBy.has(who)) freshBy.set(who, mine + 1);
      if (freshNet.size < MAX_CLIENTS || freshNet.has(net)) freshNet.set(net, ours + 1);
      hit = { at: t, chains: await read(a) };
      cache.delete(a);
      cache.set(a, hit);
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    }
    return { address: a, network: { name: network.name, chainId: Number(network.chainId), symbol: network.symbol }, updatedAt: Math.floor(hit.at / 1000), chains: hit.chains, prices: await prices.apiPrices() };
  }

  return { apiPortfolio };
}

module.exports = { createPortfolio };
