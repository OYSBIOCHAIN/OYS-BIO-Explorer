// explorer/lib/prices.js (market prices from CoinGecko, cached) and lib/portfolio.js (what one address holds across
// chains), against stand-ins for CoinGecko and for the chains' RPCs. No real network is used.
//   node --test explorer/test/portfolio.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import * as C from '../web/src/lib/portfolio-core.js';

const require = createRequire(import.meta.url);
const { createPrices, ASSETS } = require('../lib/prices.js');
const { createPortfolio } = require('../lib/portfolio.js');

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const MARKETS = [
  { id: 'ethereum', current_price: 3000, price_change_percentage_24h_in_currency: 2.5, price_change_percentage_7d_in_currency: -4 },
  { id: 'binancecoin', current_price: 600, price_change_percentage_24h_in_currency: -1, price_change_percentage_7d_in_currency: 3 },
  { id: 'usd-coin', current_price: 1, price_change_percentage_24h_in_currency: 0, price_change_percentage_7d_in_currency: 0 },
  { id: 'tether', current_price: 0.999, price_change_percentage_24h_in_currency: 0.01, price_change_percentage_7d_in_currency: null },
  { id: 'bitcoin', current_price: 98000, price_change_percentage_24h_in_currency: -0.5, price_change_percentage_7d_in_currency: 3 },
  { id: 'solana', current_price: 210, price_change_percentage_24h_in_currency: 2, price_change_percentage_7d_in_currency: 4 },
  { id: 'not-ours', current_price: 5 },
  { id: 'dai', current_price: 'x' },
];
const RATES = { rates: { btc: { value: 1 }, usd: { value: 100000 }, myr: { value: 470000 }, eur: { value: 92000 }, xyz: { value: 1 } } };

function gecko() {
  const calls = [];
  let down = false;
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (down) throw new Error('offline');
    if (String(url).includes('/coins/markets')) return json(MARKETS);
    if (String(url).includes('/exchange_rates')) return json(RATES);
    return json({}, 404);
  };
  return { calls, fetchImpl, setDown: (v) => { down = v; } };
}

test('prices: coins in dollars with their 24-hour and 7-day change, rates to the offered currencies, OYS from the pools', async () => {
  const g = gecko();
  const P = createPrices({ fetchImpl: g.fetchImpl, oysUsd: async () => 0.52 });
  const p = await P.apiPrices();
  assert.equal(p.source, 'CoinGecko');
  assert.equal(p.stale, false);
  assert.deepEqual(p.assets.eth, { usd: 3000, change24h: 2.5, change7d: -4 });
  assert.deepEqual(p.assets.usdt, { usd: 0.999, change24h: 0.01, change7d: null });
  assert.equal(p.assets['not-ours'], undefined, 'only the listed coins');
  assert.equal(p.assets.dai, undefined, 'a price that is not a number is dropped');
  assert.equal(p.assets.oys.usd, 0.52);
  assert.equal(p.fiat.usd, 1);
  assert.equal(p.fiat.myr, 4.7);
  assert.equal(p.fiat.idr, undefined, 'only US dollars are offered (23 Dec 2026)');
  assert.equal(p.fiat.eur, 0.92);
  assert.equal(p.fiat.xyz, undefined, 'only the offered currencies');
  assert.equal(p.fiats.length, ASSETS.fiats.length);
  const ids = new URL(g.calls.find((u) => u.includes('markets'))).searchParams.get('ids').split(',');
  assert.deepEqual(ids.sort(), [...Object.values(ASSETS.coins), 'bitcoin', 'solana', 'ripple', 'hyperliquid', 'dogecoin', 'avalanche-2', 'chainlink', 'canton-network'].sort(), 'the wallet coins plus the ones of the market box');
  assert.deepEqual(p.assets.btc, { usd: 98000, change24h: -0.5, change7d: 3 });
  assert.equal(p.assets.sol.usd, 210);
  assert.ok(g.calls.every((u) => !/0x[0-9a-f]{40}/i.test(u)), 'no address goes to CoinGecko');
});

