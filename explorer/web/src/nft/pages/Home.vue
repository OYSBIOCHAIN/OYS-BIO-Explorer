<script setup>
// Discover: a featured collection (its pictures on the wall, the ivory label beside them), what is for sale now, the top
// collections and the latest sales, every collection, and how a sale works.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import NImg from '../components/NImg.vue';
import NFault from '../components/NFault.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import NCol from '../components/NCol.vue';
import NMark from '../components/NMark.vue';
import NShells from '../components/NShells.vue';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { appHref, explorerHref } from '../../lib/net.js';
import { isTestnet } from '../../lib/store.js';
import { everySeen, clearSeen } from '../../lib/seen.js';
import { ago, short } from '../../lib/format.js';
import { market, loadCollections, img, avatar, price, pctOf, coin, itemName, collectionOf, RETIRED } from '../lib.js';

const info = ref(null);
const err = ref('');
const showcase = reactive({});
const slide = ref(0);
const win = ref('7d');
const buying = ref(null);

const ranked = computed(() => (market.collections || []).filter((c) => !RETIRED.has(c.address)).sort((x, y) => y.volume7d - x.volume7d || y.volume - x.volume || Number(y.verified) - Number(x.verified) || y.items - x.items));
// featured: the collections people trade first, then verified ones with the most items
const featured = computed(() => ranked.value.filter((c) => c.items > 0).slice(0, 5));
const cur = computed(() => featured.value[slide.value] || null);
// the stage shows one, two or three pictures of the collection (one large, two beside it)
const tiles = computed(() => {
  const c = cur.value;
  if (!c) return [];
  const ids = (showcase[c.address] && showcase[c.address].ids.length ? showcase[c.address].ids : [c.cover]).slice(0, 3);
  // while the others are being read their places are kept, so the first picture does not move when they come
  return showcase[c.address] && showcase[c.address].wait ? [...ids, null, null].slice(0, Math.min(3, Math.max(1, c.items))) : ids;
});
const vol = (c) => (win.value === '24h' ? c.volume24h : win.value === '7d' ? c.volume7d : c.volume);
const top = computed(() => [...ranked.value].sort((x, y) => vol(y) - vol(x) || y.items - x.items).slice(0, 7));
const listings = computed(() => (info.value && info.value.enabled ? [...info.value.listings].sort((x, y) => (y.listedAt || 0) - (x.listedAt || 0)) : []));
// the newest listing hangs large when the rows beside it are full: 1 + 4, or 1 + 8
const hung = computed(() => (listings.value.length >= 9 ? listings.value.slice(0, 9) : listings.value));
const lead = computed(() => [5, 9].includes(hung.value.length));
const sales = computed(() => (info.value && info.value.enabled ? info.value.sales.slice(0, 7) : []));
// a large first card and seven more fill the wall; the tables of volume and sales come only when there is something to rank
const grid = computed(() => ranked.value.slice(0, ranked.value.length >= 7 ? 7 : 4));
const traded = computed(() => sales.value.length > 0 || ranked.value.some((c) => c.volume > 0));
const any = computed(() => ranked.value.length > 0);

async function loadShowcase(c) {
  if (!c || showcase[c.address]) return;
  showcase[c.address] = { ids: c.cover ? [c.cover] : [], wait: true };
  try {
    const d = await api(`/market/collection/${c.address}`);
    showcase[c.address] = { ids: d.showcase || [], creator: d.creator, image: !!d.image, description: d.description };
  } catch {
    showcase[c.address].wait = false;
  }
}
watch(cur, (c) => loadShowcase(c), { immediate: true });
async function load() {
  try {
    info.value = await api('/market');
    err.value = '';
  } catch (e) {
    err.value = e.message;
  }
}
const again = () => Promise.all([loadCollections(true), load()]);
let t;
let auto;
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hold = ref(false);
const stopped = ref(reduce); // for good once the person has turned it by hand
const stage = ref(null);
const onScreen = () => { const r = stage.value && stage.value.getBoundingClientRect(); return !!r && r.bottom > 0 && r.top < window.innerHeight; };
function go(i) {
  if (!featured.value.length) return;
  slide.value = (i + featured.value.length) % featured.value.length;
}
function turn(d) {
  stopped.value = true;
  go(slide.value + d);
}
onMounted(async () => {
  await again();
  t = everySeen(() => { load(); loadCollections(true); }, 30000);
  // the next collection comes only while the stage is on the screen: a change of picture out of sight would move the page under the reader
  if (!reduce) auto = setInterval(() => { if (!stopped.value && !hold.value && !document.hidden && onScreen()) go(slide.value + 1); }, 8000);
});
onBeforeUnmount(() => { clearSeen(t); clearInterval(auto); });
const bought = async () => { await Promise.all([load(), loadCollections(true)]); };
</script>

