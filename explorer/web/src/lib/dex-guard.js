// Plain checks for the DEX (Swap, Trade, Liquidity, Bridge) and NFT market pages, from the review of 22 December 2026
// (DN2-DN12). No Vue and no network here, so explorer/test/dex-nft-guard.test.mjs can test every rule on its own.
import { parseEther, formatEther } from 'viem';

// What a native-coin payment leaves in the wallet for the network fee (0.05 OYS), the same as "Max" on the Swap ticket.
export const NATIVE_RESERVE = 5n * 10n ** 16n;
// The highest slippage tolerance the page accepts (15%); above 5% the ticket shows a warning.
export const MAX_SLIPPAGE_BPS = 1500;
export const WARN_SLIPPAGE_BPS = 500;

const lc = (v) => String(v || '').toLowerCase();

// ---- which tokens and pools the page trusts on its own (DN2, DN7, DN8) ----
// A token is trusted when the OysBio list names it, when it is the native coin, or when it is WOYS. Anyone can create a
// pool or a token with any name, so only trusted ones are chosen by default, matched by symbol or used as a middle hop.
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
  return trusted.find((p) => lc(p.base) === lc(woys) && /USD/i.test(quoteSymbol(p))) || trusted[0] || null;
}

/** A trusted token by symbol (?token=, ?to=): a symbol alone never selects a token the OysBio list does not name. */
export const trustedBySymbol = (tokens, symbol, woys) =>
  (tokens || []).find((t) => trustedToken(t, woys) && String(t.symbol || '').toLowerCase() === lc(symbol)) || null;

// ---- slippage (DN9) ----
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

// ---- the native coin a transaction takes (DN4, DN10) ----
/** True when the wallet cannot pay `spend` of the native coin and still keep the fee reserve. */
export const nativeShort = (spend, balance, reserve = NATIVE_RESERVE) => BigInt(spend) + reserve > BigInt(balance);

// ---- remove liquidity (DN3) ----
/** What `lp` pool tokens are worth now, from the pool's own reserves and supply read just before signing. */
export function removeOutputs(lp, reserve0, reserve1, supply) {
  const s = BigInt(supply);
  if (s <= 0n) throw new Error('The pool reports no pool tokens. Nothing was sent.');
  return [(BigInt(lp) * BigInt(reserve0)) / s, (BigInt(lp) * BigInt(reserve1)) / s];
}

// ---- NFT prices (DN5, DN11) ----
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

// ---- links named by the NFT's metadata (DN12) ----
/** { href, host } for an https link, else null: the page never links to http, javascript: or data: addresses. */
export function httpsLink(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && u.host ? { href: u.href, host: u.host } : null;
  } catch {
    return null;
  }
}
