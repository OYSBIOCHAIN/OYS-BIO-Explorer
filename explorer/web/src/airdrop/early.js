// Which steps of the role Early are done. One button sends the visitor to Discord's own page; after that our Discord bot reads the steps
// (in the server, human check, X account, follow), and the page asks it with a random key that only this browser holds.
import { reactive, watch } from 'vue';
import { joined, load, s } from './state.js';

const API = 'https://oys.bio/verify/early/site/', KEY = 'oys-airdrop-early', EVERY = 20_000;
export const WORDS = {
  none: 'Your Discord account has no X account yet. In Discord open User Settings, Connections, and add X. Then connect again.',
  used: 'This X account already holds a number with another member. One X account counts once.',
  kept: 'Your Discord account already holds a number with another address. It cannot be moved.',
  other: 'Your Discord account was connected with another address. Connect again to use this one.',
  address: 'This address already holds a number with another member.',
  x: 'This X account already had a number with another Discord account.',
  again: 'You had a number with another address. Only that one can come back.',
  full: 'All numbers are given.',
  denied: 'Discord gave no permission, and nothing was changed.',
  net: 'Several people have connected from your network today. Try again tomorrow, or from another connection.',
  vpn: 'Please switch off your VPN or proxy for this step, then try again. Afterwards you can switch it on again.',
  slow: 'That was a lot of requests. Please wait a minute.',
  trouble: 'Discord did not answer. Please try again in a minute.',
};
export const e = reactive({ key: '', busy: false, r: null, msg: '', back: false });

const kept = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && /^[\w-]{43}$/.test(v.k) ? v : null; } catch { return null; } };
const keep = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* connected again next time */ } };
async function ask(what, body) {
  const r = await fetch(API + what, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error('no'), { why: WORDS[j.error] ? j.error : 'trouble' });
  return j;
}

export async function connect() {
  e.busy = true;
  e.msg = '';
  try {
    const { go, key } = await ask('begin', { address: s.row.address });
    if (!/^https:\/\/discord\.com\/oauth2\/authorize\?/.test(go) || !/^[\w-]{43}$/.test(key)) throw new Error('no');
    keep({ k: key, a: s.row.address.toLowerCase() });
    location.assign(go);
  } catch (x) { e.msg = WORDS[x.why] || WORDS.trouble; e.busy = false; }
}
let asking = false;
export async function look() {
  const v = kept();
  e.key = v && joined.value && v.a === s.row.address.toLowerCase() ? v.k : '';
  if (!e.key) { e.r = null; return; }
  if (asking) return;
  asking = true;
  const a = s.row.address;
  try {
    const r = await ask('state', { key: e.key, address: a }), had = e.r && e.r.n;
    if (!s.row || s.row.address !== a) return; // another address meanwhile
    if (!r.known) { keep(null); e.key = ''; e.r = null; } else { e.r = r; if (WORDS[r.why]) e.msg = WORDS[r.why]; else if (r.x) e.msg = ''; }
    if (r.n && !had && !s.row.early) setTimeout(() => load(true), 70_000); // the explorer hears the number within a minute
  } catch { /* the next look */ } finally { asking = false; }
}
/** While a page with the steps is open: now, when the visitor comes back from Discord or X, and every 20 seconds until the number is there. */
export function follow() {
  const came = /^#early=([a-z]{2,8})$/.exec(location.hash);
  if (came) { e.back = true; e.msg = came[1] === 'done' ? '' : WORDS[came[1]] || WORDS.trouble; history.replaceState(history.state, '', location.pathname + location.search); }
  const see = () => { if (document.visibilityState === 'visible' && !(e.r && e.r.n && !e.r.resting)) look(); };
  const off = watch(() => s.row && s.row.address, () => look(), { immediate: true }), timer = setInterval(see, EVERY);
  document.addEventListener('visibilitychange', see);
  return () => { off(); clearInterval(timer); document.removeEventListener('visibilitychange', see); };
}
