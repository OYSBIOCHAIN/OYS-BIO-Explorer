<script setup>
// Checkout for one NFT: what it is, what you pay, where the money goes; then one transaction from the wallet.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import NImg from './NImg.vue';
import NMark from './NMark.vue';
import { img, buy, marketError, collectionOf, exactPrice, loadCollections } from '../lib.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { explorerHref } from '../../lib/net.js';
import { short } from '../../lib/format.js';

const props = defineProps({ item: { type: Object, required: true }, market: { type: String, required: true }, coin: { type: String, default: 'OYS' }, feeBps: { type: Number, default: 200 }, colName: { type: String, default: '' } });
const emit = defineEmits(['close', 'done']);
const step = ref('');
const err = ref('');
const tx = ref('');
const box = ref(null);
// the exact amount the transaction sends, every digit, not a rounded copy (DN5)
const pay = computed(() => (props.item.priceWei != null ? exactPrice(props.item.priceWei) : '—'));
// who made the contract: the verified mark and its address, since anyone can copy a collection's name (DN6)
const col = computed(() => collectionOf(props.item.collection) || { address: props.item.collection });

async function go() {
  err.value = '';
  try {
    if (!wallet.account) await connect();
    tx.value = await buy(props.market, props.item, (s) => (step.value = s));
    step.value = '';
    emit('done', tx.value);
  } catch (e) {
    step.value = '';
    err.value = e && e.code === 4001 ? walletError(e) : marketError(e);
  }
}
const onKey = (e) => { if (e.key === 'Escape' && !step.value) emit('close'); };
onMounted(() => {
  document.addEventListener('keydown', onKey);
  loadCollections().catch(() => {});
  const b = box.value && box.value.querySelector('.pg-cta');
  if (b) b.focus();
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
<div class="n-modal" role="dialog" aria-modal="true" aria-labelledby="n-buy-h" @click.self="!step && emit('close')">
    <div ref="box" class="card iv pg-act n-modal-box" data-test="n-checkout">
      <header class="n-modal-h"><h2 id="n-buy-h">{{ tx ? 'It is yours' : 'Buy this NFT' }}</h2><button class="n-x" type="button" aria-label="Close" :disabled="!!step" @click="emit('close')">×</button></header>
      <div class="n-co-item">
        <NImg :src="img(item.collection, item.tokenId)" :label="`#${item.tokenId}`" :seed="item.collection" eager />
        <div><small>{{ colName }} <NMark :c="col" short /></small><b>{{ item.name }}</b><small>Contract <a class="mono" :href="explorerHref(`/address/${item.collection}`)" target="_blank" rel="noopener" data-test="n-co-contract">{{ short(item.collection, 6, 4) }}</a> · from <span class="mono">{{ short(item.seller, 6, 4) }}</span></small></div>
      </div>
      <dl class="pg-rows">
        <div><dt>You pay</dt><dd class="mono" data-test="n-co-pay">{{ pay }} {{ coin }}</dd></div>
        <div><dt>Network fee</dt><dd>Shown in your wallet</dd></div>
      </dl>
      <p v-if="!tx" class="pg-small">{{ feeBps / 100 }}% goes to the market, the creator’s royalty to the creator and the rest to the seller, in the same transaction as the NFT.</p>
      <p v-if="tx" class="n-ok-msg" data-test="n-bought">Bought. The NFT is in your wallet. <a :href="explorerHref(`/tx/${tx}`)" target="_blank" rel="noopener">View the transaction ↗</a></p>
      <p v-if="err" class="n-err" role="alert">{{ err }}</p>
      <footer class="n-modal-f">
        <template v-if="tx"><RouterLink class="btn primary pg-cta" to="/account" @click="emit('close')">See your NFTs</RouterLink></template>
        <button v-else class="btn primary pg-cta" type="button" :disabled="!!step" data-test="n-confirm-buy" @click="go">{{ step || (wallet.account ? `Buy for ${pay} ${coin}` : 'Connect wallet to buy') }}</button>
      </footer>
    </div>
  </div>
</template>
