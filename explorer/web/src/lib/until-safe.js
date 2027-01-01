// A page of one block or one transaction reads itself again with every new block until it is safe, so nobody has to refresh it.
import { onMounted, onUnmounted } from 'vue';
import { onBlock, store } from './store.js';

export const EVERY_MS = 6000; // without the live connection
/** `waits(data)`: is there still something to wait for? After 40 readings (too few validators online, for example) only every tenth block. */
export function untilSafe({ data, loading, reload }, waits) {
  let busy = false, n = 0, of = null, timer = null, off = null;
  const open = () => data.value && !loading.value && waits(data.value);
  async function look() {
    if (busy || document.hidden || !open()) return;
    if (of !== data.value.hash) { of = data.value.hash; n = 0; } // another block or transaction on the same page
    if (++n > 40 && n % 10) return;
    busy = true;
    try { await reload(); } finally { busy = false; }
  }
  onMounted(() => {
    off = onBlock(look);
    timer = setInterval(() => { if (!store.connected) look(); }, EVERY_MS);
    document.addEventListener('visibilitychange', look); // back on this tab: at once
  });
  onUnmounted(() => { if (off) off(); clearInterval(timer); document.removeEventListener('visibilitychange', look); });
}
/** How many blocks stand on top of block `number` now: what the server said, or more when the live head is further. */
export const onTop = (number, said) => Math.max(Number(said) || 0, (store.liveBlock || 0) - number);
