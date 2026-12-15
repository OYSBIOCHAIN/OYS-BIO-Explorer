// Is version 2 of private transactions open? One answer for the menu, the cards, the guide and the page of version 1, so all of them change
// by themselves when it opens. Asked from the service through the explorer; the rule is in private-switch.js.
import { reactive } from 'vue';
import { api } from './api.js';
import { isTestnet } from './store.js';
import { opened } from './private-switch.js';

// Once open it stays open, so this browser remembers it: a service that does not answer for a moment does not bring version 1 back.
const KEY = 'oys_private_v2';
const kept = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export const v2 = reactive({ open: kept(), asked: false });

export function learnV2(info) {
  v2.open = opened(info);
  v2.asked = true;
  try { if (v2.open) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* a private window: asked again next time */ }
}
let going = null;
// No answer says nothing: what was known before stays.
export function askV2() {
  if (!isTestnet()) return Promise.resolve();
  going ||= api('/shielded/info').then(learnV2, () => { v2.asked = true; }).finally(() => { going = null; });
  return going;
}
