<script setup>
// One collection: its banner and facts, then the items with filters (for sale, price, traits), sorting and search;
// the collection's activity; and what is known about the contract.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { explorerHref } from '../../lib/net.js';
import { copy } from '../../lib/store.js';
import { ago, short, dateText } from '../../lib/format.js';
import { img, colImg, price, pctOf, loadCollections } from '../lib.js';

const route = useRoute();
const router = useRouter();
const addr = computed(() => String(route.params.addr).toLowerCase());
const col = ref(null);
const err = ref('');
const tab = ref(['activity', 'about'].includes(route.query.tab) ? route.query.tab : 'items');

// items, filters, sort, paging
const items = ref([]);
const total = ref(0);
const page = ref(1);
const more = ref(false);
const loadingItems = ref(false);
const f = reactive({
  status: route.query.status === 'listed' ? 'listed' : 'all',
  sort: String(route.query.sort || ''),
  q: String(route.query.q || ''),
  min: '', max: '',
  traits: [].concat(route.query.t || []).map(String),
});
const showFilters = ref(window.innerWidth > 900);
const dense = ref(false);
const traits = ref(null);
const openType = reactive({});
const buying = ref(null);

const SORTS = [['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['recent', 'Recently listed'], ['rarity', 'Rarity'], ['id_asc', 'Token ID'], ['id_desc', 'Token ID, newest first']];
const sortNow = computed(() => f.sort || (f.status === 'listed' ? 'price_asc' : 'id_asc'));

function query() {
  const p = new URLSearchParams();
  if (f.status === 'listed') p.set('status', 'listed');
  if (f.sort) p.set('sort', f.sort);
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.min.trim()) p.set('min', f.min.trim());
  if (f.max.trim()) p.set('max', f.max.trim());
  for (const t of f.traits) p.append('t', t);
  return p;
}
async function loadItems(reset = true) {
  loadingItems.value = true;
  try {
    const p = query();
    p.set('page', reset ? 1 : page.value + 1);
    const j = await api(`/market/collection/${addr.value}/items?${p}`);
    items.value = reset ? j.items : [...items.value, ...j.items];
    page.value = j.page;
    total.value = j.total;
    more.value = j.page * j.pageSize < j.total;
  } catch (e) {
    err.value = e.message;
  } finally {
    loadingItems.value = false;
  }
}
let typing;
watch(() => [f.status, f.sort, f.traits.join('|')], () => { syncUrl(); loadItems(true); });
watch(() => f.q, () => { clearTimeout(typing); typing = setTimeout(() => { syncUrl(); loadItems(true); }, 300); });
function applyPrice() { loadItems(true); }
function syncUrl() {
  const qy = {};
  if (tab.value !== 'items') qy.tab = tab.value;
  if (f.status === 'listed') qy.status = 'listed';
  if (f.sort) qy.sort = f.sort;
  if (f.q.trim()) qy.q = f.q.trim();
  if (f.traits.length) qy.t = [...f.traits];
  router.replace({ query: qy });
}
watch(tab, syncUrl);
const toggleTrait = (type, value) => {
  const k = `${type}:${value}`;
  f.traits = f.traits.includes(k) ? f.traits.filter((x) => x !== k) : [...f.traits, k];
};
const clearAll = () => { f.status = 'all'; f.q = ''; f.min = ''; f.max = ''; f.traits = []; loadItems(true); };
const anyFilter = computed(() => f.status === 'listed' || f.q.trim() || f.min || f.max || f.traits.length);

// traits are read from every item's metadata on the server; poll until they are all in
let tt;
async function loadTraits() {
  try {
    traits.value = await api(`/market/collection/${addr.value}/traits`);
    if (!traits.value.ready && !traits.value.tooLarge) tt = setTimeout(loadTraits, 3000);
    else if (f.traits.length || sortNow.value === 'rarity') loadItems(true);
  } catch {
  }
}

// activity
const acts = ref(null);
const kind = ref('');
async function loadActs() {
  acts.value = null;
  try {
    acts.value = (await api(`/market/activity?collection=${addr.value}${kind.value ? `&kind=${kind.value}` : ''}`)).events;
  } catch (e) {
    acts.value = [];
  }
}
watch(kind, loadActs);
watch(tab, (t) => { if (t === 'activity' && !acts.value) loadActs(); });

async function load() {
  err.value = '';
  try {
    col.value = await api(`/market/collection/${addr.value}`);
  } catch (e) {
    err.value = e.status === 404 ? 'This address is not an NFT collection on this network.' : e.message;
    return;
  }
  await loadItems(true);
  loadTraits();
  if (tab.value === 'activity') loadActs();
}
onMounted(load);
onBeforeUnmount(() => { clearTimeout(tt); clearTimeout(typing); });
const bought = async () => { await Promise.all([load(), loadCollections(true)]); };
const LABEL = { sale: 'Sale', list: 'Listing', cancel: 'Cancelled', mint: 'Mint', transfer: 'Transfer', burn: 'Burn' };
const descOpen = ref(false);
// six banner tiles, repeating the pictures when the collection has fewer
const bannerIds = computed(() => {
  const ids = col.value ? (col.value.showcase.length ? col.value.showcase : [col.value.cover]) : [];
  return ids.length ? Array.from({ length: 6 }, (_, i) => ids[i % ids.length]) : [];
});
</script>

<template>
  <div class="n-page">
    <p v-if="err && !col" class="n-wrap n-empty" role="alert">{{ err }} <RouterLink to="/collections">See all collections</RouterLink></p>
    <template v-else-if="col">
      <section class="n-banner" aria-hidden="true">
        <span v-for="(id, i) in bannerIds" :key="id + '-' + i" class="n-banner-tile">
          <NImg :src="id != null ? img(col.address, id) : ''" :seed="col.address" eager />
        </span>
      </section>
      <section class="n-wrap n-colhead">
        <NImg class="n-colav" :src="col.image ? colImg(col.address) : col.cover != null ? img(col.address, col.cover) : ''" :seed="col.address" :label="col.symbol" eager />
        <div class="n-colhead-id">
          <h1>{{ col.name }}</h1>
          <p class="n-chips">
            <span v-if="col.studio" class="n-badge">Made with OysBio Studio</span>
            <span v-else-if="col.verified" class="n-badge">Source verified</span>
            <span v-else class="n-badge warn" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</span>
            <span class="n-chip-plain">ERC-721</span>
            <span v-if="col.creator" class="n-chip-plain">by <a class="mono" :href="explorerHref(`/address/${col.creator.address}`)">{{ short(col.creator.address, 6, 4) }}</a></span>
            <button class="n-chip-plain mono" type="button" :title="`Copy ${col.address}`" @click="copy(col.address)">{{ short(col.address, 6, 4) }} <Icon name="copy" /></button>
          </p>
          <p v-if="col.description" class="n-desc" :class="{ open: descOpen }">{{ col.description }}</p>
          <button v-if="col.description && col.description.length > 180" class="n-link" type="button" @click="descOpen = !descOpen">{{ descOpen ? 'Less' : 'More' }}</button>
        </div>
        <dl class="n-colstats" data-test="n-colstats">
          <div><dt>Floor</dt><dd><b class="mono">{{ price(col.floor) }}</b> <small v-if="col.floor">{{ col.coin }}</small></dd></div>
          <div><dt>24h volume</dt><dd><b class="mono">{{ price(col.volume24h) }}</b></dd></div>
          <div><dt>Total volume</dt><dd><b class="mono">{{ price(col.volume) }}</b> <small>{{ col.coin }}</small></dd></div>
          <div><dt>Listed</dt><dd><b class="mono">{{ col.listed }}</b> <small>{{ pctOf(col.listed, col.items) }}</small></dd></div>
          <div><dt>Owners</dt><dd><b class="mono">{{ col.owners }}</b> <small>{{ pctOf(col.owners, col.items) }}</small></dd></div>
          <div><dt>Items</dt><dd><b class="mono">{{ col.items }}</b></dd></div>
          <div><dt>Royalty</dt><dd><b class="mono">{{ col.royaltyBps == null ? '—' : `${col.royaltyBps / 100}%` }}</b></dd></div>
        </dl>
      </section>

      <nav class="n-wrap n-tabs" role="tablist" aria-label="Collection">
        <button v-for="[k, l] in [['items', 'Items'], ['activity', 'Activity'], ['about', 'About']]" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :data-test="`n-tab-${k}`" @click="tab = k">{{ l }}<span v-if="k === 'items'" class="mono">{{ col.items }}</span></button>
      </nav>

      <section v-if="tab === 'items'" class="n-wrap n-browse" :class="{ nofilters: !showFilters }">
        <aside v-if="showFilters" class="n-filters" aria-label="Filters">
          <fieldset>
            <legend>Status</legend>
            <label class="n-radio"><input v-model="f.status" type="radio" value="all"><span>All items</span></label>
            <label class="n-radio"><input v-model="f.status" type="radio" value="listed" data-test="n-only-listed"><span>For sale now</span><em class="mono">{{ col.listed }}</em></label>
          </fieldset>
          <fieldset>
            <legend>Price, {{ col.coin }}</legend>
            <form class="n-range" @submit.prevent="applyPrice">
              <input v-model="f.min" type="text" inputmode="decimal" placeholder="Min" aria-label="Lowest price">
              <span>to</span>
              <input v-model="f.max" type="text" inputmode="decimal" placeholder="Max" aria-label="Highest price">
              <button class="n-btn sm ghost" type="submit">Apply</button>
            </form>
          </fieldset>
          <fieldset class="n-traits">
            <legend>Traits</legend>
            <p v-if="!traits" class="n-muted sm">Reading…</p>
            <p v-else-if="traits.tooLarge" class="n-muted sm">This collection is too large to read every item’s traits here.</p>
            <p v-else-if="!traits.ready" class="n-muted sm" aria-live="polite">Reading the metadata of every item: {{ traits.done }} of {{ traits.total }}</p>
            <p v-else-if="!traits.traits.length" class="n-muted sm">The metadata of these items lists no traits.</p>
            <div v-for="t in (traits ? traits.traits : [])" :key="t.type" class="n-trait">
              <button type="button" class="n-trait-h" :aria-expanded="!!openType[t.type]" @click="openType[t.type] = !openType[t.type]"><span>{{ t.type }}</span><em class="mono">{{ t.values.length }}</em><Icon name="chevD" /></button>
              <div v-if="openType[t.type]" class="n-trait-vals">
                <label v-for="v in t.values" :key="v.value" class="n-check"><input type="checkbox" :checked="f.traits.includes(`${t.type}:${v.value}`)" @change="toggleTrait(t.type, v.value)"><span>{{ v.value }}</span><em class="mono">{{ v.count }}</em></label>
              </div>
            </div>
          </fieldset>
        </aside>
        <div class="n-results">
          <div class="n-toolbar">
            <button class="n-icon bordered" type="button" :aria-pressed="showFilters" :aria-label="showFilters ? 'Hide filters' : 'Show filters'" @click="showFilters = !showFilters"><Icon :name="showFilters ? 'chevL' : 'chevR'" /></button>
            <label class="n-field"><Icon name="search" /><input v-model="f.q" type="search" placeholder="Search by name or #ID" aria-label="Search items"></label>
            <span class="n-count mono" aria-live="polite">{{ total }} {{ total === 1 ? 'item' : 'items' }}</span>
            <label class="n-select"><span>Sort</span><select v-model="f.sort" aria-label="Sort items"><option value="">Default</option><option v-for="[k, l] in SORTS" :key="k" :value="k" :disabled="k === 'rarity' && !(traits && traits.ready && traits.traits.length)">{{ l }}</option></select></label>
            <button class="n-icon bordered" type="button" :aria-pressed="dense" :aria-label="dense ? 'Larger pictures' : 'Smaller pictures'" @click="dense = !dense"><Icon :name="dense ? 'layers' : 'menu'" /></button>
          </div>
          <p v-if="anyFilter" class="n-active">
            <span v-if="f.status === 'listed'" class="n-pill">For sale now <button type="button" aria-label="Remove" @click="f.status = 'all'">×</button></span>
            <span v-for="t in f.traits" :key="t" class="n-pill">{{ t.replace(':', ': ') }} <button type="button" aria-label="Remove" @click="f.traits = f.traits.filter((x) => x !== t)">×</button></span>
            <span v-if="f.min || f.max" class="n-pill">{{ f.min || '0' }} – {{ f.max || '∞' }} {{ col.coin }} <button type="button" aria-label="Remove" @click="f.min = ''; f.max = ''; applyPrice()">×</button></span>
            <button class="n-link" type="button" @click="clearAll">Clear all</button>
          </p>
          <div v-if="loadingItems && !items.length" class="n-grid" :class="{ dense }" aria-busy="true"><span v-for="i in 8" :key="i" class="n-skel-card" /></div>
          <p v-else-if="!items.length" class="n-empty">{{ anyFilter ? 'No item matches these filters.' : 'This collection has no items yet.' }}</p>
          <div v-else class="n-grid" :class="{ dense }" data-test="n-items">
            <NCard v-for="x in items" :key="x.tokenId" :item="x" :collection="col.address" :col-name="col.name" :coin="col.coin" @buy="buying = $event" />
          </div>
          <div v-if="more" class="n-loadmore"><button class="n-btn ghost" type="button" :disabled="loadingItems" @click="loadItems(false)">{{ loadingItems ? 'Loading…' : 'Show more' }}</button></div>
        </div>
      </section>

      <section v-else-if="tab === 'activity'" class="n-wrap n-sec">
        <div class="n-seg wide" role="tablist" aria-label="Kind of event">
          <button v-for="[k, l] in [['', 'All'], ['sale', 'Sales'], ['list', 'Listings'], ['cancel', 'Cancelled']]" :key="k" type="button" role="tab" :aria-selected="kind === k" :class="{ on: kind === k }" @click="kind = k">{{ l }}</button>
        </div>
        <p v-if="!acts" class="n-empty">Reading…</p>
        <p v-else-if="!acts.length" class="n-empty">Nothing yet. Listings, sales and cancellations of this collection show here.</p>
        <div v-else class="n-tablewrap">
          <table class="n-table">
            <thead><tr><th>Event</th><th>Item</th><th class="r">Price</th><th class="hide-s">From</th><th class="hide-s">To</th><th class="r">When</th></tr></thead>
            <tbody>
              <tr v-for="e in acts" :key="e.tx + e.tokenId + e.kind">
                <td><span class="n-ev" :class="e.kind">{{ LABEL[e.kind] }}</span></td>
                <td><RouterLink class="n-c-name" :to="`/item/${e.collection}/${e.tokenId}`"><NImg class="n-thumb sm" :src="img(e.collection, e.tokenId)" :seed="e.collection" /><b>#{{ e.tokenId }}</b></RouterLink></td>
                <td class="r"><span v-if="e.price" class="mono">{{ price(e.price) }}</span><span v-else class="n-muted">—</span></td>
                <td class="hide-s"><RouterLink class="mono" :to="`/account/${e.from}`">{{ short(e.from, 6, 4) }}</RouterLink></td>
                <td class="hide-s"><RouterLink v-if="e.to" class="mono" :to="`/account/${e.to}`">{{ short(e.to, 6, 4) }}</RouterLink><span v-else class="n-muted">—</span></td>
                <td class="r"><a :href="explorerHref(`/tx/${e.tx}`)" :title="e.tx">{{ e.ts ? ago(e.ts) : `block ${e.block}` }} ↗</a></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-else class="n-wrap n-sec n-about">
        <div>
          <h2>About {{ col.name }}</h2>
          <p v-if="col.description">{{ col.description }}</p>
          <p v-else class="n-muted">The collection does not describe itself (no contractURI).</p>
        </div>
        <dl class="n-facts">
          <div><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${col.address}`)">{{ col.address }}</a></dd></div>
          <div><dt>Standard</dt><dd>ERC-721 on {{ col.coin === 'tOYS' ? 'OysBio Chain Testnet' : 'OysBio Chain' }}</dd></div>
          <div><dt>Source</dt><dd>{{ col.studio ? 'Made with OysBio Studio; source verified on the explorer' : col.verified ? 'Verified on the explorer' : 'Not verified on the explorer' }}</dd></div>
          <div v-if="col.creator"><dt>Created</dt><dd>by <a class="mono" :href="explorerHref(`/address/${col.creator.address}`)">{{ short(col.creator.address, 8, 6) }}</a>{{ col.creator.ts ? `, ${dateText(col.creator.ts)}` : '' }}</dd></div>
          <div><dt>Creator royalty</dt><dd>{{ col.royaltyBps == null ? 'None set (no ERC-2981)' : `${col.royaltyBps / 100}%` }}<template v-if="col.royaltyTo">, paid to <a class="mono" :href="explorerHref(`/address/${col.royaltyTo}`)">{{ short(col.royaltyTo, 6, 4) }}</a></template> · the market honours up to 10%</dd></div>
          <div><dt>Market fee</dt><dd>{{ col.feeBps / 100 }}% of each sale</dd></div>
          <div v-if="col.market"><dt>Market contract</dt><dd><a class="mono" :href="explorerHref(`/address/${col.market}`)">{{ short(col.market, 8, 6) }}</a></dd></div>
        </dl>
      </section>
      <NBuy v-if="buying && col.market" :item="buying" :market="col.market" :coin="col.coin" :fee-bps="col.feeBps" :col-name="col.name" @close="buying = null" @done="bought" />
    </template>
    <div v-else class="n-wrap n-skel-head" aria-busy="true" />
  </div>
</template>
