<script setup>
// Discover: a featured collection on a stage, the top collections beside it, what is for sale now, the latest sales,
// every collection, and how a sale works.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { appHref, explorerHref } from '../../lib/net.js';
import { ago, short } from '../../lib/format.js';
import { market, loadCollections, img, avatar, price, pctOf, coin, itemName, collectionOf } from '../lib.js';

const info = ref(null);
const err = ref('');
const showcase = reactive({});
const slide = ref(0);
const win = ref('7d');
const buying = ref(null);

const ranked = computed(() => [...(market.collections || [])].sort((x, y) => y.volume7d - x.volume7d || y.volume - x.volume || Number(y.verified) - Number(x.verified) || y.items - x.items));
// featured: the collections people trade first, then verified ones with the most items
const featured = computed(() => ranked.value.filter((c) => c.items > 0).slice(0, 5));
const cur = computed(() => featured.value[slide.value] || null);
// the stage shows one, two or three pictures of the collection (one large, two beside it)
const tiles = computed(() => {
  const c = cur.value;
  if (!c) return [];
  const ids = (showcase[c.address] && showcase[c.address].ids.length ? showcase[c.address].ids : [c.cover]).slice(0, 3);
  // two pictures side by side come out small: one large picture reads better
  return ids.length === 2 ? ids.slice(0, 1) : ids;
});
const vol = (c) => (win.value === '24h' ? c.volume24h : win.value === '7d' ? c.volume7d : c.volume);
const top = computed(() => [...ranked.value].sort((x, y) => vol(y) - vol(x) || y.items - x.items).slice(0, 8));
const listings = computed(() => (info.value && info.value.enabled ? [...info.value.listings].sort((x, y) => (y.listedAt || 0) - (x.listedAt || 0)).slice(0, 12) : []));
const sales = computed(() => (info.value && info.value.enabled ? info.value.sales.slice(0, 6) : []));
const grid = computed(() => ranked.value.slice(0, 8));