test('prices: one request a minute for many visitors; the last good answer is served, marked stale, while CoinGecko is down', async () => {
  const g = gecko();
  let t = 1_000_000;
  const P = createPrices({ fetchImpl: g.fetchImpl, now: () => t });
  await Promise.all([P.apiPrices(), P.apiPrices(), P.apiPrices()]);
  assert.equal(g.calls.length, 2, 'markets and rates once');
  t += 30_000;
  await P.apiPrices();
  assert.equal(g.calls.length, 2, 'still cached after 30 s');
  t += 31_000;
  g.setDown(true);
  const p = await P.apiPrices();
  assert.equal(p.assets.eth.usd, 3000, 'the last good price');
  assert.equal(p.stale, false, 'not stale yet');
  t += 300_000;
  const q = await P.apiPrices();
  assert.equal(q.stale, true, 'stale after five minutes without an answer');
  assert.equal(q.assets.eth.usd, 3000);
});

test('prices: a change of -100% or less, or an absurd one, is unknown, so no page divides by zero (eighth audit)', async () => {
  const odd = [
    { id: 'ethereum', current_price: 3000, price_change_percentage_24h_in_currency: -100, price_change_percentage_7d_in_currency: -250 },
    { id: 'binancecoin', current_price: 600, price_change_percentage_24h_in_currency: 1e9, price_change_percentage_7d_in_currency: -99.5 },
  ];
  const fetchImpl = async (url) => (String(url).includes('/coins/markets') ? json(odd) : json(RATES));
  const p = await createPrices({ fetchImpl }).apiPrices();
  assert.deepEqual(p.assets.eth, { usd: 3000, change24h: null, change7d: null });
  assert.deepEqual(p.assets.bnb, { usd: 600, change24h: null, change7d: -99.5 });
  const s = C.summarize([{ amount: 1, price: 'eth' }, { amount: 1, price: 'bnb' }], p, 'usd');
  assert.ok(Number.isFinite(s.total) && Number.isFinite(s.change7d.value), 'the totals stay finite');
});

test('prices: no OYS price on the Testnet or before a pool exists', async () => {
  const P = createPrices({ fetchImpl: gecko().fetchImpl, oysUsd: async () => null });
  assert.equal((await P.apiPrices()).assets.oys.usd, null);
  const Q = createPrices({ fetchImpl: gecko().fetchImpl, oysUsd: async () => { throw new Error('no pools'); } });
  assert.equal((await Q.apiPrices()).assets.oys.usd, null);
});

