<script setup>
// Market events as a table (sales, listings, cancellations), the same on the activity page, a collection and an account.
import NImg from './NImg.vue';
import { explorerHref } from '../../lib/net.js';
import { ago, short } from '../../lib/format.js';
import { img, price, eventName } from '../lib.js';

defineProps({ events: { type: Array, required: true }, coin: { type: String, default: 'OYS' }, names: { type: Boolean, default: true } });
const LABEL = { sale: 'Sale', list: 'Listing', cancel: 'Cancelled', mint: 'Mint', transfer: 'Transfer', burn: 'Burn' };
</script>

<template>
  <div class="table-wrap">
    <table class="n-table n-evt">
      <thead><tr><th>Item</th><th class="n-hide-s">Event</th><th class="r">Price</th><th class="n-hide-s">From</th><th class="n-hide-s">To</th><th class="r n-hide-s">When</th></tr></thead>
      <tbody>
        <tr v-for="e in events" :key="e.tx + e.tokenId + e.kind">
          <td><RouterLink class="n-who" :to="`/item/${e.collection}/${e.tokenId}`"><NImg class="n-av" :src="img(e.collection, e.tokenId)" :label="String(e.name || '#').slice(0, 1)" :seed="e.collection" /><span><b>{{ eventName(e, names) }}</b><small class="n-only-s"><span class="n-ev" :class="e.kind">{{ LABEL[e.kind] }}</span>{{ e.ts ? ago(e.ts) : `block ${e.block}` }}</small><small v-if="names && e.verified === false" class="n-unv n-hide-s" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</small></span></RouterLink></td>
          <td class="n-hide-s"><span class="n-ev" :class="e.kind">{{ LABEL[e.kind] }}</span></td>
          <td class="r"><template v-if="e.price"><b class="n-num">{{ price(e.price) }}</b> <small>{{ coin }}</small></template><span v-else class="faint">—</span></td>
          <td class="n-hide-s"><RouterLink class="mono" :to="`/account/${e.from}`">{{ short(e.from, 6, 4) }}</RouterLink></td>
          <td class="n-hide-s"><RouterLink v-if="e.to" class="mono" :to="`/account/${e.to}`">{{ short(e.to, 6, 4) }}</RouterLink><span v-else class="faint">—</span></td>
          <td class="r n-hide-s"><a class="n-when" :href="explorerHref(`/tx/${e.tx}`)" :title="e.tx">{{ e.ts ? ago(e.ts) : `block ${e.block}` }} ↗</a></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