async function loadShowcase(c) {
  if (!c || showcase[c.address]) return;
  showcase[c.address] = { ids: c.cover ? [c.cover] : [] };
  try {
    const d = await api(`/market/collection/${c.address}`);
    showcase[c.address] = { ids: d.showcase || [], creator: d.creator, image: !!d.image, description: d.description };
  } catch {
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
let t;
let auto;
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hold = ref(false);
function go(i) {
  if (!featured.value.length) return;
  slide.value = (i + featured.value.length) % featured.value.length;
}
onMounted(async () => {
  await Promise.all([loadCollections(true), load()]);
  t = setInterval(() => { load(); loadCollections(true); }, 30000);
  if (!reduce) auto = setInterval(() => { if (!hold.value && !document.hidden) go(slide.value + 1); }, 8000);
});
onBeforeUnmount(() => { clearInterval(t); clearInterval(auto); });
const bought = async () => { await Promise.all([load(), loadCollections(true)]); };
const toHow = () => { const el = document.getElementById('n-how'); if (el) el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); };
</script>

<template>
  <div class="n-page n-home">
    <section class="n-wrap n-hero" data-test="n-hero">
      <div v-if="cur" class="n-stage" @mouseenter="hold = true" @mouseleave="hold = false" @focusin="hold = true" @focusout="hold = false">
        <div class="n-mosaic" :class="`c${tiles.length}`" aria-hidden="true">
          <span v-for="(id, i) in tiles" :key="cur.address + id + i" class="n-tile" :class="`t${i}`">
            <NImg :src="id != null ? img(cur.address, id) : ''" :label="id != null ? `#${id}` : ''" :seed="cur.address" eager />
          </span>
        </div>
        <div class="n-stage-copy">
          <span class="n-kicker"><i />Featured collection</span>
          <h1 class="n-stage-title">{{ cur.name }}</h1>
          <p class="n-stage-by">
            <span v-if="showcase[cur.address] && showcase[cur.address].creator">by <span class="mono">{{ short(showcase[cur.address].creator.address, 6, 4) }}</span></span>
            <span v-if="cur.studio" class="n-badge">Made with OysBio Studio</span>
            <span v-else-if="cur.verified" class="n-badge">Source verified</span>
            <span v-else class="n-badge warn">Unverified contract</span>
          </p>
          <dl class="n-stage-facts">
            <div><dt>Floor</dt><dd><b class="mono">{{ price(cur.floor) }}</b> <small v-if="cur.floor">{{ coin() }}</small></dd></div>
            <div><dt>Items</dt><dd><b class="mono">{{ cur.items }}</b></dd></div>
            <div><dt>Owners</dt><dd><b class="mono">{{ cur.owners }}</b></dd></div>
            <div><dt>Listed</dt><dd><b class="mono">{{ cur.listed }}</b> <small>{{ pctOf(cur.listed, cur.items) }}</small></dd></div>
            <div><dt>Volume</dt><dd><b class="mono">{{ price(cur.volume) }}</b> <small>{{ coin() }}</small></dd></div>
          </dl>
          <div class="n-stage-act">
            <RouterLink class="n-btn lime" :to="`/collection/${cur.address}`" data-test="n-hero-open">View collection <Icon name="arrowRight" /></RouterLink>
            <div v-if="featured.length > 1" class="n-dots" role="tablist" aria-label="Featured collections">
              <button v-for="(c, i) in featured" :key="c.address" type="button" role="tab" :aria-selected="i === slide" :aria-label="c.name" :class="{ on: i === slide }" @click="go(i)" />
            </div>
          </div>
        </div>
      </div>
      <div v-else class="n-stage n-stage-empty">
        <!-- no collection yet: the frames wait for the first pictures -->
        <div class="n-mosaic c3 n-frames" aria-hidden="true">
          <span class="n-tile n-slot t0">
            <svg class="n-rings" viewBox="0 0 240 160" fill="none"><circle cx="94" cy="80" r="54" /><circle cx="146" cy="80" r="54" /><rect class="n-rings-key" x="114" y="74" width="12" height="12" transform="rotate(45 120 80)" /></svg>
            <em>#1</em>
          </span>
          <span class="n-tile n-slot t1"><em>#2</em></span>
          <span class="n-tile n-slot t2"><em>#3</em></span>
        </div>
        <div class="n-stage-copy">
          <span class="n-kicker"><i />NFT market</span>
          <h1 class="n-stage-title">Collect and sell NFTs <span class="n-stage-mute">on OysBio Chain.</span></h1>
          <p class="n-stage-by n-stage-lede">{{ market.collections ? 'No collections yet. Make the first one in OysBio Studio: pictures, traits and a royalty, verified on the explorer the moment it is made.' : 'Reading the collections…' }}</p>
          <div class="n-stage-act">
            <a class="n-btn lime" :href="appHref('/create')">Make a collection <span aria-hidden="true">↗</span></a>
            <a class="n-stage-link" href="#n-how" @click.prevent="toHow">How a sale works</a>
          </div>
        </div>
      </div>

      <aside class="n-top" aria-labelledby="n-top-h">
        <header><h2 id="n-top-h">Top collections</h2>
          <div v-if="top.length" class="n-seg" role="tablist" aria-label="Time window">
            <button v-for="w in ['24h', '7d', 'All']" :key="w" type="button" role="tab" :aria-selected="win === w" :class="{ on: win === w }" @click="win = w">{{ w }}</button>
          </div>
        </header>
        <div class="n-top-cols"><span>Collection</span><span>Floor</span><span>Volume</span></div>
        <template v-if="!top.length">
          <ol class="n-top-list n-top-ghost" aria-hidden="true">
            <li v-for="i in 5" :key="i"><span class="n-rankno mono">{{ i }}</span><i class="n-ghost-av" /><span class="n-ghost-bar" /><span class="n-ghost-bar sm" /><span class="n-ghost-bar sm" /></li>
          </ol>
          <p class="n-top-note">{{ market.collections ? 'Collections rank here by volume, with their floor price, from the first sale on.' : 'Reading…' }}</p>
        </template>
        <ol v-else class="n-top-list">
          <li v-for="(c, i) in top" :key="c.address">
            <RouterLink :to="`/collection/${c.address}`">
              <span class="n-rankno mono">{{ i + 1 }}</span>
              <NImg class="n-av" :src="avatar(c)" :seed="c.address" />
              <span class="n-top-name"><b>{{ c.name }}</b><small>{{ c.items }} items · {{ c.owners }} owners</small></span>
              <span class="mono n-top-num">{{ price(c.floor) }}</span>
              <span class="mono n-top-num">{{ price(vol(c)) }}</span>
            </RouterLink>
          </li>
        </ol>
        <RouterLink class="n-more" to="/collections">All collections <Icon name="arrowRight" /></RouterLink>
      </aside>
    </section>

    <section class="n-wrap n-sec" aria-labelledby="n-sale-h">
      <header class="n-sec-head"><h2 id="n-sale-h">For sale now</h2><RouterLink class="n-more" to="/activity?kind=list">All listings <Icon name="arrowRight" /></RouterLink></header>
      <div v-if="listings.length" class="n-grid six" data-test="n-listings">
        <NCard v-for="l in listings" :key="l.collection + l.tokenId" :item="l" :col-name="l.name" :coin="coin()" show-collection @buy="buying = $event" />
      </div>
      <div v-else class="n-ghostwall">
        <span v-for="i in 6" :key="i" class="n-ghost" aria-hidden="true" />
        <p class="n-ghost-msg"><b>{{ info ? 'Nothing is for sale right now' : 'Reading the market…' }}</b><span v-if="info">Owners list from their NFT’s page: the price first, then one approval for that NFT.</span></p>
      </div>
    </section>

    <section class="n-wrap n-sec" :class="sales.length || !info ? 'n-two' : 'n-how-only'">
      <div v-if="sales.length || !info" aria-labelledby="n-sold-h">
        <header class="n-sec-head"><h2 id="n-sold-h">Latest sales</h2><RouterLink class="n-more" to="/activity?kind=sale">All sales <Icon name="arrowRight" /></RouterLink></header>
        <ul v-if="sales.length" class="n-rows">
          <li v-for="s in sales" :key="s.tx + s.tokenId">
            <RouterLink :to="`/item/${s.collection}/${s.tokenId}`">
              <NImg class="n-thumb" :src="img(s.collection, s.tokenId)" :label="`#${s.tokenId}`" :seed="s.collection" />
              <span class="n-row-main"><b>{{ itemName({ ...s, itemName: null }, s.name) }}</b><small>to <span class="mono">{{ short(s.buyer, 6, 4) }}</span> · {{ s.ts ? ago(s.ts) : '' }}</small></span>
              <span class="n-row-num"><b class="mono">{{ price(s.price) }}</b> <small>{{ coin() }}</small></span>
            </RouterLink>
          </li>
        </ul>
        <p v-else class="n-empty">{{ info ? 'No sales yet on this network.' : 'Reading…' }}</p>
      </div>
      <div id="n-how" class="n-how" aria-labelledby="n-how-h">
        <h2 id="n-how-h">How a sale works</h2>
        <dl class="n-facts">
          <div><dt>Listing</dt><dd>Free. Set a price; your NFT stays in your wallet until it sells, and you can cancel any time.</dd></div>
          <div><dt>One transaction</dt><dd>The buyer pays; the NFT, the seller’s share, the creator’s royalty (up to 10%) and the market fee ({{ market.info ? market.info.feeBps / 100 : 2 }}%) move together. A listing never pays more fee or royalty than when it was made.</dd></div>
          <div><dt>What the market can do</dt><dd>Move only an NFT that is listed, to a buyer who pays the full price. It never holds your NFTs.</dd></div>
          <div v-if="market.info && market.info.market"><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${market.info.market}`)">{{ short(market.info.market, 8, 6) }}</a>, source verified</dd></div>
        </dl>
      </div>
    </section>

    <section v-if="grid.length" class="n-wrap n-sec" aria-labelledby="n-cols-h">
      <header class="n-sec-head"><h2 id="n-cols-h">Collections</h2><RouterLink class="n-more" to="/collections">Rankings <Icon name="arrowRight" /></RouterLink></header>
      <div class="n-colgrid">
        <RouterLink v-for="c in grid" :key="c.address" class="n-colcard" :to="`/collection/${c.address}`">
          <NImg class="n-colcard-img" :src="c.cover != null ? img(c.address, c.cover) : ''" :label="c.symbol" :seed="c.address" />
          <span class="n-colcard-cap">
            <NImg class="n-av" :src="avatar(c)" :seed="c.address" />
            <b>{{ c.name }}</b>
            <span class="n-colcard-facts"><span>Floor <b class="mono">{{ price(c.floor) }}</b></span><span><b class="mono">{{ c.items }}</b> items</span></span>
          </span>
        </RouterLink>
      </div>
    </section>
    <p v-if="err" class="n-wrap n-err">{{ err }}</p>
    <NBuy v-if="buying && market.info" :item="buying" :market="market.info.market" :coin="coin()" :fee-bps="market.info.feeBps"   :col-name="(collectionOf(buying.collection) || {}).name" @close="buying = null" @done="bought" />
  </div>
</template>
