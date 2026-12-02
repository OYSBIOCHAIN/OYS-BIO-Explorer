'use strict';
// Market prices for OysBio Wallet and the Portfolio page of the app (2 December 2026): the coins and tokens of
// web/src/lib/market-assets.json in US dollars with their 24-hour and 7-day change, and exchange rates from the US
// dollar to the currencies offered there. Read from CoinGecko's public API at most once a minute (rates every ten
// minutes) and kept in memory, so many visitors cost CoinGecko one request; the last good answer is served, marked
// stale, while CoinGecko cannot be reached. No address or balance is sent anywhere: only the list of coin ids.
// OYS has no outside market: its price is the OysBio DeFi pool price against a stablecoin (lib/swap.js), or null.
const ASSETS = require('../web/src/lib/market-assets.json');

const API = 'https://api.coingecko.com/api/v3';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// a price change in percent: a price cannot fall by 100% or more and stay listed, and the pages divide by (1 + change),
// so anything at or below -100 (or absurdly high) is treated as unknown
const change = (v) => { const x = num(v); return x != null && x > -100 && x < 1e6 ? x : null; };

function createPrices({ log = () => {}, oysUsd = () => null, fetchImpl = fetch, now = Date.now, ttlMs = 60000, fxTtlMs = 600000, retryMs = 60000 } = {}) {
  const ids = Object.values(ASSETS.coins);
  const byId = Object.fromEntries(Object.entries(ASSETS.coins).map(([k, id]) => [id, k]));
  const fiats = ASSETS.fiats.map((f) => f.code);
  const state = { coins: null, coinsAt: 0, coinsTry: 0, fx: null, fxAt: 0, fxTry: 0 };
  let inflight = null;

  async function get(url) {
    const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'oysbio-explorer' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  async function refreshCoins() {
    const j = await get(`${API}/coins/markets?vs_currency=usd&ids=${ids.join(',')}&price_change_percentage=24h,7d&per_page=50`);
    if (!Array.isArray(j)) throw new Error('not a list');
    const coins = {};
    for (const c of j) {
      const k = c && byId[c.id];
      const usd = num(c && c.current_price);
      if (!k || usd == null || usd <= 0) continue;
      coins[k] = { usd, change24h: change(c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h), change7d: change(c.price_change_percentage_7d_in_currency) };
    }
    if (!Object.keys(coins).length) throw new Error('no prices in the answer');
    return coins;
  }

  async function refreshFx() {
    const j = await get(`${API}/exchange_rates`);
    const r = j && j.rates;
    const usd = num(r && r.usd && r.usd.value);
    if (!usd || usd <= 0) throw new Error('no dollar rate');
    const fx = { usd: 1 };
    for (const f of fiats) {
      const v = num(r[f] && r[f].value);
      if (v != null && v > 0) fx[f] = v / usd; // the rates are per bitcoin: one dollar in currency f
    }
    return fx;
  }

  async function refresh() {
    const t = now();
    const jobs = [];
    if ((!state.coins || t - state.coinsAt >= ttlMs) && t - state.coinsTry >= (state.coins ? ttlMs : retryMs / 6)) {
      state.coinsTry = t;
      jobs.push(refreshCoins().then((c) => { state.coins = c; state.coinsAt = now(); }).catch((e) => log(`Prices: CoinGecko markets failed (${e.message})`)));
    }
    if ((!state.fx || t - state.fxAt >= fxTtlMs) && t - state.fxTry >= (state.fx ? retryMs : retryMs / 6)) {
      state.fxTry = t;
      jobs.push(refreshFx().then((f) => { state.fx = f; state.fxAt = now(); }).catch((e) => log(`Prices: CoinGecko exchange rates failed (${e.message})`)));
    }
    await Promise.all(jobs);
  }

  async function apiPrices() {
    if (!inflight) inflight = refresh().finally(() => { inflight = null; });
    await inflight;
    const t = now();
    let oys = null;
    try { oys = num(await oysUsd()); } catch {}
    const assets = { ...(state.coins || {}) };
    assets.oys = { usd: oys != null && oys > 0 ? oys : null, change24h: null, change7d: null, source: 'OysBio DeFi' };
    return {
      source: ASSETS.source,
      updatedAt: state.coinsAt ? Math.floor(state.coinsAt / 1000) : null,
      stale: !state.coins || t - state.coinsAt > ttlMs * 5,
      fiat: state.fx || { usd: 1 },
      fiats: ASSETS.fiats,
      assets,
    };
  }

  return { apiPrices, ASSETS };
}

module.exports = { createPrices, ASSETS };
