<script setup>
// The connected wallet stands on another network: said before anything is pressed, with one button that asks the wallet to
// switch. The page checks the network again on its own before every transaction (ensureChain in lib/wallet.js).
import { computed, onMounted, ref, watch } from 'vue';
import { wallet, rpcCall, addOrSwitch, walletError } from '../lib/wallet.js';
import { net } from '../lib/net.js';

const here = computed(() => net.list.find((n) => n.key === net.key) || null);
const off = ref(false);
const busy = ref(false);
const err = ref('');
async function check() {
  if (!wallet.account || !here.value) { off.value = false; return; }
  try { off.value = parseInt(await rpcCall('eth_chainId'), 16) !== Number(here.value.chainId); } catch { off.value = false; }
}
async function change() {
  busy.value = true;
  err.value = '';
  try { await addOrSwitch(); } catch (e) { err.value = walletError(e); }
  await check();
  busy.value = false;
}
onMounted(check);
watch([() => wallet.account, () => wallet.chainId], check);
</script>

<template>
  <div v-if="off" class="wn" role="status" data-test="wrong-net">
    <p><b>Your wallet is on another network.</b> This page works on {{ here.name }}. {{ err }}</p>
    <button class="btn" type="button" :disabled="busy" @click="change">{{ busy ? 'Check your wallet…' : 'Switch network' }}</button>
  </div>
</template>

<style scoped>
.wn { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 16px; margin: 0 0 12px; padding: 14px 14px 14px 18px; border-radius: 16px; background: var(--warn-soft); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.wn p { flex: 1 1 190px; margin: 0; text-wrap: pretty; }
.wn b { display: block; color: var(--warn); font-weight: 600; }
.wn .btn { flex: none; height: 44px; padding: 0 18px; border-radius: 999px; }
</style>
