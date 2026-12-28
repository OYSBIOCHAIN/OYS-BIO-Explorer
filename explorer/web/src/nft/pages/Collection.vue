<script setup>
// One collection: its name and facts, then the items with filters (for sale, price, traits), sorting and search;
// the collection's activity; and what is known about the contract.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import NEvents from '../components/NEvents.vue';
import NFault from '../components/NFault.vue';
import NMark from '../components/NMark.vue';
import Icon from '../../components/Icon.vue';
import { PageHead, Loading } from '../../components/Ui.js';
import { api } from '../../lib/api.js';
import { explorerHref } from '../../lib/net.js';
import { copy } from '../../lib/store.js';
import { short, dateText } from '../../lib/format.js';
import { img, colImg, price, pctOf, loadCollections, traitShown } from '../lib.js';

const route = useRoute();
const router = useRouter();
const addr = computed(() => String(route.params.addr).toLowerCase());
const col = ref(null);
const err = ref('');
const gone = ref(false); // no collection at this address, as opposed to a server that did not answer
const tab = ref(['activity', 'about'].includes(route.query.tab) ? route.query.tab : 'items');

// items, filters, sort, paging
const items = ref([]);
const total = ref(0);
const page = ref(1);
const more = ref(false);
const loadingItems = ref(false);
const itemsErr = ref('');
const f = reactive({
  status: route.query.status === 'listed' ? 'listed' : 'all',
  sort: String(route.query.sort || ''),
  q: String(route.query.q || ''),
  min: '', max: '',
  traits: [].concat(route.query.t || []).map(String),
});
const showFilters = ref(window.innerWidth > 900);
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
    itemsErr.value = '';
  } catch (e) {
    itemsErr.value = e.message;
    if (reset) { items.value = []; total.value = 0; more.value = false; }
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
// a chosen trait as a pill: "Expiry: 23 Dec 2027" for a date trait of the names collection
const pillText = (k) => { const i = k.indexOf(':'); const type = k.slice(0, i); return `${type}: ${traitShown(addr.value, { type, value: k.slice(i + 1) })}`; };
const clearAll = () => { f.status = 'all'; f.q = ''; f.min = ''; f.max = ''; f.traits = []; loadItems(true); };
const anyFilter = computed(() => f.status === 'listed' || f.q.trim() || f.min || f.max || f.traits.length);

// traits are read from every item's metadata on the server; poll until they are all in
let tt;
let leaving = false;
const traitsErr = ref(false);
async function loadTraits() {
  clearTimeout(tt);
  traitsErr.value = false;
  const of = addr.value;
  const left = () => leaving || addr.value !== of; // the page was left while the answer was on its way
  try {
    const got = await api(`/market/collection/${of}/traits`);
    if (left()) return;
    traits.value = got;
    if (!traits.value.ready && !traits.value.tooLarge) tt = setTimeout(loadTraits, 3000);
    else if (f.traits.length || sortNow.value === 'rarity') loadItems(true);
  } catch {
    if (left()) return;
    traitsErr.value = true;
  }
}

// activity
const acts = ref(null);
const actsErr = ref('');
const kind = ref('');
async function loadActs() {
  acts.value = null;
  actsErr.value = '';
  try {
    acts.value = (await api(`/market/activity?collection=${addr.value}${kind.value ? `&kind=${kind.value}` : ''}`)).events;
  } catch (e) {
    actsErr.value = e.message;
  }
}
watch(kind, loadActs);
watch(tab, (t) => { if (t === 'activity' && !acts.value) loadActs(); });

async function load() {
  err.value = '';
  try {
    col.value = await api(`/market/collection/${addr.value}`);
  } catch (e) {
    gone.value = e.status === 404;
    err.value = gone.value ? 'This address is not an NFT collection on this network.' : e.message;
    return;
  }
  await loadItems(true);
  loadTraits();
  if (tab.value === 'activity') loadActs();
}
onMounted(load);
onBeforeUnmount(() => { leaving = true; clearTimeout(tt); clearTimeout(typing); });
const bought = async () => { await Promise.all([load(), loadCollections(true)]); };
const descOpen = ref(false);
</script>

<template>
<div>
    <template v-if="err && !col && !gone">
      <PageHead :crumbs="[{ to: '/collections', label: 'Collections' }]" title="This collection" quiet="could not be read" />
      <div class="wrap desk pg-wrap"><section class="card pg-win"><NFault :message="err" @again="load" /></section></div>
    </template>
    <template v-else-if="err && !col">
      <PageHead title="Not an NFT collection" quiet="on this network" :sub="err"><template #after><p class="head-actions"><RouterLink class="btn primary" to="/collections">See all collections</RouterLink></p></template></PageHead>
    </template>
    <template v-else-if="col">
      <PageHead :crumbs="[{ to: '/collections', label: 'Collections' }]">
        <div class="id-head">
          <NImg class="n-colav" :src="col.image ? colImg(col.address) : col.cover != null ? img(col.address, col.cover) : ''" :seed="col.address" :label="col.name.slice(0, 1)" eager />
          <div><h1>{{ col.name }}</h1></div>
        </div>
        <template #after>
          <p v-if="col.description" class="n-desc" :class="{ open: descOpen }">{{ col.description }}</p>
          <button v-if="col.description && col.description.length > 180" class="pg-link" type="button" @click="descOpen = !descOpen">{{ descOpen ? 'Less' : 'More' }}</button>
          <div class="n-chips">
            <NMark :c="col" />
            <span v-if="col.creator">by <a class="mono" :href="explorerHref(`/address/${col.creator.address}`)">{{ short(col.creator.address, 6, 4) }}</a></span>
            <button class="mono" type="button" :title="`Copy ${col.address}`" @click="copy(col.address)">{{ short(col.address, 6, 4) }} <Icon name="copy" /></button>
          </div>
        </template>
      </PageHead>
      <div class="wrap desk pg-wrap">
        <dl class="card n-colstats" data-test="n-colstats">
          <div><dt>Floor</dt><dd>{{ price(col.floor) }} <small v-if="col.floor">{{ col.coin }}</small></dd></div>
          <div><dt>24h volume</dt><dd>{{ price(col.volume24h) }} <small>{{ col.coin }}</small></dd></div>
          <div><dt>Total volume</dt><dd>{{ price(col.volume) }} <small>{{ col.coin }}</small></dd></div>
          <div><dt>Listed</dt><dd>{{ col.listed }} <small>{{ pctOf(col.listed, col.items) }}</small></dd></div>
          <div><dt>Owners</dt><dd>{{ col.owners }} <small>{{ pctOf(col.owners, col.items) }}</small></dd></div>
          <div><dt>Items</dt><dd>{{ col.items }}</dd></div>
          <div><dt>Royalty</dt><dd>{{ col.royaltyBps == null ? 'None' : `${col.royaltyBps / 100}%` }}</dd></div>
        </dl>

        <section class="card pg-win n-book">
          <header class="card-h n-bar">
            <nav class="n-tabs" role="tablist" aria-label="Collection">
              <button v-for="[k, l] in [['items', 'Items'], ['activity', 'Activity'], ['about', 'About']]" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :data-test="`n-tab-${k}`" @click="tab = k">{{ l }}</button>
            </nav>
            <div v-if="tab === 'activity'" class="seg" role="tablist" aria-label="Kind of event">
              <button v-for="[k, l] in [['', 'All'], ['sale', 'Sales'], ['list', 'Listings'], ['cancel', 'Cancelled']]" :key="k" type="button" role="tab" :aria-selected="kind === k" :class="{ on: kind === k }" @click="kind = k">{{ l }}</button>
            </div>
            <template v-if="tab === 'items'">
              <label class="n-find"><Icon name="search" /><input v-model="f.q" type="search" placeholder="Name or #ID" aria-label="Search items"></label>
              <button class="btn n-ftoggle" type="button" :aria-expanded="showFilters" @click="showFilters = !showFilters"><template v-if="showFilters"><span>Hide<span class="n-hide-s"> filters</span></span></template><template v-else>Filters</template></button>
              <label class="n-sort"><select v-model="f.sort" aria-label="Sort items"><option value="">Sort</option><option v-for="[k, l] in SORTS" :key="k" :value="k" :disabled="k === 'rarity' && !(traits && traits.ready && traits.traits.length)">{{ l }}</option></select></label>
            </template>
          </header>

          <div v-if="tab === 'items'" class="n-browse" :class="{ nofilters: !showFilters }">
            <aside v-if="showFilters" class="n-filters" aria-label="Filters">
              <fieldset>
                <legend>Status</legend>
                <label class="n-radio"><input v-model="f.status" type="radio" value="all"><span>All items</span><em>{{ col.items }}</em></label>
                <label class="n-radio"><input v-model="f.status" type="radio" value="listed" data-test="n-only-listed"><span>For sale now</span><em>{{ col.listed }}</em></label>
              </fieldset>
              <fieldset>
                <legend>Price, <i class="sy">{{ col.coin }}</i></legend>
                <form class="n-range" @submit.prevent="applyPrice">
                  <input v-model="f.min" type="text" inputmode="decimal" placeholder="Min" aria-label="Lowest price">
                  <input v-model="f.max" type="text" inputmode="decimal" placeholder="Max" aria-label="Highest price">
                  <button class="btn" type="submit">Apply</button>
                </form>
              </fieldset>
              <fieldset class="n-traits">
                <legend>Traits</legend>
                <p v-if="traitsErr">The traits could not be read. <button class="pg-link" type="button" @click="loadTraits">Try again</button></p>
                <p v-else-if="!traits">Reading…</p>
                <p v-else-if="traits.tooLarge">This collection is too large to read every item’s traits here.</p>
                <p v-else-if="!traits.ready" aria-live="polite">Reading the metadata of every item: {{ traits.done }} of {{ traits.total }}</p>
                <p v-else-if="!traits.traits.length">The metadata of these items lists no traits.</p>
                <div v-for="t in (traits ? traits.traits : [])" :key="t.type" class="n-trait">
                  <button type="button" class="n-trait-h" :aria-expanded="!!openType[t.type]" @click="openType[t.type] = !openType[t.type]"><span>{{ t.type }}</span><em>{{ t.values.length }}</em><Icon name="chevD" /></button>
                  <div v-if="openType[t.type]" class="n-trait-vals">
                    <label v-for="v in t.values" :key="v.value" class="n-check"><input type="checkbox" :checked="f.traits.includes(`${t.type}:${v.value}`)" @change="toggleTrait(t.type, v.value)"><span>{{ traitShown(addr, { type: t.type, value: v.value, display: t.display }) }}</span><em>{{ v.count }}</em></label>
                  </div>
                </div>
              </fieldset>
            </aside>
            <div class="n-results">
              <p v-if="anyFilter" class="n-active">
                <span class="n-count" aria-live="polite">{{ total }} {{ total === 1 ? 'item' : 'items' }}</span>
                <span v-if="f.status === 'listed'" class="n-pill">For sale now <button type="button" aria-label="Remove" @click="f.status = 'all'">×</button></span>
                <span v-for="t in f.traits" :key="t" class="n-pill">{{ pillText(t) }} <button type="button" aria-label="Remove" @click="f.traits = f.traits.filter((x) => x !== t)">×</button></span>
                <span v-if="f.min || f.max" class="n-pill">{{ f.min || '0' }} to {{ f.max || '∞' }} {{ col.coin }} <button type="button" aria-label="Remove" @click="f.min = ''; f.max = ''; applyPrice()">×</button></span>
                <button class="pg-link" type="button" @click="clearAll">Clear all</button>
              </p>
              <div v-if="loadingItems && !items.length" class="n-grid" aria-busy="true"><span v-for="i in 8" :key="i" class="skeleton n-hold" /></div>
              <NFault v-else-if="itemsErr && !items.length" :message="itemsErr" :busy="loadingItems" @again="loadItems(true)" />
              <p v-else-if="!items.length" class="pg-empty"><Spot k="empty" /><b>{{ anyFilter ? 'No item matches these filters' : 'This collection has no items yet' }}</b></p>
              <div v-else class="n-grid" data-test="n-items">
                <NCard v-for="x in items" :key="x.tokenId" :item="x" :collection="col.address" :col-name="col.name" :coin="col.coin" @buy="buying = $event" />
              </div>
              <p v-if="itemsErr && items.length" class="n-err n-late" role="alert">The next items could not be read. {{ itemsErr }}</p>
              <footer v-if="more" class="n-more"><button class="btn" type="button" :disabled="loadingItems" @click="loadItems(false)">{{ loadingItems ? 'Loading…' : `Show more, ${items.length} of ${total} shown` }}</button></footer>
            </div>
          </div>

          <template v-else-if="tab === 'activity'">
            <NFault v-if="actsErr" :message="actsErr" @again="loadActs" />
            <div v-else-if="!acts" class="n-wait" aria-busy="true"><span v-for="i in 4" :key="i" class="skeleton" /></div>
            <p v-else-if="!acts.length" class="pg-empty"><Spot k="empty" /><b>Nothing here yet</b>Listings, sales and cancellations of this collection show here.</p>
            <NEvents v-else :events="acts" :coin="col.coin" :names="false" />
          </template>

          <div v-else class="n-about">
            <p>{{ col.description || 'The collection does not describe itself: its contract has no contractURI.' }}</p>
            <dl class="pg-rows">
              <div><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${col.address}`)">{{ short(col.address, 10, 8) }}</a></dd></div>
              <div><dt>Standard</dt><dd>ERC-721 on {{ col.coin === 'tOYS' ? 'OysBio Chain Testnet' : 'OysBio Chain' }}</dd></div>
              <div><dt>Source</dt><dd>{{ col.studio ? 'Made with OysBio Studio, verified on the explorer' : col.verified ? 'Verified on the explorer' : 'Not verified on the explorer' }}</dd></div>
              <div v-if="col.creator"><dt>Created</dt><dd>{{ col.creator.ts ? `${dateText(col.creator.ts)}, by ` : 'by ' }}<a class="mono" :href="explorerHref(`/address/${col.creator.address}`)">{{ short(col.creator.address, 6, 4) }}</a></dd></div>
              <div><dt>Creator royalty</dt><dd>{{ col.royaltyBps == null ? 'None set (no ERC-2981)' : `${col.royaltyBps / 100}%` }}<template v-if="col.royaltyTo">, paid to <a class="mono" :href="explorerHref(`/address/${col.royaltyTo}`)">{{ short(col.royaltyTo, 6, 4) }}</a></template></dd></div>
              <div><dt>Market fee</dt><dd>{{ col.feeBps / 100 }}% of each sale; royalties are honoured up to 10%</dd></div>
              <div v-if="col.market"><dt>Market contract</dt><dd><a class="mono" :href="explorerHref(`/address/${col.market}`)">{{ short(col.market, 10, 8) }}</a></dd></div>
            </dl>
          </div>
        </section>
      </div>
      <NBuy v-if="buying && col.market" :item="buying" :market="col.market" :coin="col.coin" :fee-bps="col.feeBps" :col-name="col.name" @close="buying = null" @done="bought" />
    </template>
    <Loading v-else />
  </div>
</template>
