<script setup>
// Everything that happens in the market: sales, listings and cancellations, newest first, for one collection or all.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NEvents from '../components/NEvents.vue';
import NFault from '../components/NFault.vue';
import { PageHead } from '../../components/Ui.js';
import { api } from '../../lib/api.js';
import { market, loadCollections, coin } from '../lib.js';

const route = useRoute();
const router = useRouter();
const kind = ref(['sale', 'list', 'cancel'].includes(route.query.kind) ? route.query.kind : '');
const col = ref(/^0x[0-9a-f]{40}$/.test(String(route.query.collection || '')) ? route.query.collection : '');
const events = ref(null);
const page = ref(1);
const more = ref(false);
const busy = ref(false);
const err = ref('');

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
    err.value = '';
  } catch (e) {
    err.value = e.message;
    if (reset) { events.value = null; more.value = false; }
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
<div>
    <PageHead :crumbs="['Activity']" title="Sales and listings," quiet="block by block" />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win">
        <header class="card-h n-bar">
          <div class="n-tabs" role="tablist" aria-label="Kind of event">
            <button v-for="[k, l] in [['', 'All'], ['sale', 'Sales'], ['list', 'Listings'], ['cancel', 'Cancelled']]" :key="k" type="button" role="tab" :aria-selected="kind === k" :class="{ on: kind === k }" @click="kind = k">{{ l }}</button>
          </div>
          <label class="n-sort"><select v-model="col" aria-label="Collection"><option value="">All collections</option><option v-for="c in cols" :key="c.address" :value="c.address">{{ c.name }}</option></select></label>
        </header>
        <NFault v-if="err && !events" :message="err" :busy="busy" @again="load(true)" />
        <div v-else-if="!events" class="n-wait" aria-busy="true"><span v-for="i in 6" :key="i" class="skeleton" /></div>
        <p v-else-if="!events.length" class="pg-empty"><Spot k="empty" /><b>Nothing here yet</b>Sales, listings and cancellations show the moment their block is sealed.</p>
        <NEvents v-else :events="events" :coin="coin()" data-test="n-activity" />
        <p v-if="err && events" class="n-err n-late" role="alert">The next page could not be read. {{ err }}</p>
        <footer v-if="more" class="n-more"><button class="btn" type="button" :disabled="busy" @click="load(false)">{{ busy ? 'Loading…' : 'Show more' }}</button></footer>
      </section>
    </div>
  </div>
</template>
