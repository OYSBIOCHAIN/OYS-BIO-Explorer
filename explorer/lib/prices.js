'use strict';
// Market prices for OysBio Wallet and the Portfolio page of the app: the coins and tokens of web/src/lib/market-assets.json in US
// dollars with their 24-hour and 7-day change, and exchange rates from the US dollar to the currencies offered there. Read from
// CoinGecko's public API at most once a minute (rates every ten minutes) and kept in memory, so many visitors cost CoinGecko one
// request; the last good answer is served, marked stale, while no source can be reached. No address or balance is sent anywhere:
// only the list of coins.
// OYS has no outside market: its price is the OysBio DeFi pool price against a stablecoin (lib/swap.js), or null.
//
// Backup sources: when CoinGecko refuses (rate limit, HTTP 429) or is down, the prices come from Coinbase's public exchange rates
// (every coin and currency here, in US dollars) with the 24-hour change from Binance; if Coinbase fails too, from Binance alone
// (the pairs of BINANCE_PAIRS in USDT, taken as dollars). The 7-day change is known only from CoinGecko and is null meanwhile. After a
// 429 CoinGecko is left alone for geckoBackoffMs.
// The answer says which source it came from ("source").
const ASSETS = require('../web/src/lib/market-assets.json');

const API = 'https://api.coingecko.com/api/v3';
const COINBASE = 'https://api.coinbase.com/v2/exchange-rates?currency=USD';
const BINANCE = 'https://api.binance.com/api/v3/ticker/24hr';
// the Binance pairs used for the 24-hour change, and as the last source of prices; one unknown pair makes
// Binance refuse the whole question, so only pairs it lists belong here (Canton has none)
const BINANCE_PAIRS = {
  btc: 'BTCUSDT', eth: 'ETHUSDT', sol: 'SOLUSDT', bnb: 'BNBUSDT', xrp: 'XRPUSDT', hype: 'HYPEUSDT', doge: 'DOGEUSDT', avax: 'AVAXUSDT', link: 'LINKUSDT',
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const numStr = (v) => (typeof v === 'string' && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v) ? num(Number(v)) : num(v));
// a price change in percent: a price cannot fall by 100% or more and stay listed, and the pages divide by (1 + change), so
// anything at or below -100 (or absurdly high) is treated as unknown
// a price in dollars: above zero and below a billion; a coin quoted at 1e300 is a broken source
const sane = (usd) => usd != null && usd > 0 && usd < 1e9;
const change = (v) => { const x = num(v); return x != null && x > -100 && x < 1e6 ? x : null; };

// Coins quoted here and on the RPC (oys_getPrices) that no wallet chain list holds: kept out of market-assets.json, which the
// wallet carries a copy of.
const QUOTE_ONLY = {
  btc: 'bitcoin', sol: 'solana', xrp: 'ripple', hype: 'hyperliquid', doge: 'dogecoin', avax: 'avalanche-2', link: 'chainlink', cc: 'canton-network',
};

