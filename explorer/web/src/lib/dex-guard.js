// Plain checks for the DEX (Swap, Trade, Liquidity, Bridge) and NFT market pages. No Vue and no network here, so
// explorer/test/dex-nft-guard.test.mjs and explorer/test/continuous-20261226-ak.test.mjs can test every rule on their own.
import { parseEther, formatEther } from 'viem';

// What a native-coin payment leaves in the wallet for the network fee (0.05 OYS), the same as "Max" on the Swap ticket.
export const NATIVE_RESERVE = 5n * 10n ** 16n;
// The highest slippage tolerance the page accepts (15%); above 5% the ticket shows a warning.
export const MAX_SLIPPAGE_BPS = 1500;
export const WARN_SLIPPAGE_BPS = 500;

const lc = (v) => String(v || '').toLowerCase();

// Which tokens and pools the page trusts on its own. A token is trusted when the OysBio list names it, when it is the native
// coin, or when it is WOYS. Anyone can create a pool or a token with any name, so only trusted ones are chosen by default,
// matched by symbol or used as a middle hop.
export const trustedToken = (t, woys) => !!t && (!!t.listed || !!t.native || (!!woys && lc(t.address) === lc(woys)));
const trustedAddr = (a, tokenOf, woys) => (!!woys && lc(a) === lc(woys)) || trustedToken(tokenOf(lc(a)), woys);
// A pool whose two sides are both trusted.
export const trustedPool = (p, tokenOf, woys) => !!p && trustedAddr(p.token0, tokenOf, woys) && trustedAddr(p.token1, tokenOf, woys);

// The pools a route from a to b may use: every side is trusted or is one of the route's own two ends, so a middle hop
// never goes through a token the OysBio list does not name.
export const routePairs = (pairs, a, b, tokenOf, woys) =>
  (pairs || []).filter((p) => [p.token0, p.token1].every((x) => lc(x) === lc(a) || lc(x) === lc(b) || trustedAddr(x, tokenOf, woys)));
// The middle tokens of a path that are not trusted (empty for a direct swap or a trusted route).
export const untrustedHops = (path, tokenOf, woys) => (path || []).slice(1, -1).filter((x) => !trustedAddr(x, tokenOf, woys));

/**
 * The pool a Trade page opens. `q` is ?pair= (a pool address, or a label like "oys-usdc"). An address may name any
 * pool (the visitor pasted it); a label is matched only among trusted pools, because a label is just two symbols that
 * anyone can copy. With no match: a trusted WOYS/USD pool, then any trusted pool, then null (the page asks to choose).
 */
export function pickPool(pools, q, { label, tokenOf, woys, quoteSymbol }) {
  const list = pools || [];
  const want = lc(q);
  const trusted = list.filter((p) => trustedPool(p, tokenOf, woys));
  if (/^0x[0-9a-f]{40}$/.test(want)) {
    const byAddr = list.find((p) => lc(p.address) === want);
    if (byAddr) return byAddr;
  } else if (want) {
    const byLabel = trusted.find((p) => label(p).toLowerCase().replace('/', '-') === want);
    if (byLabel) return byLabel;
  }
  return trusted.find((p) => lc(p.base) === lc(woys) && /USD|^OYSD$/i.test(quoteSymbol(p))) || trusted[0] || null;
}
/** ?pair= for a pool: its label when pickPool finds the same pool by it, otherwise its address. */
export function marketQuery(p, pools, { label, tokenOf, woys }) {
  const name = label(p);
  return trustedPool(p, tokenOf, woys) && (pools || []).filter((x) => label(x) === name).length === 1 ? name.replace('/', '-') : p.address;
}
/** The pool the Liquidity page opens: the one ?pool= names by address, else the first trusted one, else null (nothing chosen). */
export const pickDeposit = (pools, q, tokenOf, woys) =>
  (pools || []).find((p) => lc(p.address) === lc(q)) || (pools || []).find((p) => trustedPool(p, tokenOf, woys)) || null;

