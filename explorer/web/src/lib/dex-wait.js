// Is the balance on the ticket the one of the connected account, still being read, or not read at all? Without this the
// ticket says "Balance 0" and "Not enough" while the server has not answered yet. For the eye only: nothing here is signed.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { dex, loadAccount } from './dex.js';
import { wallet } from './wallet.js';

export function useBalanceState() {
  const known = computed(() => !wallet.account || dex.loadedFor === wallet.account);
  const late = ref(false); // no answer after 8 seconds: a button to read it again
  let timer;
  watch(known, (k) => {
    clearTimeout(timer);
    late.value = false;
    if (!k) timer = setTimeout(() => { late.value = true; }, 8000);
  }, { immediate: true });
  onBeforeUnmount(() => clearTimeout(timer));
  async function again() {
    late.value = false;
    await loadAccount().catch(() => {});
    late.value = !known.value;
  }
  return { known, late, again };
}
