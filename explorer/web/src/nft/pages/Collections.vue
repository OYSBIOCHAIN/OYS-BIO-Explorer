<script setup>
// Rankings: every NFT collection on this network with its floor, volume, sales, items, owners and what is listed.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NImg from '../components/NImg.vue';
import NFault from '../components/NFault.vue';
import Icon from '../../components/Icon.vue';
import { PageHead } from '../../components/Ui.js';
import { appHref } from '../../lib/net.js';
import { isTestnet } from '../../lib/store.js';
import { short } from '../../lib/format.js';
import { market, loadCollections, avatar, price, pctOf, coin, hasTwin } from '../lib.js';

const route = useRoute();
const router = useRouter();
const q = ref(String(route.query.q || ''));
const SORTS = [['volume', 'Volume, 7 days'], ['volume24h', 'Volume, 24 hours'], ['total', 'Volume, all time'], ['floor', 'Floor price'], ['items', 'Items'], ['owners', 'Owners'], ['listed', 'Listed'], ['new', 'Newest']];
const sort = ref(SORTS.some(([k]) => k === route.query.sort) ? String(route.query.sort) : 'volume');
watch([sort, q], () => router.replace({ query: { ...(sort.value !== 'volume' ? { sort: sort.value } : {}), ...(q.value ? { q: q.value } : {}) } }));
const big = (w) => BigInt(w || 0);
const BY = {
  volume: (x, y) => y.volume7d - x.volume7d || y.volume - x.volume || y.items - x.items,
  volume24h: (x, y) => y.volume24h - x.volume24h || y.volume7d - x.volume7d || y.items - x.items,
  total: (x, y) => y.volume - x.volume || y.items - x.items,
  floor: (x, y) => (x.floorWei == null) - (y.floorWei == null) || (x.floorWei != null && y.floorWei != null ? (big(y.floorWei) > big(x.floorWei) ? 1 : big(y.floorWei) < big(x.floorWei) ? -1 : 0) : 0),
  items: (x, y) => y.items - x.items,
  owners: (x, y) => y.owners - x.owners,
  listed: (x, y) => y.listed - x.listed || y.items - x.items,
  new: (x, y) => y.firstBlock - x.firstBlock,
};
const rows = computed(() => {
  const s = q.value.trim().toLowerCase();
  return [...(market.collections || [])].filter((c) => !s || c.name.toLowerCase().includes(s) || c.symbol.toLowerCase().includes(s) || c.address.startsWith(s)).sort(BY[sort.value]);
});
// a long list opens with the collections that have sales or something for sale; the others are one press away, and a search or another order shows all
const all = ref(false);
const alive = computed(() => rows.value.filter((c) => c.volume > 0 || c.listed > 0));
const folded = computed(() => !all.value && !q.value && sort.value === 'volume' && rows.value.length > 25 && alive.value.length >= 5 && alive.value.length < rows.value.length);
const shown = computed(() => (folded.value ? alive.value : rows.value));
const change = (c) => (c.volumePrev24h > 0 ? Math.round(((c.volume24h - c.volumePrev24h) / c.volumePrev24h) * 1000) / 10 : null);
onMounted(() => loadCollections(true));
</script>

<template>
<div>
    <PageHead :crumbs="['Collections']" title="Every collection," quiet="ranked by volume" :sub="`Floor prices and sales through the OysBio NFT market, in ${coin(isTestnet())}.`" />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win">
        <header class="card-h n-bar">
          <label class="n-find"><Icon name="search" /><input v-model="q" type="search" placeholder="Name or address" aria-label="Filter collections"></label>
          <span v-if="market.collections" class="tag-r">{{ rows.length }} {{ rows.length === 1 ? 'collection' : 'collections' }}</span>
          <label class="n-sort"><span>Sort</span><select v-model="sort" aria-label="Sort collections"><option v-for="[k, l] in SORTS" :key="k" :value="k">{{ l }}</option></select></label>
        </header>
        <NFault v-if="market.error && !market.collections" :message="market.error" @again="loadCollections(true)" />
        <div v-else-if="!market.collections" class="n-wait" aria-busy="true"><span v-for="i in 6" :key="i" class="skeleton" /></div>
        <p v-else-if="!rows.length" class="pg-empty"><Spot k="empty" /><b>{{ q ? 'No collection matches that name' : 'No NFT collections on this network yet' }}</b><a v-if="!q" :href="appHref('/create')">Make the first one in Studio ↗</a></p>
        <div v-else class="table-wrap">
          <table class="n-table n-rankings" data-test="n-rankings">
            <thead><tr><th>Collection</th><th class="r">Floor</th><th class="r">24h<span class="n-hide-s"> volume</span></th><th class="r n-hide-m">7d volume</th><th class="r n-hide-m">All time</th><th class="r n-hide-s">Sales</th><th class="r n-hide-s">Items</th><th class="r n-hide-s">Owners</th><th class="r n-hide-m">Listed</th></tr></thead>
            <tbody>
              <tr v-for="c in shown" :key="c.address">
                <td>
                  <RouterLink class="n-who" :to="`/collection/${c.address}`">
                    <NImg class="n-av" :src="avatar(c)" :label="c.name.slice(0, 1)" :seed="c.address" />
                    <span><b>{{ c.name }}<i v-if="hasTwin(c)" class="n-tw mono">{{ short(c.address, 6, 4) }}</i></b><small v-if="c.studio" class="n-ver">Made with OysBio Studio</small><small v-else-if="c.verified" class="n-ver">Source verified</small><small v-else class="n-unv" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</small></span>
                  </RouterLink>
                </td>
                <td class="r"><b class="n-num">{{ price(c.floor) }}</b> <small v-if="c.floor">{{ coin() }}</small></td>
                <td class="r"><span class="n-num">{{ price(c.volume24h) }}</span><small v-if="change(c) != null" class="n-chg" :class="change(c) >= 0 ? 'n-up' : 'n-down'"> {{ change(c) >= 0 ? '+' : '' }}{{ change(c) }}%</small></td>
                <td class="r n-hide-m n-num">{{ price(c.volume7d) }}</td>
                <td class="r n-hide-m n-num">{{ price(c.volume) }}</td>
                <td class="r n-hide-s n-num">{{ c.sales }}</td>
                <td class="r n-hide-s n-num">{{ c.items }}</td>
                <td class="r n-hide-s"><span class="n-num">{{ c.owners }}</span> <small>{{ pctOf(c.owners, c.items) }}</small></td>
                <td class="r n-hide-m"><span class="n-num">{{ c.listed }}</span> <small>{{ pctOf(c.listed, c.items) }}</small></td>
              </tr>
            </tbody>
          </table>
        </div>
        <footer v-if="folded" class="card-f"><button type="button" class="n-all" @click="all = true">Show all {{ rows.length }}, also those without a sale</button></footer>
        <p class="pg-cap">Anyone can deploy a collection. A verified source and the Studio mark say what the explorer knows about the contract; they do not judge the art or its value.</p>
      </section>
    </div>
  </div>
</template>