<template>
<div class="n-home">
    <div class="wrap page-head n-open">
      <h1>Collect and sell NFTs <em>on OysBio Chain</em></h1>
      <p>The NFT marketplace of OysBio Chain. The seller is paid and the NFT is yours in the same transaction. Prices are in {{ coin(isTestnet()) }}.</p>
    </div>
    <div class="wrap desk pg-wrap">
      <section v-if="cur" ref="stage" class="pg-deal n-show" data-test="n-hero" @mouseenter="hold = true" @mouseleave="hold = false" @focusin="hold = true" @focusout="hold = false">
        <RouterLink class="card n-wall" :to="`/collection/${cur.address}`" :aria-label="cur.name">
          <span class="n-hang" :class="`c${tiles.length}`">
            <NImg v-for="(id, i) in tiles" :key="cur.address + id + i" :class="`t${i}`" :src="id != null ? img(cur.address, id) : ''" :label="id != null ? `#${id}` : ''" :seed="cur.address" eager />
          </span>
        </RouterLink>
        <article class="card iv pg-act n-label">
          <header class="n-label-h">
            <span>Featured collection</span>
            <span v-if="featured.length > 1" class="n-turn">
              <button type="button" aria-label="Previous collection" title="Previous collection. The collections then stay until you turn them." @click="turn(-1)"><Icon name="chevL" /></button>
              <b :aria-live="stopped ? 'polite' : 'off'">{{ slide + 1 }} / {{ featured.length }}</b>
              <button type="button" aria-label="Next collection" title="Next collection. The collections then stay until you turn them." @click="turn(1)"><Icon name="chevR" /></button>
            </span>
          </header>
          <div class="n-label-t">
            <h2>{{ cur.name }}</h2>
            <p><NMark :c="cur" /><span v-if="showcase[cur.address] && showcase[cur.address].creator">by <span class="mono">{{ short(showcase[cur.address].creator.address, 6, 4) }}</span></span></p>
          </div>
          <dl class="pg-rows">
            <div><dt>Floor price</dt><dd>{{ cur.floor ? `${price(cur.floor)} ${coin()}` : 'Not listed' }}</dd></div>
            <div><dt>For sale</dt><dd>{{ cur.listed }} of {{ cur.items }}</dd></div>
            <div><dt>Owners</dt><dd>{{ cur.owners }}</dd></div>
            <div><dt>Volume</dt><dd>{{ price(cur.volume) }} {{ coin() }}</dd></div>
          </dl>
          <div class="pg-do"><RouterLink class="btn primary pg-cta" :to="`/collection/${cur.address}`" data-test="n-hero-open">View collection</RouterLink></div>
        </article>
      </section>
      <section v-else class="pg-deal n-show" data-test="n-hero">
        <!-- no collection yet: until the first pictures come, the frames hold shells drawn from the hashes of new blocks -->
        <div class="card n-wall" aria-hidden="true"><NShells /></div>
        <article class="card iv pg-act n-label">
          <header class="n-label-h"><span>{{ market.collections ? 'The first collection' : 'Collections' }}</span></header>
          <div class="n-label-t"><h2>{{ market.collections ? 'The first one could be yours' : market.error ? 'The collections could not be read' : 'Reading the collections…' }}</h2></div>
          <p v-if="market.collections">Make it in OysBio Studio: your pictures, their traits and a royalty. Its source is verified on the explorer the moment it is made.</p>
          <p v-if="market.collections">Until then the frames show shells. The chain draws them: each one grows from the hash of a new block. They are pictures only, not NFTs.</p>
          <div class="pg-do"><a class="btn primary pg-cta" :href="appHref('/create')">Make a collection <span aria-hidden="true">↗</span></a></div>
        </article>
      </section>

      <p v-if="isTestnet()" class="notice warn"><b>Test network.</b> NFTs and {{ coin(isTestnet()) }} here have no value. Make a test collection in <a :href="appHref('/create')">Studio</a> to try selling.</p>
      <section v-if="err && !info" class="card pg-win"><NFault :message="err" @again="again" /></section>
      <p v-else-if="err" class="notice err"><b>The market did not answer.</b> {{ err }}</p>

      <section v-if="any" class="card pg-win" aria-labelledby="n-sale-h">
        <header class="card-h"><h2 id="n-sale-h">For sale now</h2><RouterLink class="n-go" to="/activity?kind=list">All listings</RouterLink></header>
        <div v-if="listings.length" class="n-grid six n-pad" :class="{ lead }" data-test="n-listings">
          <NCard v-for="l in hung" :key="l.collection + l.tokenId" :item="l" :col-name="l.name" :coin="coin()" show-collection @buy="buying = $event" />
        </div>
        <div v-else class="n-none">
          <span class="n-frames" aria-hidden="true"><i></i><i></i><i></i></span>
          <p><b>{{ info ? 'Nothing is for sale right now' : 'Reading the market…' }}</b><template v-if="info">Owners list from their NFT’s page: the price first, then one approval for that NFT.</template></p>
          <RouterLink v-if="info" class="btn" to="/account">Sell one of yours</RouterLink>
        </div>
      </section>

      <section v-if="any && traded" class="pg-deal n-lists">
        <div class="card pg-win" aria-labelledby="n-top-h">
          <header class="card-h"><h2 id="n-top-h">Top collections</h2>
            <div class="seg" role="tablist" aria-label="Time window">
              <button v-for="w in ['24h', '7d', 'All']" :key="w" type="button" role="tab" :aria-selected="win === w" :class="{ on: win === w }" @click="win = w">{{ w }}</button>
            </div>
          </header>
          <div class="table-wrap">
            <table class="n-table">
              <thead><tr><th>Collection</th><th class="r">Floor</th><th class="r">Volume</th></tr></thead>
              <tbody>
                <tr v-for="c in top" :key="c.address">
                  <td><RouterLink class="n-who" :to="`/collection/${c.address}`"><NImg class="n-av" :src="avatar(c)" :label="c.name.slice(0, 1)" :seed="c.address" /><span><b>{{ c.name }}</b><small>{{ c.items }} {{ c.items === 1 ? 'item' : 'items' }}, {{ c.owners }} {{ c.owners === 1 ? 'owner' : 'owners' }}</small></span></RouterLink></td>
                  <td class="r n-num">{{ price(c.floor) }}</td>
                  <td class="r n-num">{{ price(vol(c)) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <footer class="card-f"><RouterLink to="/collections">All {{ market.collections.length }} collections</RouterLink></footer>
        </div>
        <div class="card pg-win" aria-labelledby="n-sold-h">
          <header class="card-h"><h2 id="n-sold-h">Latest sales</h2></header>
          <ul v-if="sales.length" class="n-rows">
            <li v-for="s in sales" :key="s.tx + s.tokenId">
              <RouterLink :to="`/item/${s.collection}/${s.tokenId}`">
                <NImg class="n-av" :src="img(s.collection, s.tokenId)" :label="String(s.name || '#').slice(0, 1)" :seed="s.collection" />
                <span><b>{{ itemName({ ...s, itemName: null }, s.name) }}</b><small>{{ s.ts ? ago(s.ts) : '' }}, to <span class="mono">{{ short(s.buyer, 6, 4) }}</span></small></span>
                <span class="n-num">{{ price(s.price) }} <small>{{ coin() }}</small></span>
              </RouterLink>
            </li>
          </ul>
          <p v-else class="pg-empty"><b>{{ info ? 'No sales yet' : 'Reading…' }}</b></p>
          <footer class="card-f"><RouterLink to="/activity?kind=sale">All sales</RouterLink></footer>
        </div>
      </section>

      <section v-if="grid.length" class="card pg-win" aria-labelledby="n-cols-h">
        <header class="card-h"><h2 id="n-cols-h">Collections</h2><RouterLink class="n-go" to="/collections">Rankings</RouterLink></header>
        <div class="n-cols n-pad" :class="{ lead: grid.length === 7 }">
          <NCol v-for="c in grid" :key="c.address" :c="c"><span>{{ c.floor ? `From ${price(c.floor)} ${coin()}` : 'Not listed' }}</span><span>{{ c.items }} {{ c.items === 1 ? 'item' : 'items' }}</span></NCol>
        </div>
      </section>

      <details id="n-how" class="card n-how">
        <summary><b>How a sale works</b><span>Listing is free, the NFT stays with you until it sells, {{ market.info ? market.info.feeBps / 100 : 2 }}% market fee</span></summary>
        <div>
          <p><b>List</b>Set a price, free of charge. Your NFT stays in your wallet until it sells, and you can cancel any time.</p>
          <p><b>Sell</b>The buyer pays; the NFT, the seller’s share, the creator’s royalty (up to 10%) and the {{ market.info ? market.info.feeBps / 100 : 2 }}% market fee move in one transaction.</p>
          <p><b>What the market can move</b>Only an NFT that is listed, to a buyer who pays the full price. It never holds your NFTs.</p>
          <p><b>What it can charge</b>Never more fee or royalty than on the day you listed.<template v-if="market.info && market.info.market"> The contract, <a class="mono" :href="explorerHref(`/address/${market.info.market}`)">{{ short(market.info.market, 6, 4) }}</a>, has its source verified.</template></p>
        </div>
      </details>
    </div>
    <NBuy v-if="buying && market.info" :item="buying" :market="market.info.market" :coin="coin()" :fee-bps="market.info.feeBps" :col-name="(collectionOf(buying.collection) || {}).name" @close="buying = null" @done="bought" />
  </div>
</template>
