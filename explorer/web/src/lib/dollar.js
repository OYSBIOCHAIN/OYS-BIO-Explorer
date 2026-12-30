// OysBio Dollar: USDC on Base into the reserve gives OYSD on OysBio, and OYSD given back gives USDC on Base, one for one.
// The addresses are fixed here; nothing a server answers can change where money goes.
export const DOLLAR = '0x2BEE127ECB52c13183c426657253dA8848407175';
export const RESERVE = '0x492FCAA2174e93C0d7Fd0cc7D75521aFA57756Fa';
export const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const BASE = { chainId: 8453, name: 'Base', symbol: 'ETH', walletRpc: 'https://mainnet.base.org', explorer: 'https://basescan.org' };
export const LEAST = 10_000_000n; // the contract refuses to exchange less than 10

const word = (x) => (typeof x === 'string' ? x.slice(2).toLowerCase() : BigInt(x).toString(16)).padStart(64, '0');
/// "12.5" or "1,000.50" in millionths; null when it is no amount.
export function toUnits(text) {
  const t = String(text).trim();
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,12})(?:\.(\d{1,6}))?$/.exec(t);
  return m ? BigInt(m[1].replace(/,/g, '')) * 1_000_000n + BigInt((m[2] || '').padEnd(6, '0')) : null;
}
export function money(n) {
  const s = String(BigInt(n)).padStart(7, '0'), c = s.slice(-6).replace(/0+$/, '');
  return s.slice(0, -6).replace(/\B(?=(\d{3})+$)/g, ',') + (c ? '.' + c.padEnd(2, '0') : '');
}
export const plainMoney = (n) => money(n).replace(/,/g, '');
export const payIn = (amount) => ({ to: USDC, data: '0xa9059cbb' + word(RESERVE) + word(amount) });
export const giveBack = (amount, me) => ({ to: DOLLAR, data: '0x4a219d8a' + word(amount) + word(me) + word(8453) });

/// Why this amount cannot go now, or ''. way: 'in' (USDC to OYSD) or 'out'.
export function problem(way, amount, s) {
  if (way === 'in') {
    if (s.closed) return 'Buying OYSD is not offered in your country. You can still exchange OYSD for USDC.';
    if (s.contract) return 'This account is a contract on Base. OYSD would go to the same address on OysBio, which may not be yours. Use an ordinary wallet.';
    if (s.paused) return 'New OYSD are paused for now. You can still exchange OYSD for USDC.';
  }
  if (amount === null) return '';
  if (amount < LEAST) return 'The smallest amount is 10.';
  const has = BigInt(way === 'in' ? s.usdc : s.oysd);
  if (amount > has) return `You have ${money(has)} ${way === 'in' ? 'USDC on Base' : 'OYSD'}.`;
  if (way === 'in' && amount > BigInt(s.room)) return `At most ${money(s.room)} OYSD can be created right now.`;
  if (way === 'in' && BigInt(s.eth) === 0n) return 'You need a little ETH on Base for the network fee.';
  if (way === 'out' && BigInt(s.oys) === 0n) return 'You need a little OYS for the network fee.';
  return '';
}
export async function status(address) {
  let r, j;
  try {
    r = await fetch('/api/dollar/mine', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
    j = await r.json();
  } catch { throw new Error('Your exchanges could not be read. Trying again.'); }
  if (!r.ok) throw new Error(j.error || 'Your exchanges could not be read. Trying again.');
  return j;
}