test('prices: backup sources when CoinGecko rate-limits (429): Coinbase prices and rates, Binance 24-hour change; CoinGecko rests 5 minutes (5 Dec 2026)', async () => {
  const CB = { data: { currency: 'USD', rates: { BTC: '0.00002', ETH: '0.0004', SOL: '0.005', BNB: '0.002', USDC: '1', USDT: '1.0016', DAI: '1', WBTC: '0.0000201', MYR: '4.4725', EUR: '0.92', XYZ: '5' } } };
  const BN = [
    { symbol: 'BTCUSDT', lastPrice: '50100.5', priceChangePercent: '-15.266' }, { symbol: 'ETHUSDT', lastPrice: '2501', priceChangePercent: '2.1' },
    { symbol: 'SOLUSDT', lastPrice: '201', priceChangePercent: '-150' }, { symbol: 'BNBUSDT', lastPrice: '499', priceChangePercent: '0.5' },
  ];
  const calls = [];
  let geckoStatus = 429;
  let cbDown = false;
  let t = 5_000_000;
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('coingecko')) return geckoStatus === 200 ? json(u.includes('/coins/markets') ? MARKETS : RATES) : json({}, geckoStatus);
    if (u.includes('coinbase')) return cbDown ? json({}, 503) : json(CB);
    if (u.includes('binance')) return json(BN);
    return json({}, 404);
  };
  const logs = [];
  const P = createPrices({ fetchImpl, now: () => t, log: (m) => logs.push(m) });
  const p = await P.apiPrices();
  assert.equal(p.source, 'Coinbase + Binance');
  assert.equal(p.stale, false);
  assert.deepEqual(p.assets.btc, { usd: 50000, change24h: -15.266, change7d: null });
  assert.equal(p.assets.eth.usd, 2500);
  assert.equal(p.assets.sol.change24h, null, 'an impossible change is unknown');
  assert.equal(p.assets.usdc.usd, 1);
  assert.equal(p.assets.wbtc.change24h, null, 'no Binance pair: no change');
  assert.equal(p.fiat.myr, 4.4725, 'currency rates from Coinbase too');
  assert.equal(p.fiat.xyz, undefined);
  const bin = calls.find((u) => u.includes('api.binance.com'));
  assert.deepEqual(JSON.parse(decodeURIComponent(new URL(bin).searchParams.get('symbols'))), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'HYPEUSDT', 'DOGEUSDT', 'AVAXUSDT', 'LINKUSDT']);
  // CoinGecko said 429: it is not asked again for five minutes
  const gecko1 = calls.filter((u) => u.includes('coingecko')).length;
  t += 61_000;
  await P.apiPrices();
  assert.equal(calls.filter((u) => u.includes('coingecko')).length, gecko1, 'CoinGecko rests after a 429');
  // Coinbase down too: Binance alone
  cbDown = true;
  t += 61_000;
  const b = await P.apiPrices();
  assert.equal(b.source, 'Binance');
  assert.equal(b.assets.btc.usd, 50100.5);
  assert.equal(b.assets.usdc.usd, 1, 'a coin Binance does not price keeps its last price');
  // after the rest CoinGecko is asked again and is the source once it answers
  geckoStatus = 200;
  t += 300_000;
  const g = await P.apiPrices();
  assert.equal(g.source, 'CoinGecko');
  assert.equal(g.assets.eth.usd, 3000);
  assert.equal(g.assets.eth.change7d, -4);
  assert.ok(logs.some((m) => /source now CoinGecko/.test(m)));
});

test('prices: exchange rates have their own age; an hour without new rates is "fiatStale" while dollar prices stay fresh (continuous audit 25 Dec 2026, F2)', async () => {
  let fxDown = false;
  let t = 9_000_000;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/coins/markets')) return json(MARKETS);
    if (u.includes('/exchange_rates')) return fxDown ? json({}, 503) : json(RATES);
    if (u.includes('coinbase')) return json({}, 503);
    return json({}, 404);
  };
  const P = createPrices({ fetchImpl, now: () => t });
  const a = await P.apiPrices();
  assert.equal(a.fiatStale, false);
  assert.equal(a.fiatUpdatedAt, 9000);
  assert.equal(a.fiat.myr, 4.7);
  // the rate sources fail from now on; the coin prices keep coming
  fxDown = true;
  t += 30 * 60_000;
  const b = await P.apiPrices();
  assert.equal(b.stale, false);
  assert.equal(b.fiatStale, false, 'half an hour: the last rates are still good enough');
  assert.equal(b.fiat.myr, 4.7);
  t += 31 * 60_000;
  const c = await P.apiPrices();
  assert.equal(c.stale, false, 'the dollar prices are fresh');
  assert.equal(c.updatedAt, Math.floor(t / 1000));
  assert.equal(c.fiatStale, true, 'rates older than an hour are marked, not served as live');
  assert.equal(c.fiatUpdatedAt, 9000, 'and say when they were read');
  assert.equal(c.fiat.myr, 4.7, 'the last rates are still given');
  // the rates come back
  fxDown = false;
  t += 61_000;
  const d = await P.apiPrices();
  assert.equal(d.fiatStale, false);
  assert.equal(d.fiatUpdatedAt, Math.floor(t / 1000));
});

