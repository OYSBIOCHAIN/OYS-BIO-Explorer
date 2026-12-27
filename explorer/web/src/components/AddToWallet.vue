<script setup>
import { computed, ref, nextTick, onMounted, onBeforeUnmount } from 'vue';
import Icon from './Icon.vue';
import { wallets, pickWallet, addOrSwitch, hasWallet, walletError } from '../lib/wallet.js';
import { store, toast, copy, chainName } from '../lib/store.js';
import { net, onToolHost, explorerHref } from '../lib/net.js';

// panel: the values are always on the page, no button to open them
// compact: the small pair of buttons at the top of the explorer home (25 Dec 2026); the values open in a small card
// under them and close again on Escape or a click elsewhere
const props = defineProps({ panel: Boolean, compact: Boolean });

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
// The wallet list is drawn on <body>, placed under (or, near the bottom of the window, over) the button. Inside the
// home hero it was cut off: the hero clips its content and the stats bar is stacked above it (3 Dec 2026).
const main = ref(null);
const pick = ref(null);
const pos = ref({});
function place() {
  if (!picker.value || !main.value) return;
  const r = main.value.getBoundingClientRect();
  const h = pick.value ? pick.value.offsetHeight : 0;
  const w = pick.value ? pick.value.offsetWidth : 250;
  const gap = 8;
  const below = window.innerHeight - r.bottom - gap;
  const up = h > below && r.top - gap > below;
  const left = Math.max(gap, Math.min(r.left, window.innerWidth - w - gap));
  pos.value = up
    ? { left: `${left}px`, top: 'auto', bottom: `${window.innerHeight - r.top + gap}px` }
    : { left: `${left}px`, top: `${r.bottom + gap}px`, bottom: 'auto' };
}
function close() {
  picker.value = false;
  window.removeEventListener('scroll', place, true);
  window.removeEventListener('resize', place);
  if (grow) grow.disconnect();
}
// the page above the button can still change height (late data): the list follows
const grow = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => place());
async function open() {
  picker.value = true;
  await nextTick();
  place();
  window.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('resize', place, { passive: true });
  if (grow) grow.observe(document.body);
}
function onAdd() {
  if (wallets.length > 1) (picker.value ? close() : open());
  else run();
}
function choose(w) {
  close();
  pickWallet(w.uuid);
  run();
}
const toggle = ref(null);
const outside = (e) => {
  if ((root.value && root.value.contains(e.target)) || (pick.value && pick.value.contains(e.target))) return;
  if (picker.value) close();
  if (props.compact && details.value) details.value = false;
};
const onKey = (e) => {
  if (e.key !== 'Escape') return;
  if (picker.value) {
    close();
    if (main.value) main.value.focus();
  } else if (props.compact && details.value) {
    // focus goes back to the toggle only when it was in this card; Escape in the search box keeps the caret there
    const inside = root.value && root.value.contains(document.activeElement);
    details.value = false;
    if (inside && toggle.value) toggle.value.focus();
  }
};
onMounted(() => {
  document.addEventListener('click', outside);
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  close();
  document.removeEventListener('click', outside);
  document.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div ref="root" class="atw" :class="{ 'atw-panel': props.panel, 'atw-compact': props.compact }">
    <div class="atw-row">
      <button ref="main" class="btn atw-main" type="button" :disabled="busy || !n" :aria-expanded="wallets.length > 1 ? picker : undefined" aria-haspopup="menu" @click="onAdd">
        <img src="/brand/oys-coin.svg" alt="" width="18" height="18" />
        <span v-if="busy">Check your wallet…</span>
        <span v-else>Add <span class="atw-name">{{ chainName() + ' ' }}</span>to wallet</span>
      </button>
      <button v-if="!props.panel" ref="toggle" class="btn atw-ghost" type="button" :aria-expanded="details" aria-controls="atw-values" @click="details = !details">
        Network details<Icon name="chevD" :class="{ flip: details }" />
      </button>
    </div>
    <Teleport to="body">
      <div v-if="picker" ref="pick" class="atw-pick atw-pick-float" role="menu" aria-label="Choose a wallet" :style="pos">
        <span class="atw-h">Choose a wallet</span>
        <button v-for="w in wallets" :key="w.uuid" type="button" role="menuitem" @click="choose(w)">
          <img v-if="w.icon" :src="w.icon" alt="" width="20" height="20" /><span>{{ w.name }}</span>
        </button>
      </div>
    </Teleport>
    <div v-if="details || props.panel" id="atw-values" class="atw-details">
      <p v-if="props.compact">Any EVM wallet works: MetaMask, OKX, Rabby or the OysBio Wallet. The button adds the network in one step and your wallet asks you to confirm; nothing is sent and no fee is paid. To add it by hand, use these values:</p>
      <p v-else-if="!props.panel">The button adds the network in one step. A wallet that only takes a network by hand needs these values:</p>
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
