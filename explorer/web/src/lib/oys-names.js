// OysBio names of addresses on the page (23 December 2026, docs/oysbio-names.md): free, optional names of 5 to 10
// characters ("yourname") that a wallet holds on this chain. Every <Addr> without an official label asks for its address,
// the asks of a moment are sent together (GET /api/names/of, up to 20 at a time) and the answers are kept for the visit.
// A network without the names contract answers once with 404, and nothing more is asked. A name past its expiry but still
// in its grace period is marked (oysGrace): it no longer resolves and may soon belong to someone else (NAMES-11).
import { reactive } from 'vue';
import { api } from './api.js';
import { apiBase } from './net.js';

export const oysNames = reactive({}); // address -> name or null
export const oysGrace = reactive({}); // address -> true while its name is in the grace period
const RE = /^0x[0-9a-f]{40}$/;
const queue = new Set();
let timer = 0;
let off = false;

async function flush() {
  timer = 0;
  const list = [...queue].slice(0, 20);
  for (const a of list) queue.delete(a);
  if (queue.size) timer = setTimeout(flush, 150);
  if (!list.length) return;
  try {
    const r = await api(`/names/of?addresses=${list.join(',')}`);
    for (const a of list) {
      const n = r && r.names && r.names[a];
      oysNames[a] = (n && n.name) || null;
      if (n && n.name && n.grace) oysGrace[a] = true; else delete oysGrace[a];
    }
  } catch (e) {
    if (e.status === 404) off = true;
    for (const a of list) oysNames[a] = null;
  }
}

export function wantName(address) {
  const a = String(address || '').toLowerCase();
  if (off || !RE.test(a) || a in oysNames || queue.has(a)) return;
  queue.add(a);
  if (!timer) timer = setTimeout(flush, 150);
}

// after a register, renew or release on this page
export function forgetName(address) {
  delete oysNames[String(address || '').toLowerCase()];
  delete oysGrace[String(address || '').toLowerCase()];
}

// The names contract of this page's network, read once from /api/names of that network (never a fixed address, so the
// Mainnet and the Testnet each use their own). '' while unknown or when the network has no names contract.
// buyGuard and buyGuardMarket (OYS-1172, round 5): the name buy guard the server names for this Names contract and the market
// it buys on ('' when the network has none yet); the market pages compare it with the pinned one before they use it.
export const namesInfo = reactive({ contract: '', base: '', buyGuard: '', buyGuardMarket: '' });
let namesAsk = null;
export function loadNamesContract() {
  const base = apiBase();
  if (namesInfo.base === base) return Promise.resolve(namesInfo.contract);
  if (!namesAsk || namesAsk.base !== base) {
    let guard = null;
    const p = api('/names')
      .then((n) => {
        const g = n && n.buyGuard;
        guard = g && RE.test(String(g.address || '').toLowerCase()) && RE.test(String(g.market || '').toLowerCase()) ? { address: g.address.toLowerCase(), market: g.market.toLowerCase() } : null;
        return n && n.available && typeof n.contract === 'string' && RE.test(n.contract.toLowerCase()) ? n.contract.toLowerCase() : '';
      })
      .catch((e) => (e && e.status === 404 ? '' : null))
      .then((c) => {
        if (apiBase() === base && c != null) { namesInfo.contract = c; namesInfo.base = base; }
        if (apiBase() === base && c != null) { namesInfo.buyGuard = (c && guard && guard.address) || ''; namesInfo.buyGuardMarket = (c && guard && guard.market) || ''; }
        if (namesAsk && namesAsk.p === p) namesAsk = null;
        return c || '';
      });
    namesAsk = { base, p };
  }
  return namesAsk.p;
}
// whether an address is this network's names contract (false until loadNamesContract has answered)
export const isNamesContract = (a) => !!namesInfo.contract && String(a || '').toLowerCase() === namesInfo.contract;
