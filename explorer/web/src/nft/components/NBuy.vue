<script setup>
// Checkout for one NFT: what it is, what you pay, where the money goes; then one transaction from the wallet.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import NImg from './NImg.vue';
import { img, price, buy, marketError } from '../lib.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { explorerHref } from '../../lib/net.js';
import { short } from '../../lib/format.js';

const props = defineProps({ item: { type: Object, required: true }, market: { type: String, required: true }, coin: { type: String, default: 'OYS' }, feeBps: { type: Number, default: 200 }, colName: { type: String, default: '' } });
const emit = defineEmits(['close', 'done']);
const step = ref('');
const err = ref('');
const tx = ref('');
const box = ref(null);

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
        <div><small>{{ colName }}</small><b>{{ item.name }}</b><small>from <span class="mono">{{ short(item.seller, 6, 4) }}</span></small></div>
      </div>
      <dl class="pg-rows">
        <div><dt>You pay</dt><dd>{{ price(item.price) }} {{ coin }}</dd></div>
        <div><dt>Network fee</dt><dd>Shown in your wallet</dd></div>
      </dl>
      <p v-if="!tx" class="pg-small">{{ feeBps / 100 }}% goes to the market, the creator’s royalty to the creator and the rest to the seller, in the same transaction as the NFT.</p>
      <p v-if="tx" class="n-ok-msg" data-test="n-bought">Bought. The NFT is in your wallet. <a :href="explorerHref(`/tx/${tx}`)" target="_blank" rel="noopener">View the transaction ↗</a></p>
      <p v-if="err" class="n-err" role="alert">{{ err }}</p>
      <footer class="n-modal-f">
        <template v-if="tx"><RouterLink class="btn primary pg-cta" to="/account" @click="emit('close')">See your NFTs</RouterLink></template>
        <button v-else class="btn primary pg-cta" type="button" :disabled="!!step" data-test="n-confirm-buy" @click="go">{{ step || (wallet.account ? `Buy for ${price(item.price)} ${coin}` : 'Connect wallet to buy') }}</button>
      </footer>
    </div>
  </div>
</template>
