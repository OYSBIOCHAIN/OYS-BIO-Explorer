<script setup>
// Choose a token: the list from the DEX (native coin first, then by balance), search by name or symbol, or paste a
// contract address to read an unlisted token from the chain.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import TokenIcon from './TokenIcon.vue';
import { dex, fromUnits, num, importToken } from '../lib/dex.js';
import { wallet } from '../lib/wallet.js';

const props = defineProps({ exclude: { type: String, default: '' } });
const emit = defineEmits(['pick', 'close']);
const q = ref('');
const err = ref('');
const busy = ref(false);
const input = ref(null);

const bal = (t) => Number(fromUnits(dex.balances[t.address] || 0, t.decimals));
const list = computed(() => {
  const s = q.value.trim().toLowerCase();
  return (dex.info && dex.info.enabled ? dex.info.tokens : [])
    .filter((t) => !s || t.symbol.toLowerCase().includes(s) || String(t.name || '').toLowerCase().includes(s) || t.address === s)
    .sort((a, b) => (b.native ? 1 : 0) - (a.native ? 1 : 0) || (b.listed ? 1 : 0) - (a.listed ? 1 : 0) || bal(b) - bal(a) || a.symbol.localeCompare(b.symbol));
});
const pasted = computed(() => /^0x[0-9a-fA-F]{40}$/.test(q.value.trim()) && !list.value.length);

async function addPasted() {
  busy.value = true;
  err.value = '';
  try {
    emit('pick', (await importToken(q.value.trim())).address);
  } catch (e) {
    err.value = e.shortMessage || e.message;
  } finally {
    busy.value = false;
  }
}
const onKey = (e) => { if (e.key === 'Escape') emit('close'); };
onMounted(async () => {
  document.addEventListener('keydown', onKey);
  await nextTick();
  input.value && input.value.focus();
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="tp-veil" @click.self="emit('close')">
    <div class="tp" role="dialog" aria-modal="true" aria-label="Choose a token" data-test="token-picker">
      <div class="tp-h">
        <h3>Choose a token</h3>
        <button class="btn icon-only sm" type="button" aria-label="Close" @click="emit('close')">✕</button>
      </div>
      <input ref="input" v-model="q" class="tp-q" type="text" spellcheck="false" autocomplete="off" placeholder="Search by name, symbol or paste an address" data-test="token-search">
      <ul class="tp-list">
        <li v-for="t in list" :key="t.address">
          <button type="button" :data-token="t.symbol" :title="t.address === exclude ? 'Chosen on the other side: picking it swaps the two' : undefined" @click="emit('pick', t.address)">
            <TokenIcon :token="t" :size="32" />
            <span class="tp-n"><b>{{ t.symbol }}</b><small>{{ t.native ? 'Native coin' : t.wrapped ? 'Wrapped native coin' : t.name }}<template v-if="t.test"> · test asset</template><template v-if="t.imported"> · added by you</template><template v-if="t.address === exclude"> · on the other side</template></small><em v-if="!t.listed && !t.native" class="tp-unl">Not listed</em></span>
            <span v-if="wallet.account" class="tp-b mono">{{ num(bal(t)) }}</span>
          </button>
        </li>
      </ul>
      <div v-if="pasted" class="tp-add">
        <p>This address is not in the list. Read the token from the chain? Anyone can create a token with any name: check the address on the explorer first.</p>
        <button class="btn" type="button" :disabled="busy" data-test="use-pasted" @click="addPasted">{{ busy ? 'Reading…' : 'Use this token' }}</button>
      </div>
      <p v-else-if="!list.length" class="tp-none">No token matches. Paste the contract address to use another token.</p>
      <p v-if="err" class="tp-err">{{ err }}</p>
    </div>
  </div>
</template>

<style scoped>
.tp-veil { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 20px; background: color-mix(in srgb, var(--text) 32%, transparent); }
.tp { width: min(440px, 100%); max-height: min(640px, calc(100dvh - 40px)); display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: 18px; box-shadow: var(--shadow); overflow: hidden; }
.tp-h { display: flex; align-items: center; justify-content: space-between; padding: 18px 20px 10px; }
.tp-h h3 { margin: 0; font: 600 18px/1.2 var(--display); letter-spacing: -0.02em; }
.tp-q { margin: 0 20px 10px; height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font: 500 14px var(--font); outline: none; }
.tp-q:focus { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-soft); }
.tp-list { list-style: none; margin: 0; padding: 0 8px 8px; overflow-y: auto; }
.tp-list button { width: 100%; display: flex; align-items: center; gap: 12px; padding: 10px 12px; border: 0; border-radius: 12px; background: none; color: var(--text); text-align: left; cursor: pointer; }
.tp-list button:hover, .tp-list button:focus-visible { background: var(--surface-2); outline: none; }
.tp-n { display: grid; min-width: 0; flex: 1; }
.tp-n b { font: 600 15px/1.2 var(--font); }
.tp-n small { color: var(--text-3); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tp-unl { justify-self: start; margin-top: 3px; padding: 1px 7px; border-radius: 6px; background: var(--warn-soft); color: var(--warn); font: 600 11px var(--font); font-style: normal; }
.tp-b { font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.tp-add, .tp-none, .tp-err { margin: 0; padding: 12px 20px 18px; font-size: 13px; color: var(--text-2); }
.tp-add { display: grid; gap: 10px; border-top: 1px solid var(--border); }
.tp-add p { margin: 0; }
.tp-err { color: var(--bad); padding-top: 0; }
</style>