/** A trusted token by symbol (?token=, ?to=): a symbol alone never selects a token the OysBio list does not name. */
export const trustedBySymbol = (tokens, symbol, woys) =>
  (tokens || []).find((t) => trustedToken(t, woys) && String(t.symbol || '').toLowerCase() === lc(symbol)) || null;

/**
 * Whether a swap may ask for an exact output. A token that keeps part of every transfer delivers less than the router computed,
 * and the router's exact-output functions cannot see that, so the page builds an exact output only when every token of the path
 * is trusted. Other routes are swapped with an exact input, whose minimum the router checks against what really reaches the
 * wallet.
 */
export const exactOutAllowed = (path, tokenOf, woys) => (path || []).length > 0 && path.every((x) => trustedAddr(x, tokenOf, woys));

// A token pasted by address: control, bidirectional and zero-width characters, the same set the server removes
// (explorer/lib/tokenmeta.js): the name of a pasted token can neither reorder nor hide the text next to it on the ticket.
export const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;
// Like the server, more than 36 decimals is not a token the page can show amounts of.
export const MAX_TOKEN_DECIMALS = 36;
/** Text read from a token contract: hidden characters removed, trimmed, at most `max` characters. */
export function cleanTokenText(v, max) {
  const s = String(v ?? '').replace(HIDDEN_CHARS, '').trim();
  return s ? [...s].slice(0, max).join('') : '';
}
/** Symbol, name and decimals of a pasted token as the page keeps them; refuses decimals it cannot show. */
export function importedTokenFacts({ symbol, name, decimals }) {
  const d = Number(decimals);
  if (!Number.isInteger(d) || d < 0 || d > MAX_TOKEN_DECIMALS) throw new Error(`This contract reports ${String(decimals)} decimals; the page only trades tokens with 0 to ${MAX_TOKEN_DECIMALS}.`);
  return { symbol: cleanTokenText(symbol, 16) || '???', name: cleanTokenText(name, 64) || 'Unknown token', decimals: d };
}

// slippage
/** A stored tolerance (basis points) or null when it is not a whole number between 1 and the maximum. */
export function storedSlippage(raw) {
  if (raw == null || raw === '') return null;
  const s = Number(raw);
  return Number.isInteger(s) && s >= 1 && s <= MAX_SLIPPAGE_BPS ? s : null;
}
/** A tolerance typed as a percent: { bps } or { error }. Never rounds down to 0 and never goes above the maximum. */
export function slippageFromPercent(text) {
  const s = String(text ?? '').trim();
  if (!/^\d*\.?\d+$/.test(s)) return { error: 'Enter a number, like 0.5.' };
  const bps = Math.round(Number(s) * 100);
  if (!(bps >= 1)) return { error: 'The smallest tolerance is 0.01%.' };
  if (bps > MAX_SLIPPAGE_BPS) return { error: `The largest tolerance is ${MAX_SLIPPAGE_BPS / 100}%.` };
  return { bps };
}
/** Basis points as a safe whole number for withSlippage (BigInt refuses fractions). */
export const safeBps = (bps) => {
  const n = Math.round(Number(bps));
  return Number.isFinite(n) && n >= 0 && n <= MAX_SLIPPAGE_BPS ? n : 50;
};

// the native coin a transaction takes
/** True when the wallet cannot pay `spend` of the native coin and still keep the fee reserve. */
export const nativeShort = (spend, balance, reserve = NATIVE_RESERVE) => BigInt(spend) + reserve > BigInt(balance);

