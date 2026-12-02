// ENS names of addresses on the page (2 December 2026): every <Addr> without an official label asks for its address,
// the asks of a moment are sent together (GET /api/ens/names, up to 50 at a time) and the answers are kept for the visit.
// A name is the owner's own choice on Ethereum (and resolves back to the address), so pages show it as an ENS name,
// never as an OysBio label.
import { reactive } from 'vue';
import { api } from './api.js';

export const ensNames = reactive({});
const RE = /^0x[0-9a-f]{40}$/;
const queue = new Set();
let timer = 0;

async function flush() {
  timer = 0;
  const list = [...queue].slice(0, 50);
  for (const a of list) queue.delete(a);
  if (queue.size) timer = setTimeout(flush, 150);
  if (!list.length) return;
  try {
    const r = await api(`/ens/names?addresses=${list.join(',')}`);
    for (const a of list) ensNames[a] = (r && r.names && r.names[a]) || null;
  } catch {
    for (const a of list) ensNames[a] = null;
  }
}

export function wantEns(address) {
  const a = String(address || '').toLowerCase();
  if (!RE.test(a) || a in ensNames || queue.has(a)) return;
  queue.add(a);
  if (!timer) timer = setTimeout(flush, 150);
}
