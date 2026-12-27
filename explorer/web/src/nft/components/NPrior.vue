<script setup>
// What the connected wallet left on an earlier market contract: prices that are not shown for sale here, and payments that
// wait to be collected. A price can be cancelled there; listing the NFT again here ends it too, since an NFT has one approval.
import { ref } from 'vue';
import { price, itemName, cancelEarlier, withdrawEarlier, marketError } from '../lib.js';
import { walletError } from '../../lib/wallet.js';
import { explorerHref } from '../../lib/net.js';
import { short } from '../../lib/format.js';

const props = defineProps({
  prices: { type: Array, default: () => [] },
  credits: { type: Array, default: () => [] },
  coin: { type: String, default: 'OYS' },
  here: Boolean, // on the page of that NFT, which has the listing form itself
});
const emit = defineEmits(['done']);
const busy = ref('');
const step = ref('');
const err = ref('');
async function run(key, fn) {
  busy.value = key;
  err.value = '';
  try {
    await fn((s) => (step.value = s));
    emit('done');
  } catch (e) {
    err.value = e && e.code === 4001 ? walletError(e) : marketError(e);
  } finally {
    busy.value = '';
    step.value = '';
  }
}
const drop = (p) => run(p.market + p.collection + p.tokenId, (s) => cancelEarlier(p.market, p, s));
const collect = (c) => run(c.market, (s) => withdrawEarlier(c.market, s));
</script>

<template>
  <div class="n-prior" data-test="n-prior">
    <section v-for="c in credits" :key="c.market" class="card iv n-credit">
      <p><b>{{ price(c.credit) }} {{ coin }}</b> from sales is waiting for you on an earlier <a :href="explorerHref(`/address/${c.market}`)">market contract, <span class="mono">{{ short(c.market, 6, 4) }}</span></a>.</p>
      <button class="btn primary" type="button" :disabled="!!busy" data-test="n-prior-withdraw" @click="collect(c)">{{ busy === c.market ? step || 'Withdraw' : 'Withdraw' }}</button>
    </section>
    <section v-for="p in prices" :key="p.market + p.collection + p.tokenId" class="card iv n-credit">
      <p><b>{{ here ? 'This NFT' : itemName(p) }}</b> has a price of <b>{{ price(p.price) }} {{ coin }}</b> on an earlier <a :href="explorerHref(`/address/${p.market}`)">market contract, <span class="mono">{{ short(p.market, 6, 4) }}</span></a>. {{ p.active ? 'It is not shown for sale here, but can still be bought there at that price.' : 'It is not active.' }} List it again here, which ends the old price, or cancel the old price.</p>
      <span class="n-prior-do">
        <RouterLink v-if="!here" class="btn primary" :to="`/item/${p.collection}/${p.tokenId}`" data-test="n-prior-list">List again</RouterLink>
        <button class="btn" type="button" :disabled="!!busy" data-test="n-prior-cancel" @click="drop(p)">{{ busy === p.market + p.collection + p.tokenId ? step || 'Cancel old price' : 'Cancel old price' }}</button>
      </span>
    </section>
    <p v-if="err" class="n-err" role="alert">{{ err }}</p>
  </div>
</template>

<style scoped>
.n-prior { display: grid; gap: 12px; }
.n-prior-do { display: flex; flex: none; gap: 8px; }
.n-credit a { color: inherit; }
@media (max-width: 720px) { .n-prior-do .btn { flex: 1; } }
</style>
