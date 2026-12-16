// Is version 2 of private transactions open on the network of this page? One answer for the menu, the cards, the guide and the page of version 1,
// so all of them change by themselves when it opens. Asked from the service through the explorer; the rule is in private-switch.js.
import { computed, reactive } from 'vue';
import { api } from './api.js';
import { isTestnet } from './store.js';
import { opened } from './private-switch.js';

// Once open it stays open, so this browser remembers it: a service that does not answer for a moment does not bring version 1 back. Both networks
// share one site, so each has its own note.
const key = () => (isTestnet() ? 'oys_private_v2' : 'oys_private_v2_mainnet');
const kept = () => { try { return localStorage.getItem(key()) === '1'; } catch { return false; } };
// region: { country, allowed } on the Mainnet, where it is not offered everywhere; leaving: the trial there is over
export const v2 = reactive({ open: false, asked: false, region: null, leaving: false });
// what the Mainnet shows in its menu and on its first page: open, and offered where the visitor is (who holds something in there elsewhere
// finds the page by its address, for the way out)
export const offeredV2 = computed(() => v2.open && v2.region?.allowed === true);
// the trial is over: everybody is shown the way out, in every country
export const leavingV2 = computed(() => v2.open && v2.leaving);
let from = null; // the network the answer is for: known once the page knows its own
export function look() { const k = key(); if (from !== k) { from = k; v2.open = kept(); } }

export function learnV2(info) {
  look();
  v2.open = opened(info, isTestnet() ? 69798 : 69797);
  v2.region = info?.region ?? null;
  v2.leaving = info?.leaving === true;
  v2.asked = true;
  try { if (v2.open) localStorage.setItem(key(), '1'); else localStorage.removeItem(key()); } catch { /* a private window: asked again next time */ }
}
let going = null;
// No answer says nothing: what was known before stays.
export function askV2() {
  look();
  going ||= api('/shielded/info').then(learnV2, () => { v2.asked = true; }).finally(() => { going = null; });
  return going;
}
