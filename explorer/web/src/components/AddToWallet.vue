<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import Icon from './Icon.vue';
import { wallets, pickWallet, addOrSwitch, hasWallet, walletError } from '../lib/wallet.js';
import { store, toast, copy, chainName } from '../lib/store.js';
import { net, onToolHost, explorerHref } from '../lib/net.js';

const picker = ref(false);
const details = ref(false);
const busy = ref(false);
const root = ref(null);
const n = computed(() => store.stats && store.stats.network);
const others = computed(() => net.list.filter((x) => x.key !== net.key && x.publicRpcUrl));
const rows = computed(() =>
  n.value
    ? [
        ['Network name', n.value.name],
        ['RPC URL', n.value.publicRpcUrl],
        ...(n.value.publicRpcUrls || []).slice(1).map((u, i) => [`Backup RPC URL${i ? ` ${i + 1}` : ''}`, u]),
        ['Chain ID', String(n.value.chainId)],
        ['Currency symbol', n.value.symbol],
        ['Block explorer', onToolHost() ? explorerHref('/') : location.origin + net.path + '/'],
      ]
    : [],
);

async function run(target) {
  busy.value = true;
  try {
    const r = await addOrSwitch(target);
    const name = target ? target.name : chainName();
    toast(r === 'added' ? `${name} added to your wallet` : `Your wallet is now on ${name}`);
  } catch (e) {
    toast(walletError(e));
    if (!hasWallet()) details.value = true;
  } finally {
    busy.value = false;
  }
}
function onAdd() {
  if (wallets.length > 1) picker.value = !picker.value;
  else run();
}
function choose(w) {
  picker.value = false;
  pickWallet(w.uuid);
  run();
}
const outside = (e) => {
  if (picker.value && root.value && !root.value.contains(e.target)) picker.value = false;
};
onMounted(() => document.addEventListener('click', outside));
onBeforeUnmount(() => document.removeEventListener('click', outside));
</script>

<template>
  <div ref="root" class="atw">
    <div class="atw-row">
      <button class="btn atw-main" type="button" :disabled="busy || !n" :aria-expanded="wallets.length > 1 ? picker : undefined" @click="onAdd">
        <img src="/brand/oys-coin.svg" alt="" width="18" height="18" />
        <span v-if="busy">Check your wallet…</span>
        <span v-else>Add <span class="atw-name">{{ chainName() + ' ' }}</span>to wallet</span>
      </button>
      <button class="btn atw-ghost" type="button" :aria-expanded="details" @click="details = !details">
        Network details<Icon name="chevD" :class="{ flip: details }" />
      </button>
    </div>
    <div v-if="picker" class="atw-pick" role="menu">
      <span class="atw-h">Choose a wallet</span>
      <button v-for="w in wallets" :key="w.uuid" type="button" role="menuitem" @click="choose(w)">
        <img v-if="w.icon" :src="w.icon" alt="" width="20" height="20" /><span>{{ w.name }}</span>
      </button>
    </div>
    <div v-if="details" class="atw-details">
      <p>The button adds the network in one step. A wallet that only takes a network by hand needs these values:</p>
      <dl>
        <div v-for="[k, v] in rows" :key="k">
          <dt>{{ k }}</dt>
          <dd>
            <span class="mono">{{ v }}</span>
            <button class="atw-copy" type="button" :aria-label="`Copy ${k}`" :title="`Copy ${k}`" @click="copy(v)"><Icon name="copy" /></button>
          </dd>
        </div>
      </dl>
      <div v-if="others.length" class="atw-others">
        <span>Other network:</span>
        <button v-for="o in others" :key="o.key" type="button" :disabled="busy" @click="run(o)">Add {{ o.name }}</button>
      </div>
    </div>
  </div>
</template>
