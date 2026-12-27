// Money values for the app's Portfolio page and OysBio Wallet (2 December 2026): a balance times its market price,
// converted to the visitor's currency, and how much the total moved in 24 hours and 7 days at today's balances.
// Pure functions, no network: the prices come from GET /api/prices (explorer/lib/prices.js) and the list of coins and
// currencies from market-assets.json, passed in. This file is copied to wallet/src/core/portfolio-core.js; a wallet
// test keeps the two equal.

// a balance in its smallest unit (string or bigint) as a number of whole coins, for display and sums
export function toAmount(balance, decimals = 18) {
  let b;
  try { b = BigInt(balance); } catch { return 0; }
  if (b <= 0n) return 0;
  const d = Math.max(0, Math.min(36, Number(decimals) || 0));
  const base = 10n ** BigInt(d);
  return Number(b / base) + Number(b % base) / 10 ** d;
}

// the price key of a token on a chain of market-assets.json (the wallet's network keys are the same), or null
export function priceKeyOf(assets, chainKey, tokenAddress) {
  const c = (assets.chains || []).find((x) => x.key === chainKey);
  if (!c) return null;
  if (tokenAddress == null) return c.native.price;
  const t = c.tokens.find((x) => x.address === String(tokenAddress).toLowerCase());
  return t ? t.price : null;
}

// the rate from one US dollar to the currency, or null when the server has none
export function rateOf(prices, code) {
  const r = prices && prices.fiat ? prices.fiat[code] : null;
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : null;
}

// a value in another currency rests on exchange rates the server could not refresh for an hour (prices.fiatStale, with
// fiatUpdatedAt): the page says they may be out of date; values in US dollars do not use them (continuous audit 25 Dec 2026)
export function ratesOld(prices, code) {
  return code !== 'usd' && !!prices && prices.fiatStale === true && rateOf(prices, code) != null;
}

// value of an amount in the currency, with the 24-hour and 7-day change in percent; null without a price
export function valueOf(amount, key, prices, code = 'usd') {
  const p = key && prices && prices.assets ? prices.assets[key] : null;
  const rate = rateOf(prices, code);
  if (!p || typeof p.usd !== 'number' || !(p.usd > 0) || rate == null) return null;
  return { price: p.usd * rate, value: amount * p.usd * rate, change24h: p.change24h ?? null, change7d: p.change7d ?? null };
}

// what a value was before a move of pct percent
const before = (value, pct) => value / (1 + pct / 100);

// the total of rows { amount, price } in the currency, and how it moved at today's balances: for each priced row the
// value now minus the value at the price 24 hours (7 days) ago. Rows without a price are counted apart.
export function summarize(rows, prices, code = 'usd') {
  let total = 0;
  let then24 = 0;
  let then7 = 0;
  let has24 = 0;
  let has7 = 0;
  let unpriced = 0;
  for (const r of rows) {
    const v = valueOf(r.amount, r.price, prices, code);
    if (!v) { if (r.amount > 0) unpriced++; continue; }
    total += v.value;
    if (typeof v.change24h === 'number') { then24 += before(v.value, v.change24h); has24 += v.value; } else then24 += v.value;
    if (typeof v.change7d === 'number') { then7 += before(v.value, v.change7d); has7 += v.value; } else then7 += v.value;
  }
  const move = (then, has) => (has > 0 ? { value: total - then, pct: then > 0 ? ((total - then) / then) * 100 : 0 } : null);
  return { total, change24h: move(then24, has24), change7d: move(then7, has7), unpriced };
}

// "$1,234.56", "Rp 16,234,567", "< $0.01"; amounts in the currency's own number of decimals
export function money(value, fiat) {
  const f = fiat || { code: 'usd', symbol: '$', decimals: 2 };
  if (value == null || !Number.isFinite(value)) return '—';
  const d = Number.isInteger(f.decimals) ? f.decimals : 2;
  const sign = value < 0 ? '−' : '';
  const a = Math.abs(value);
  const sp = /^[A-Za-z]/.test(f.symbol) ? ' ' : '';
  if (a > 0 && a < 10 ** -d) return `< ${f.symbol}${sp}${(10 ** -d).toFixed(d)}`;
  return `${sign}${f.symbol}${sp}${a.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

// "+2.50%", "−1.20%", "0.00%"
export function pct(p) {
  if (p == null || !Number.isFinite(p)) return '—';
  const s = p > 0 ? '+' : p < 0 ? '−' : '';
  return `${s}${Math.abs(p).toFixed(2)}%`;
}

// a signed money amount: "+$12.34", "−Rp 5,000"
export function moneyChange(value, fiat) {
  if (value == null || !Number.isFinite(value)) return '—';
  const m = money(Math.abs(value), fiat);
  return value > 0 ? `+${m}` : value < 0 ? `−${m}` : m;
}

// the currency entry of a code, or the first (US dollar)
export function fiatOf(assets, code) {
  const list = (assets && assets.fiats) || [];
  return list.find((f) => f.code === code) || list[0] || { code: 'usd', symbol: '$', decimals: 2, name: 'US dollar' };
}