test('prices: a CoinGecko rates answer without any offered currency does not replace them with nothing; Coinbase is asked (F2)', async () => {
  const CB = { data: { currency: 'USD', rates: { MYR: '4.4725', EUR: '0.92' } } };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/coins/markets')) return json(MARKETS);
    if (u.includes('/exchange_rates')) return json({ rates: { btc: { value: 1 }, usd: { value: 100000 } } });
    if (u.includes('coinbase')) return json(CB);
    return json({}, 404);
  };
  const p = await createPrices({ fetchImpl }).apiPrices();
  assert.equal(p.fiat.myr, 4.4725, 'the rates from Coinbase');
  assert.equal(p.fiat.eur, 0.92);
  assert.equal(p.fiatStale, false);
});

test('market box: OYSD first at its one dollar of reserve, then nine coins priced by the server, each with a logo of its own', async () => {
  const src = fs.readFileSync(new URL('../web/src/components/MarketStrip.vue', import.meta.url), 'utf8');
  const shown = [...src.matchAll(/\{ key: '([a-z]+)', name: '[^']+', logo: ([a-z]+)(?:, fixed: (\d+), note: '([^']+)')? \}/g)];
  assert.deepEqual(shown.map((m) => m[1]), ['oysd', 'btc', 'eth', 'sol', 'bnb', 'xrp', 'hype', 'doge', 'link', 'cc']);
  assert.deepEqual(shown.filter((m) => m[3]).map((m) => [m[1], m[3], m[4]]), [['oysd', '1', 'backed 1:1 by USDC']], 'only OYSD has a fixed price, and says why');
  const asked = [];
  await createPrices({ fetchImpl: async (url) => { asked.push(String(url)); return json({}, 404); } }).apiPrices();
  const ids = new URL(asked.find((u) => u.includes('/coins/markets'))).searchParams.get('ids').split(',');
  const id = { btc: 'bitcoin', eth: 'ethereum', sol: 'solana', bnb: 'binancecoin', xrp: 'ripple', hype: 'hyperliquid', doge: 'dogecoin', link: 'chainlink', cc: 'canton-network' };
  for (const [, key, logo, fixed] of shown) {
    assert.equal(logo, key);
    if (!fixed) assert.ok(ids.includes(id[key]), key);
    const file = src.match(new RegExp(`import ${key} from '\\.\\./(assets/coins/${key}\\.(?:svg|png))\\?no-inline'`))[1];
    assert.ok(fs.statSync(new URL(`../web/src/${file}`, import.meta.url)).size > 200, file);
  }
});

// a stand-in for the chains' RPCs: balances per chain and per token, and some nodes that refuse batches or are down
const A = '0x' + 'ab'.repeat(20);
function chainsRpc({ refuseBatch = [], down = [] } = {}) {
  const asked = [];
  const bal = { 'https://ethereum-rpc.publicnode.com': { coin: 10n ** 18n, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 2500000n }, 'https://mainnet.base.org': { coin: 0n, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 7000000n } };
  const answer = (url, q) => {
    const b = bal[url] || {};
    if (q.method === 'eth_getBalance') { assert.equal(q.params[0], A); return { jsonrpc: '2.0', id: q.id, result: '0x' + (b.coin || 0n).toString(16) }; }
    if (q.method === 'eth_call') {
      assert.ok(q.params[0].data.startsWith('0x70a08231') && q.params[0].data.endsWith(A.slice(2)), 'balanceOf(address)');
      return { jsonrpc: '2.0', id: q.id, result: '0x' + (b[q.params[0].to] || 0n).toString(16).padStart(64, '0') };
    }
    return { jsonrpc: '2.0', id: q.id, error: { message: 'no' } };
  };
  const fetchImpl = async (url, opt) => {
    asked.push(url);
    if (down.includes(url)) throw new Error('down');
    const body = JSON.parse(opt.body);
    if (Array.isArray(body)) {
      if (refuseBatch.includes(url)) return json({ jsonrpc: '2.0', error: { message: 'batch not supported' } });
      return json(body.map((q) => answer(url, q)));
    }
    return json(answer(url, body));
  };
  return { fetchImpl, asked };
}

