<script setup>
// Rankings: every NFT collection on this network with its floor, volume, sales, items, owners and what is listed.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import NImg from '../components/NImg.vue';
import Icon from '../../components/Icon.vue';
import { market, loadCollections, avatar, price, pctOf, coin } from '../lib.js';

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
const change = (c) => (c.volumePrev24h > 0 ? Math.round(((c.volume24h - c.volumePrev24h) / c.volumePrev24h) * 1000) / 10 : null);
onMounted(() => loadCollections(true));
</script>

<template>
  <div class="n-page n-wrap">
    <header class="n-pagehead">
      <span class="n-kicker"><i />Rankings</span>
      <h1>Collections <span class="n-quiet">on {{ market.info && market.info.coin === 'tOYS' ? 'the OysBio testnet' : 'OysBio Chain' }}</span></h1>
    </header>
    <div class="n-toolbar">
      <label class="n-field"><Icon name="search" /><input v-model="q" type="search" placeholder="Filter by name or address" aria-label="Filter collections"></label>
      <label class="n-select"><span>Sort</span><select v-model="sort" aria-label="Sort collections"><option v-for="[k, l] in SORTS" :key="k" :value="k">{{ l }}</option></select></label>
      <span class="n-count mono">{{ rows.length }} {{ rows.length === 1 ? 'collection' : 'collections' }}</span>
    </div>
    <div v-if="!market.collections" class="n-skel-table" aria-busy="true"><span v-for="i in 6" :key="i" /></div>
    <p v-else-if="!rows.length" class="n-empty">{{ q ? 'No collection matches that name.' : 'No NFT collections on this network yet.' }}</p>
    <div v-else class="n-tablewrap">
      <table class="n-table" data-test="n-rankings">
        <thead><tr><th class="n-c-rank">#</th><th>Collection</th><th class="r">Floor</th><th class="r">24h volume</th><th class="r hide-m">7d volume</th><th class="r hide-m">All time</th><th class="r hide-s">Sales</th><th class="r hide-s">Items</th><th class="r hide-s">Owners</th><th class="r hide-m">Listed</th></tr></thead>
        <tbody>
          <tr v-for="(c, i) in rows" :key="c.address">
            <td class="n-c-rank mono">{{ i + 1 }}</td>
            <td>
              <RouterLink class="n-c-name" :to="`/collection/${c.address}`">
                <NImg class="n-av" :src="avatar(c)" :seed="c.address" />
                <span><b>{{ c.name }}</b><small><span v-if="c.studio" class="n-ver">Made with OysBio Studio</span><span v-else-if="c.verified" class="n-ver">Source verified</span><span v-else class="n-unv" title="Anyone can deploy a contract with any name. Check the address before you buy.">Unverified contract</span></small></span>
              </RouterLink>
            </td>
            <td class="r"><b class="mono">{{ price(c.floor) }}</b> <small v-if="c.floor">{{ coin() }}</small></td>
            <td class="r"><span class="mono">{{ price(c.volume24h) }}</span><small v-if="change(c) != null" :class="change(c) >= 0 ? 'n-up' : 'n-down'"> {{ change(c) >= 0 ? '+' : '' }}{{ change(c) }}%</small></td>
            <td class="r hide-m mono">{{ price(c.volume7d) }}</td>
            <td class="r hide-m mono">{{ price(c.volume) }}</td>
            <td class="r hide-s mono">{{ c.sales }}</td>
            <td class="r hide-s mono">{{ c.items }}</td>
            <td class="r hide-s"><span class="mono">{{ c.owners }}</span> <small>{{ pctOf(c.owners, c.items) }}</small></td>
            <td class="r hide-m"><span class="mono">{{ c.listed }}</span> <small>{{ pctOf(c.listed, c.items) }}</small></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="n-note">Volumes are sales through the OysBio NFT market, in {{ coin() }}. Anyone can deploy a collection: a verified source and the Studio mark are on the explorer, not a judgement of the art or its value.</p>
  </div>
</template>