// add liquidity
// A price more than this away from the known one needs a tick.
export const FAR_PRICE = 0.05;
// A deposit that would be more than this part of the pool needs a tick: almost nothing stands behind the pool's price.
export const TINY_POOL_SHARE = 0.9;
// Fewer smallest units than this on one side cannot hold a price (one unit of a 6-decimal token is 1% of 100).
const MIN_PRICE_UNITS = 100n;
/**
 * May a deposit follow this pool? rA, rB: reserves in smallest units (0 and 0: no pool yet); empty: the API found next to nothing in
 * it; price and known: dollars for one OYS, by the pool (or by the typed amounts of a new pool) and as known elsewhere, null when
 * unknown; share: the part of the pool the deposit would be.
 * Returns { state, why }: 'new' | 'ok', 'ask' (a tick first) or 'blocked' (nothing is sent).
 */
export function depositCheck({ rA, rB, empty = false, price = null, known = null, share = 0 }) {
  const far = price > 0 && known > 0 ? Math.abs(price / known - 1) > FAR_PRICE : null;
  if (rA === 0n && rB === 0n) return far ? { state: 'ask', why: 'far' } : { state: 'new', why: '' };
  // the router divides by both reserves and refuses every deposit
  if (rA === 0n || rB === 0n) return { state: 'blocked', why: 'one-sided' };
  if (empty) {
    if (far || rA < MIN_PRICE_UNITS || rB < MIN_PRICE_UNITS) return { state: 'blocked', why: 'emptied' };
    return far === null ? { state: 'ask', why: 'leftover' } : { state: 'ok', why: '' };
  }
  if (far) return { state: 'ask', why: 'far' };
  return share > TINY_POOL_SHARE ? { state: 'ask', why: 'tiny' } : { state: 'ok', why: '' };
}

// remove liquidity
/** What `lp` pool tokens are worth now, from the pool's own reserves and supply read just before signing. */
export function removeOutputs(lp, reserve0, reserve1, supply) {
  const s = BigInt(supply);
  if (s <= 0n) throw new Error('The pool reports no pool tokens. Nothing was sent.');
  return [(BigInt(lp) * BigInt(reserve0)) / s, (BigInt(lp) * BigInt(reserve1)) / s];
}

// NFT prices
const U128 = (1n << 128n) - 1n;
/** A typed price in OYS as wei. Refuses 0, more than 18 decimals and anything above what the market stores. */
export function parseNftPrice(text) {
  const p = String(text ?? '').trim();
  if (!/^\d*\.?\d+$/.test(p)) throw new Error('Enter a price greater than 0.');
  const frac = p.includes('.') ? p.split('.')[1] : '';
  if (frac.length > 18) throw new Error('A price can have at most 18 decimals.');
  const wei = parseEther(p);
  if (wei <= 0n) throw new Error('Enter a price greater than 0.');
  if (wei > U128) throw new Error('That price is larger than the market accepts.');
  return wei;
}
const weiOf = (v) => {
  if (v == null || v === '') return null;
  try {
    return typeof v === 'bigint' ? v : /^\d+$/.test(String(v)) ? BigInt(v) : parseEther(String(v));
  } catch {
    return null;
  }
};
/**
 * A warning when a new price is under half of the collection's floor or of this NFT's last sale (a typo such as 0.1
 * for 10). `floorWei` is wei; `lastSale` is an OYS amount as the API gives it. Empty when the price looks normal.
 */
export function nftPriceWarning(wei, { floorWei, lastSale } = {}) {
  const w = BigInt(wei);
  const f = weiOf(floorWei);
  if (f != null && f > 0n && w * 2n < f) return `This is less than half of the collection's lowest price (${formatEther(f)}). Check the number before you confirm.`;
  const l = weiOf(lastSale);
  if (l != null && l > 0n && w * 2n < l) return `This is less than half of its last sale (${formatEther(l)}). Check the number before you confirm.`;
  return '';
}
/** The exact amount a buyer pays, every digit, from the wei the transaction sends. */
export const exactPrice = (wei) => formatEther(BigInt(wei));

// links named by the NFT's metadata
/** { href, host } for an https link, else null: the page never links to http, javascript: or data: addresses. */
export function httpsLink(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && u.host ? { href: u.href, host: u.host } : null;
  } catch {
    return null;
  }
}