const NET = { name: 'OysBio Chain', chainId: 69797, symbol: 'OYS', testnet: false };
const staticPrices = { apiPrices: async () => ({ assets: { eth: { usd: 3000 }, oys: { usd: null } }, fiat: { usd: 1 } }) };
const own = async () => ({ balance: '5000000000000000000', holdings: [
  { token: '0x' + '11'.repeat(20), symbol: 'WOYS', name: 'Wrapped OYS', decimals: 18, kind: 'ERC-20', balance: '2', wrapped: true },
  { token: '0x' + '22'.repeat(20), symbol: 'LP', name: 'Pool', decimals: 18, kind: 'ERC-20', balance: '0' },
  { token: '0x' + '33'.repeat(20), symbol: 'NFT', name: 'Art', decimals: 0, kind: 'ERC-721', balance: '1' },
] });
const req = {};
const noLimit = () => {};

test('portfolio: OysBio Chain from this explorer and every other listed chain from its RPC, only what is held', async () => {
  const r = chainsRpc({ refuseBatch: ['https://arb1.arbitrum.io/rpc'], down: ['https://robinhood.drpc.org'] });
  const P = createPortfolio({ network: NET, own, prices: staticPrices, httpError, rateLimit: noLimit, fetchImpl: r.fetchImpl });
  const out = await P.apiPortfolio(req, new URLSearchParams({ address: A.toUpperCase().replace('0X', '0x') }));
  assert.equal(out.address, A);
  assert.equal(out.chains.length, 1 + ASSETS.chains.length);
  const by = Object.fromEntries(out.chains.map((c) => [c.key, c]));
  assert.deepEqual(by.oysbio.assets.map((x) => [x.symbol, x.price]), [['OYS', 'oys'], ['WOYS', 'oys']], 'the coin and held ERC-20s; no zero balances, no NFTs');
  assert.deepEqual(by.ethereum.assets.map((x) => [x.symbol, x.balance, x.price]), [['ETH', '1000000000000000000', 'eth'], ['USDC', '2500000', 'usdc']]);
  assert.deepEqual(by.base.assets.map((x) => x.symbol), ['USDC'], 'no coin row for an empty balance');
  assert.equal(by.arbitrum.ok, true, 'a node that refuses batches is asked call by call');
  assert.equal(by.robinhood.ok, false);
  assert.match(by.robinhood.error, /could not be read/);
  assert.ok(out.prices.assets.eth);
});

test('portfolio: answers kept 30 seconds; a bad address is refused; the Testnet has no portfolio; the rate limit applies', async () => {
  const r = chainsRpc();
  let t = 5_000_000;
  let limited = 0;
  const P = createPortfolio({ network: NET, own, prices: staticPrices, httpError, rateLimit: () => { limited++; }, fetchImpl: r.fetchImpl, now: () => t });
  await P.apiPortfolio(req, new URLSearchParams({ address: A }));
  const n = r.asked.length;
  t += 20_000;
  await P.apiPortfolio(req, new URLSearchParams({ address: A }));
  assert.equal(r.asked.length, n, 'cached');
  t += 11_000;
  await P.apiPortfolio(req, new URLSearchParams({ address: A }));
  assert.ok(r.asked.length > n, 'read again after 30 s');
  assert.equal(limited, 3);
  await assert.rejects(P.apiPortfolio(req, new URLSearchParams({ address: '0x123' })), (e) => e.status === 400);
  const T = createPortfolio({ network: { ...NET, testnet: true }, own, prices: staticPrices, httpError, rateLimit: noLimit, fetchImpl: r.fetchImpl });
  await assert.rejects(T.apiPortfolio(req, new URLSearchParams({ address: A })), (e) => e.status === 404);
});