function createPrices({ log = () => {}, oysUsd = () => null, oysReferenceUsd = null, fetchImpl = fetch, now = Date.now, ttlMs = 60000, fxTtlMs = 600000, retryMs = 60000, geckoBackoffMs = 300000 } = {}) {
  const coinIds = { ...QUOTE_ONLY, ...ASSETS.coins };
  const keys = Object.keys(coinIds);
  const ids = Object.values(coinIds);
  const byId = Object.fromEntries(Object.entries(coinIds).map(([k, id]) => [id, k]));
  const fiats = ASSETS.fiats.map((f) => f.code);
  const ref = Number(oysReferenceUsd);
  const referenceUsd = oysReferenceUsd != null && oysReferenceUsd !== '' && ref > 0 && ref < 1e6 ? ref : null;
  if (oysReferenceUsd != null && oysReferenceUsd !== '' && !referenceUsd) log(`Prices: OYS reference price "${oysReferenceUsd}" is not a positive number of dollars; ignored`);
  const state = { coins: null, coinsAt: 0, coinsTry: 0, coinsSource: null, coinAt: {}, fx: null, fxAt: 0, fxTry: 0, geckoUntil: 0 };
  let inflight = null;

  async function get(url, ms = 15000) {
    const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'oysbio-explorer' }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return r.json();
  }
  // CoinGecko first, unless it asked to slow down (429) a short while ago
  async function gecko(url) {
    if (now() < state.geckoUntil) throw new Error('rate limited earlier, resting');
    try {
      return await get(url);
    } catch (e) {
      if (e.status === 429) state.geckoUntil = now() + geckoBackoffMs;
      throw e;
    }
  }

  async function geckoCoins() {
    const j = await gecko(`${API}/coins/markets?vs_currency=usd&ids=${ids.join(',')}&price_change_percentage=24h,7d&per_page=50`);
    if (!Array.isArray(j)) throw new Error('not a list');
    const coins = {};
    for (const c of j) {
      const k = c && byId[c.id];
      const usd = num(c && c.current_price);
      if (!k || !sane(usd)) continue;
      coins[k] = { usd, change24h: change(c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h), change7d: change(c.price_change_percentage_7d_in_currency) };
    }
    if (!Object.keys(coins).length) throw new Error('no prices in the answer');
    return coins;
  }

  // Coinbase: rates per US dollar ("BTC": "0.0000225" = one dollar buys that much bitcoin)
  async function coinbaseRates() {
    const j = await get(COINBASE, 8000);
    const r = j && j.data && j.data.rates;
    if (!r || typeof r !== 'object') throw new Error('no rates in the answer');
    return r;
  }
  async function binance() {
    const j = await get(`${BINANCE}?symbols=${encodeURIComponent(JSON.stringify(Object.values(BINANCE_PAIRS)))}`, 8000);
    if (!Array.isArray(j)) throw new Error('not a list');
    const out = {};
    for (const [k, pair] of Object.entries(BINANCE_PAIRS)) {
      const t = j.find((x) => x && x.symbol === pair);
      const usd = t && numStr(t.lastPrice);
      if (sane(usd)) out[k] = { usd, change24h: change(numStr(t.priceChangePercent)) };
    }
    if (!Object.keys(out).length) throw new Error('no prices in the answer');
    return out;
  }
  async function backupCoins() {
    const [cb, bn] = await Promise.allSettled([coinbaseRates(), binance()]);
    const day = bn.status === 'fulfilled' ? bn.value : {};
    const coins = {};
    if (cb.status === 'fulfilled') {
      for (const k of keys) {
        const per = numStr(cb.value[k.toUpperCase()]);
        const usd = per != null && per > 0 ? Number((1 / per).toPrecision(10)) : null;
        if (sane(usd)) coins[k] = { usd, change24h: day[k] ? day[k].change24h : null, change7d: null };
      }
    }
    if (Object.keys(coins).length) return { coins, source: bn.status === 'fulfilled' ? 'Coinbase + Binance' : 'Coinbase' };
    if (Object.keys(day).length) {
      for (const [k, v] of Object.entries(day)) coins[k] = { usd: v.usd, change24h: v.change24h, change7d: null };
      return { coins, source: 'Binance' };
    }
    throw new Error(`Coinbase: ${cb.status === 'rejected' ? cb.reason.message : 'no prices'}; Binance: ${bn.status === 'rejected' ? bn.reason.message : 'no prices'}`);
  }
  async function refreshCoins() {
    try {
      return { coins: await geckoCoins(), source: 'CoinGecko' };
    } catch (e) {
      if (!/resting/.test(e.message)) log(`Prices: CoinGecko markets failed (${e.message}); using the backup sources`);
      return backupCoins();
    }
  }

  async function geckoFx() {
    const j = await gecko(`${API}/exchange_rates`);
    const r = j && j.rates;
    const usd = num(r && r.usd && r.usd.value);
    if (!usd || usd <= 0) throw new Error('no dollar rate');
    const fx = { usd: 1 };
    for (const f of fiats) {
      const v = num(r[f] && r[f].value);
      if (v != null && v > 0) fx[f] = v / usd; // the rates are per bitcoin: one dollar in currency f
    }
    // an answer with the dollar but none of our currencies would replace good rates with nothing; Coinbase is asked instead, as
    // when CoinGecko fails
    if (Object.keys(fx).length < 2) throw new Error('no currency rates in the answer');
    return fx;
  }
  async function refreshFx() {
    try {
      return await geckoFx();
    } catch (e) {
      log(`Prices: CoinGecko exchange rates failed (${e.message}); using Coinbase`);
      const r = await coinbaseRates();
      const fx = { usd: 1 };
      for (const f of fiats) {
        const v = numStr(r[f.toUpperCase()]);
        if (v != null && v > 0) fx[f] = v;
      }
      if (Object.keys(fx).length < 2) throw new Error('no currency rates from Coinbase either');
      return fx;
    }
  }

  async function refresh() {
    const t = now();
    const jobs = [];
    if ((!state.coins || t - state.coinsAt >= ttlMs) && t - state.coinsTry >= (state.coins ? ttlMs : retryMs / 6)) {
      state.coinsTry = t;
      jobs.push(refreshCoins().then((c) => {
        if (state.coinsSource && c.source !== state.coinsSource) log(`Prices: source now ${c.source} (was ${state.coinsSource})`);
        // a coin the answering source does not price (Binance alone has no stablecoins) keeps its last price only as long as a
        // price counts as fresh (5 minutes, the same as stale); after that it is left out, not shown with an old price as if new
        const at = now();
        const coins = {};
        for (const [k, v] of Object.entries(state.coins || {})) if (at - (state.coinAt[k] || 0) <= ttlMs * 5) coins[k] = v;
        for (const [k, v] of Object.entries(c.coins)) {
          coins[k] = v;
          state.coinAt[k] = at;
        }
        state.coins = coins;
        state.coinsSource = c.source;
        state.coinsAt = at;
      }).catch((e) => log(`Prices: no source answered (${e.message}); the last prices stay`)));
    }
    if ((!state.fx || t - state.fxAt >= fxTtlMs) && t - state.fxTry >= (state.fx ? retryMs : retryMs / 6)) {
      state.fxTry = t;
      jobs.push(refreshFx().then((f) => { state.fx = f; state.fxAt = now(); }).catch((e) => log(`Prices: exchange rates failed (${e.message})`)));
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
    // the price OysBio sets for OYS while no pool prices it, in its own field: "usd" stays the market price only, so the wallet
    // and the Portfolio page do not value holdings at it
    if (referenceUsd) assets.oys.referenceUsd = referenceUsd;
    // "stale" is about the coin prices in dollars (the bridge and the wallet use it for dollar amounts); the exchange rates have
    // their own age: kept for an hour without a fresh answer (six refreshes), then "fiatStale", so a price in another currency is
    // not shown as live with rates of any age
    return {
      source: state.coinsSource || ASSETS.source,
      updatedAt: state.coinsAt ? Math.floor(state.coinsAt / 1000) : null,
      stale: !state.coins || t - state.coinsAt > ttlMs * 5,
      fiatUpdatedAt: state.fxAt ? Math.floor(state.fxAt / 1000) : null,
      fiatStale: !state.fx || t - state.fxAt > fxTtlMs * 6,
      fiat: state.fx || { usd: 1 },
      fiats: ASSETS.fiats,
      assets,
    };
  }

  return { apiPrices, ASSETS };
}

module.exports = { createPrices, ASSETS };
