export const group = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const pct = (a, b, d = 2) => (Number(b) ? ((Number(a) / Number(b)) * 100).toFixed(d) + '%' : '—');

export function units(raw, decimals = 18, maxFrac = 6) {
  if (raw == null) return '—';
  const v = BigInt(raw);
  if (decimals == null) return group(v.toString());
  const base = 10n ** BigInt(decimals);
  const int = v / base;
  const frac = (v % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  if (int === 0n && !frac && v > 0n) return '<0.' + '0'.repeat(Math.max(0, maxFrac - 1)) + '1';
  return group(int.toString()) + (frac ? '.' + frac : '');
}

export function compact(n) {
  const x = Number(n);
  if (x >= 1e9) return (x / 1e9).toFixed(x >= 1e10 ? 0 : 2).replace(/\.0+$/, '') + 'B';
  if (x >= 1e6) return (x / 1e6).toFixed(x >= 1e7 ? 0 : 2).replace(/\.0+$/, '') + 'M';
  if (x >= 1e4) return (x / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return group(Math.round(x));
}

export function gwei(wei) {
  if (wei == null) return '—';
  const g = Number(BigInt(wei)) / 1e9;
  if (g === 0) return '0 Gwei';
  if (g < 0.0001) return group(BigInt(wei).toString()) + ' wei';
  return g.toLocaleString('en-US', { maximumFractionDigits: g < 1 ? 6 : 2 }) + ' Gwei';
}

export function burned(weiFloat) {
  const v = Number(weiFloat) / 1e18;
  if (!v) return '0';
  if (v < 0.000001) return '<0.000001';
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function ago(ts, now = Date.now()) {
  if (!ts) return '—';
  const s = Math.max(0, Math.floor(now / 1000 - ts));
  if (s < 5) return 'just now';
  if (s < 60) return s + ' secs ago';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' hr ago';
  const d = Math.floor(s / 86400);
  return d === 1 ? '1 day ago' : d + ' days ago';
}

export const utc = (ts) => (ts ? new Date(ts * 1000).toUTCString().replace('GMT', 'UTC') : '—');
// "27 May 2027" (UTC), for lock and unlock dates.
export const dateText = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
// A lock length in days as words: "3 months", "1 year", "2 years", "14 days".
export const lockText = (d) => {
  if (d >= 365) { const y = Math.round(d / 365); return `${y} year${y > 1 ? 's' : ''}`; }
  if (d >= 28) { const m = Math.round(d / 30.4); return `${m} month${m > 1 ? 's' : ''}`; }
  return `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'}`;
};
export const short = (h, a = 10, b = 8) => (h && h.length > a + b + 1 ? h.slice(0, a) + '…' + h.slice(-b) : h || '');
// A staked validator's name as the pages show it: without a validator number (the pages do not number validators, decided
// 20 December 2026; the API keeps the name as it stands on the chain, as /api/validators does) and without the company form
// in brackets. The Company's own Testnet validator was registered with both, and the staking contract cannot rename it.
export const validatorName = (s) => String(s ?? '').replace(/\bValidator\s+\d+\b/g, 'Validator').replace(/\(PT,\s*/g, '(').replace(/\s*\(PT\)/g, '').trim();
export const dayLabel = (ts, long) =>
  new Date(ts * 1000).toLocaleDateString('en-US', long ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const AV_COLORS = ['#0e6e69', '#2bb39a', '#65ae0e', '#0b3a36', '#4f8fc0', '#d9a33a', '#7a6fc4', '#c9e98a'];
const avCache = new Map();
export function avatarStyle(addr) {
  const key = (addr || '').toLowerCase();
  if (!avCache.has(key)) {
    let h = hashStr(key);
    const next = () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
      h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
      return (h ^ (h >>> 16)) >>> 0; // unsigned: a negative value gave a negative index and a black avatar
    };
    const a = next() % AV_COLORS.length;
    const b = (a + 1 + (next() % (AV_COLORS.length - 1))) % AV_COLORS.length;
    const ang = (next() % 12) * 30;
    const ring = 9 + (next() % 4) * 2;
    const dot = next() % 3 === 0;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' fill='${AV_COLORS[a]}'/>` +
      `<path d='M-10 20 H50 V50 H-10 Z' fill='${AV_COLORS[b]}' transform='rotate(${ang} 20 20)'/>` +
      `<circle cx='20' cy='20' r='${ring}' fill='none' stroke='#ffffff' stroke-opacity='.6' stroke-width='1.4'/>` +
      (dot ? `<circle cx='20' cy='20' r='2.4' fill='#ffffff' fill-opacity='.75'/>` : '') + '</svg>';
    avCache.set(key, { backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, backgroundSize: 'cover' });
  }
  return avCache.get(key);
}
export function tokenAvatar(t) {
  const text = ((t.symbol || t.name || '?').replace(/[^A-Za-z0-9]/g, '') || '?').slice(0, 3).toUpperCase();
  const col = AV_COLORS[hashStr(t.address || t.token || '') % AV_COLORS.length];
  return { text, style: { background: col } };
}

export function plain(v) {
  if (v == null) return '';
  if (typeof v === 'object') return JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
  return String(v);
}