test('market assets: every chain and token is well formed and priced by a listed coin', () => {
  const coins = new Set([...Object.keys(ASSETS.coins), 'oys']);
  for (const c of ASSETS.chains) {
    assert.match(c.rpc, /^https:\/\/[a-z0-9.-]+(\/[\w/.-]*)?$/);
    assert.ok(Number.isInteger(c.chainId) && c.chainId > 0);
    assert.ok(coins.has(c.native.price), `${c.key} coin price`);
    for (const t of c.tokens) {
      assert.match(t.address, /^0x[0-9a-f]{40}$/, `${c.key} ${t.symbol} lower-case address`);
      assert.ok(Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36);
      assert.ok(coins.has(t.price), `${c.key} ${t.symbol} price`);
    }
  }
  for (const f of ASSETS.fiats) assert.match(f.code, /^[a-z]{3}$/);
  assert.equal(ASSETS.fiats[0].code, 'usd');
});

// the shared money maths of the Portfolio page and OysBio Wallet (web/src/lib/portfolio-core.js)
const PR = { fiat: { usd: 1, myr: 4 }, assets: { eth: { usd: 2000, change24h: 10, change7d: -20 }, usdc: { usd: 1, change24h: 0, change7d: null }, oys: { usd: null } } };

test('portfolio-core: amounts, prices per chain, values and the moves of the total at today\'s balances', () => {
  assert.equal(C.toAmount('1500000000000000000', 18), 1.5);
  assert.equal(C.toAmount('2500000', 6), 2.5);
  assert.equal(C.toAmount('x', 18), 0);
  assert.equal(C.priceKeyOf(ASSETS, 'base', null), 'eth');
  assert.equal(C.priceKeyOf(ASSETS, 'bsc', '0x55D398326f99059fF775485246999027B3197955'), 'usdt');
  assert.equal(C.priceKeyOf(ASSETS, 'base', '0x' + '99'.repeat(20)), null);
  assert.equal(C.priceKeyOf(ASSETS, 'mainnet', null), null);
  assert.deepEqual(C.valueOf(2, 'eth', PR, 'myr'), { price: 8000, value: 16000, change24h: 10, change7d: -20 });
  assert.equal(C.valueOf(1, 'oys', PR), null, 'no OYS price yet');
  assert.equal(C.valueOf(1, 'eth', PR, 'eur'), null, 'no rate for the currency');
  const s = C.summarize([{ amount: 1.1, price: 'eth' }, { amount: 100, price: 'usdc' }, { amount: 5, price: 'oys' }, { amount: 0, price: null }], PR);
  assert.equal(Math.round(s.total), 2300);
  assert.equal(Math.round(s.change24h.value), 200, 'ETH rose 10%: 2,200 now was 2,000');
  assert.ok(Math.abs(s.change24h.pct - (200 / 2100) * 100) < 1e-9);
  assert.equal(Math.round(s.change7d.value), -550, 'ETH fell 20% in 7 days: 2,200 now was 2,750; USDC has no 7-day figure');
  assert.equal(s.unpriced, 1);
  const none = C.summarize([{ amount: 5, price: 'oys' }], PR);
  assert.equal(none.total, 0);
  assert.equal(none.change24h, null);
});

test('portfolio-core: money in each currency\'s own decimals, signed changes and percentages', () => {
  const usd = C.fiatOf(ASSETS, 'usd');
  const myr = C.fiatOf(ASSETS, 'myr');
  assert.equal(C.money(1234.5, usd), '$1,234.50');
  assert.equal(C.money(16234567.4, myr), 'RM 16,234,567.40');
  assert.equal(C.money(0.004, usd), '< $0.01');
  assert.equal(C.money(0, usd), '$0.00');
  assert.equal(C.money(null, usd), '—');
  assert.equal(C.moneyChange(12.345, usd), '+$12.35');
  assert.equal(C.moneyChange(-5000, myr), '−RM 5,000.00');
  assert.equal(C.pct(2.5), '+2.50%');
  assert.equal(C.pct(-1.2), '−1.20%');
  assert.equal(C.pct(0), '0.00%');
  assert.equal(C.fiatOf(ASSETS, 'zzz').code, 'usd');
  assert.equal(C.fiatOf(ASSETS, 'idr').code, 'usd', 'only US dollars are offered (23 Dec 2026)');
});

