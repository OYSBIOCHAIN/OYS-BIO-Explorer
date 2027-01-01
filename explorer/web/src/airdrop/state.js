// What the pages of airdrop.oys.bio share: the season as the server tells it and the one address this visitor looks at. Both are read
// once and kept while the visitor moves between the pages. The plan itself stands in lib/airdrop-plan.js, so every page tells it even
// when the server is silent.
import { computed, reactive, ref } from 'vue';
import { api } from '../lib/api.js';
import { tasksApi } from '../lib/net.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { RULES, SEASON, codeOf, isAddress, months, weekBlocks } from '../lib/airdrop-plan.js';

const KEY = 'oys-airdrop', CODE = 'oys-airdrop-code';
const NO_ANSWER = /^(failed to fetch|load failed|networkerror)|did not answer|timed? ?out/i;
export const words = (e) => (NO_ANSWER.test(e.message) ? 'The server did not answer. This is usually over in a moment.' : e.message);
export const mining = ref(''); // 'on' while the miner of the page Mining works, 'waits' until the next day
export const miner = ref(''); // the address written on the page Mining, for its place on the leaderboard
export const s = reactive({ info: null, row: null, loading: true, down: '', busy: false, invite: '', forgot: false }); // forgot: the visitor asked for another address, so the one of the wallet is not taken by itself

export const open = computed(() => !!s.info && s.info.enabled);
export const canJoin = computed(() => open.value && s.info.join.open);
export const phase = computed(() => (!open.value ? '' : s.info.over ? 'over' : s.info.started ? 'on' : 'before'));
export const season = computed(() => (open.value && s.info.season) || SEASON);
export const rules = computed(() => ({ ...RULES, ...((open.value && s.info.rules) || {}) }));
export const joined = computed(() => !!(s.row && s.row.joined));
export const thisWeek = computed(() => (s.row && s.row.weeks.find((w) => w.week === s.row.week)) || { days: 0, products: [], points: 0, mined: 0 });
export const blocks = computed(() => (joined.value ? weekBlocks(s.row, rules.value.weeks) : []));
export const counted = computed(() => blocks.value.filter((b) => b.points).length);
export const checks = computed(() => (joined.value ? months(season.value, rules.value, s.row.checks.done, Date.now() / 1000, s.row.joined) : []));
export const needed = computed(() => joined.value && s.row.checks.needed); // also in the seven days after the season
export const usedNow = (t) => phase.value === 'on' && thisWeek.value.products.includes(t.name);
export const doneOnce = (t) => joined.value && s.row.once.includes(t.task);
export const day = (ts) => new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
export const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 });

const keep = (store, k, v) => { try { if (v) globalThis[store].setItem(k, v); else globalThis[store].removeItem(k); } catch { /* asked again next time */ } };
const kept = (store, k) => { try { return globalThis[store].getItem(k) || ''; } catch { return ''; } };

/** Reads one address. Returns the answer of the server; throws with words for the visitor. */
export async function look(address) {
  const a = String(address || '').trim();
  if (!isAddress(a)) throw new Error('Paste a whole address: 0x and 40 characters.');
  s.busy = true;
  try {
    const r = await api(`/tasks/${a}`, tasksApi());
    if (r.joined) { s.row = r; s.forgot = false; keep('localStorage', KEY, a); }
    return r;
  } catch (e) { throw new Error(words(e)); } finally { s.busy = false; }
}
export function forget() { s.row = null; s.forgot = true; keep('localStorage', KEY, ''); }
/** An invitation code from ?i= stays for this visit, on whatever page the visitor joins in the end. */
export function takeCode(q) {
  const c = codeOf(q);
  if (c) keep('sessionStorage', CODE, c);
  s.invite = c || codeOf(kept('sessionStorage', CODE));
}

let reading = null;
export function load(again = false) {
  if (reading && !again) return reading;
  s.loading = true;
  s.down = '';
  return (reading = (async () => {
    try {
      s.info = await api('/tasks', tasksApi());
      const a = kept('localStorage', KEY);
      if (s.info.enabled && (isAddress(a) || wallet.account)) await look(isAddress(a) ? a : wallet.account);
    } catch (e) { s.down = words(e); reading = null; } finally { s.loading = false; }
  })());
}
export const wake = () => restoreAccount().catch(() => {});
