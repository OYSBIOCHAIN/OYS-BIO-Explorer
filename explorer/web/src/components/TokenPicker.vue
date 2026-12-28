<script setup>
// Choose a token: the list from the DEX (native coin first, then by balance), search by name or symbol, or paste a
// contract address to read an unlisted token from the chain.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import TokenIcon from './TokenIcon.vue';
import { dex, fromUnits, num, importToken } from '../lib/dex.js';
import { wallet } from '../lib/wallet.js';
import { useDialog } from '../nft/dialog.js';

const props = defineProps({ exclude: { type: String, default: '' } });
const emit = defineEmits(['pick', 'close']);
const q = ref('');
const err = ref('');
const busy = ref(false);
const input = ref(null);
const box = ref(null);
useDialog(box); // Tab stays inside, the page behind does not scroll, closing gives the focus back to the button that opened it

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
  <Teleport to="body">
  <div class="tp-veil" @click.self="emit('close')">
    <div ref="box" class="tp" role="dialog" aria-modal="true" aria-label="Choose a token" data-test="token-picker">
      <div class="tp-h">
        <h3>Choose a token</h3>
        <button class="tp-x" type="button" aria-label="Close" @click="emit('close')">✕</button>
      </div>
      <input ref="input" v-model="q" class="tp-q" type="text" aria-label="Search tokens by name, symbol or address" spellcheck="false" autocomplete="off" placeholder="Search by name, symbol or paste an address" data-test="token-search">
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
  </Teleport>
</template>

<style scoped>
.tp-veil { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 20px; background: rgba(1, 10, 9, .74); }
.tp { width: min(460px, 100%); max-height: min(660px, calc(100dvh - 40px)); display: flex; flex-direction: column; border: 1px solid var(--hair-2); border-radius: 29px; background: var(--pop); color: var(--t1); box-shadow: 0 40px 90px -30px #000; overflow: hidden; }
.tp-h { display: flex; align-items: center; justify-content: space-between; padding: 20px 18px 14px 24px; }
.tp-h h3 { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.tp-x { width: 40px; height: 40px; display: grid; place-items: center; border: 1px solid var(--hair-2); border-radius: 50%; background: none; color: var(--t2); font-size: var(--fs-small); cursor: pointer; transition: color .2s, background-color .2s; }
.tp-x:hover { background: var(--fill-2); color: var(--t1); }
.tp-q { flex: none; margin: 0 18px 12px; height: 50px; padding: 0 18px; border-radius: 16px; border: 1px solid var(--hair-2); background: rgba(2, 14, 13, .4); color: var(--t1); font: 400 var(--fs-small) var(--font); text-overflow: ellipsis; outline: none; }
.tp-q::placeholder { color: var(--t3); }
.tp-q:focus { border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.tp-list { list-style: none; margin: 0; padding: 4px 10px 12px; overflow-y: auto; border-top: 1px solid var(--hair); }
.tp-list button { width: 100%; display: flex; align-items: center; gap: 14px; padding: 11px 14px; border: 0; border-radius: 16px; background: none; color: var(--t1); text-align: left; cursor: pointer; transition: background-color .15s; }
.tp-list button:hover, .tp-list button:focus-visible { background: var(--fill-2); outline: none; }
.tp-n { display: grid; min-width: 0; flex: 1; gap: 1px; }
.tp-n b { font: 500 var(--fs-body)/var(--lh-body) var(--display); letter-spacing: var(--ls-body); }
.tp-n small { color: var(--t3); font-size: var(--fs-small); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tp-unl { justify-self: start; margin-top: 4px; padding: 2px 9px; border-radius: 999px; background: var(--warn-soft); color: var(--warn); font: 500 var(--fs-label) var(--font); }
.tp-b { font-size: var(--fs-small); color: var(--t2); font-variant-numeric: tabular-nums; }
.tp-add, .tp-none, .tp-err { margin: 0; padding: 18px 24px 22px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.tp-add { display: grid; gap: 14px; border-top: 1px solid var(--hair); }
.tp-add p { margin: 0; }
.tp-add .btn { height: 46px; justify-content: center; border-radius: 999px; }
.tp-err { color: var(--bad); padding-top: 0; }
</style>