test('portfolio-core: exchange rates not refreshed for an hour are called possibly out of date in other currencies, never in US dollars (continuous audit 25 Dec 2026)', () => {
  const old = { ...PR, fiatStale: true, fiatUpdatedAt: 1_766_620_800 };
  assert.equal(C.ratesOld(old, 'myr'), true);
  assert.equal(C.ratesOld(old, 'usd'), false, 'values in dollars use no rate');
  assert.equal(C.ratesOld(old, 'eur'), false, 'no rate at all: the page says that instead');
  assert.equal(C.ratesOld({ ...PR, fiatStale: false }, 'myr'), false);
  assert.equal(C.ratesOld(PR, 'myr'), false, 'a server without the field');
  assert.equal(C.ratesOld(null, 'myr'), false);
  const vue = fs.readFileSync(new URL('../web/src/pages/Portfolio.vue', import.meta.url), 'utf8');
  assert.match(vue, /const oldRates = computed\(\(\) => ratesOld\(prices\.value, code\.value\)\);/);
  assert.match(vue, /<div v-if="noRate" [^\n]*<\/div>\n\s*<div v-else-if="oldRates" class="notice warn" data-test="pf-rates-old">Exchange rates for \{\{ fiat\.name \}\} may be out of date/);
  assert.match(vue, /prices\.value\.fiatUpdatedAt \* 1000/);
});

test('portfolio: fresh reads for all visitors together are capped per minute; cached answers are not counted', async () => {
  const r = chainsRpc();
  let t = 9_000_000;
  const P = createPortfolio({ network: NET, own, prices: staticPrices, httpError, rateLimit: noLimit, fetchImpl: r.fetchImpl, now: () => t, maxFreshPerMin: 2 });
  const addr = (i) => '0x' + String(i).padStart(2, '0').repeat(20);
  await P.apiPortfolio(req, new URLSearchParams({ address: A }));
  await P.apiPortfolio(req, new URLSearchParams({ address: A }));
  await P.apiPortfolio(req, new URLSearchParams({ address: addr(11) }));
  await assert.rejects(P.apiPortfolio(req, new URLSearchParams({ address: addr(22) })), (e) => e.status === 429);
  t += 60_000;
  await P.apiPortfolio(req, new URLSearchParams({ address: addr(22) }));
});

test('prices: the OYS reference price has its own field; "usd" stays the market price, so holdings are not valued at it (5 Dec 2026)', async () => {
  const P = createPrices({ fetchImpl: gecko().fetchImpl, oysUsd: async () => null, oysReferenceUsd: '0.30' });
  const p = await P.apiPrices();
  assert.equal(p.assets.oys.usd, null);
  assert.equal(p.assets.oys.referenceUsd, 0.3);
  const Q = createPrices({ fetchImpl: gecko().fetchImpl, oysUsd: async () => 0.41, oysReferenceUsd: 0.3 });
  const q = await Q.apiPrices();
  assert.equal(q.assets.oys.usd, 0.41, 'a pool price is the market price');
  const logs = [];
  const R = createPrices({ fetchImpl: gecko().fetchImpl, oysReferenceUsd: 'abc', log: (m) => logs.push(m) });
  assert.equal((await R.apiPrices()).assets.oys.referenceUsd, undefined);
  assert.ok(logs.some((m) => /not a positive number/.test(m)));
});

test('prices: a broken source price (1e300 dollars) is dropped, not served (audit 5 Dec 2026)', async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('coingecko')) return json({}, 429);
    if (u.includes('coinbase')) return json({ data: { rates: { BTC: '0.00002', SOL: '1e-300', MYR: '4.5' } } });
    return json({}, 503);
  };
  const p = await createPrices({ fetchImpl }).apiPrices();
  assert.equal(p.assets.btc.usd, 50000);
  assert.equal(p.assets.sol, undefined);
});
