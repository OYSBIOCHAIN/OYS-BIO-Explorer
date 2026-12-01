<script setup>
// Everything that happens in the market: sales, listings and cancellations, newest first, for one collection or all.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NImg from '../components/NImg.vue';
import { api } from '../../lib/api.js';
import { explorerHref } from '../../lib/net.js';
import { ago, short } from '../../lib/format.js';
import { market, loadCollections, img, price, coin } from '../lib.js';

const route = useRoute();
const router = useRouter();
const kind = ref(['sale', 'list', 'cancel'].includes(route.query.kind) ? route.query.kind : '');
const col = ref(/^0x[0-9a-f]{40}$/.test(String(route.query.collection || '')) ? route.query.collection : '');
const events = ref(null);
const page = ref(1);
const more = ref(false);
const busy = ref(false);
const LABEL = { sale: 'Sale', list: 'Listing', cancel: 'Cancelled' };

async function load(reset = true) {
  busy.value = true;
  try {
    const p = new URLSearchParams();
    if (kind.value) p.set('kind', kind.value);
    if (col.value) p.set('collection', col.value);
    p.set('page', reset ? 1 : page.value + 1);
    const j = await api(`/market/activity?${p}`);
    events.value = reset ? j.events : [...events.value, ...j.events];
    page.value = j.page;
    more.value = j.more;
  } catch {
    if (reset) events.value = [];
  } finally {
    busy.value = false;
  }
}
watch([kind, col], () => {
  router.replace({ query: { ...(kind.value ? { kind: kind.value } : {}), ...(col.value ? { collection: col.value } : {}) } });
  load(true);
});
const cols = computed(() => [...(market.collections || [])].sort((a, b) => a.name.localeCompare(b.name)));
onMounted(() => { loadCollections(); load(true); });
</script>

<template>
  <div class="n-page n-wrap">
    <header class="n-pagehead">
      <span class="n-kicker"><i />Market activity</span>
      <h1>Activity <span class="n-quiet">as it happens on the chain</span></h1>
    </header>
    <div class="n-toolbar">
      <div class="n-seg wide" role="tablist" aria-label="Kind of event">
        <button v-for="[k, l] in [['', 'All'], ['sale', 'Sales'], ['list', 'Listings'], ['cancel', 'Cancelled']]" :key="k" type="button" role="tab" :aria-selected="kind === k" :class="{ on: kind === k }" @click="kind = k">{{ l }}</button>
      </div>
      <label class="n-select"><span>Collection</span><select v-model="col" aria-label="Collection"><option value="">All collections</option><option v-for="c in cols" :key="c.address" :value="c.address">{{ c.name }}</option></select></label>
    </div>
    <p v-if="!events" class="n-empty">Reading…</p>
    <p v-else-if="!events.length" class="n-empty">Nothing here yet.</p>
    <div v-else class="n-tablewrap">
      <table class="n-table" data-test="n-activity">
        <thead><tr><th>Event</th><th>Item</th><th class="r">Price</th><th class="hide-s">From</th><th class="hide-s">To</th><th class="r">When</th></tr></thead>
        <tbody>
          <tr v-for="e in events" :key="e.tx + e.tokenId + e.kind">
            <td><span class="n-ev" :class="e.kind">{{ LABEL[e.kind] }}</span></td>
            <td><RouterLink class="n-c-name" :to="`/item/${e.collection}/${e.tokenId}`"><NImg class="n-thumb sm" :src="img(e.collection, e.tokenId)" :seed="e.collection" /><span><b>{{ e.name }} #{{ e.tokenId }}</b><small v-if="!e.verified" class="n-unv" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</small></span></RouterLink></td>
            <td class="r"><template v-if="e.price"><b class="mono">{{ price(e.price) }}</b> <small>{{ coin() }}</small></template><span v-else class="n-muted">—</span></td>
            <td class="hide-s"><RouterLink class="mono" :to="`/account/${e.from}`">{{ short(e.from, 6, 4) }}</RouterLink></td>
            <td class="hide-s"><RouterLink v-if="e.to" class="mono" :to="`/account/${e.to}`">{{ short(e.to, 6, 4) }}</RouterLink><span v-else class="n-muted">—</span></td>
            <td class="r"><a :href="explorerHref(`/tx/${e.tx}`)">{{ e.ts ? ago(e.ts) : `block ${e.block}` }} ↗</a></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="more" class="n-loadmore"><button class="n-btn ghost" type="button" :disabled="busy" @click="load(false)">{{ busy ? 'Loading…' : 'Show more' }}</button></div>
  </div>
</template>
