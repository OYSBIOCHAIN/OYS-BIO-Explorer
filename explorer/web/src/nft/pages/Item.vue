<script setup>
// One NFT: the picture, what it is (traits with how rare each is, the contract), who holds it, its price and what
// you can do (buy; or, as its holder, list, change the price, finish a listing or cancel it), its sales and its
// provenance from the mint, and more from the collection.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { explorerHref } from '../../lib/net.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { copy } from '../../lib/store.js';
import { ago, short, dateText } from '../../lib/format.js';
import { img, price, isMe, list, cancel, approveOnly, marketError, loadCollections } from '../lib.js';

const route = useRoute();
const addr = computed(() => String(route.params.addr).toLowerCase());
const id = computed(() => String(route.params.id));
const it = ref(null);
const meta = ref(null);
const err = ref('');
const buying = ref(null);
const step = ref('');
const msg = ref('');
const fail = ref('');
const tx = ref('');
const priceIn = ref('');
const days = ref(0);
const editing = ref(false);

async function load() {
  try {
    it.value = await api(`/market/item/${addr.value}/${id.value}`);
    err.value = '';
  } catch (e) {
    err.value = e.status === 404 ? e.message : e.message || 'Could not read this NFT.';
  }
}
async function loadMeta() {
  try {
    const m = await api(`/nft/${addr.value}/${id.value}`);
    meta.value = { name: m.name, description: m.description, attributes: m.attributes || [], metadataUrl: m.metadataUrl, imageUrl: m.imageUrl, error: m.error };
  } catch {
    meta.value = { attributes: [] };
  }
}
const title = computed(() => (meta.value && meta.value.name) || (it.value ? `${it.value.collection.name} #${id.value}` : `#${id.value}`));
const mine = computed(() => it.value && isMe(it.value.owner));
const L = computed(() => it.value && it.value.listing);
const forSale = computed(() => L.value && L.value.live);
const waiting = computed(() => L.value && !L.value.live && !L.value.approved);
const sym = computed(() => (it.value ? it.value.coin : 'OYS'));
const youGet = computed(() => {
  const v = Number(priceIn.value);
  if (!(v > 0) || !it.value) return '';
  const fee = (it.value.feeBps || 0) / 10000;
  const roy = (it.value.royaltyBps || 0) / 10000;
  return `You receive about ${price(v * (1 - fee - roy))} ${sym.value} (${(it.value.feeBps || 0) / 100}% market fee${roy ? `, ${roy * 100}% creator royalty` : ''}). A later rise of either does not apply to this listing.`;
});
const traitsShown = computed(() => (it.value && it.value.traits) || (meta.value ? meta.value.attributes.map((a) => ({ type: a.type, value: a.value, count: null, of: null })) : []));

async function act(fn, done) {
  fail.value = '';
  msg.value = '';
  tx.value = '';
  try {
    if (!wallet.account) await connect();
    tx.value = await fn((s) => (step.value = s));
    step.value = '';
    msg.value = done;
    editing.value = false;
    priceIn.value = '';
    await load();
    loadCollections(true);
  } catch (e) {
    step.value = '';
    fail.value = e && e.code === 4001 ? walletError(e) : marketError(e);
    await load();
  }
}
const item = () => ({ collection: addr.value, tokenId: id.value });
const doList = () => act((s) => list(it.value.market, item(), priceIn.value, Number(days.value), s), `Listed for ${price(priceIn.value)} ${sym.value}.`);
const doCancel = () => act((s) => cancel(it.value.market, item(), s), 'No longer for sale.');
const doApprove = () => act((s) => approveOnly(it.value.market, item(), s), 'The listing is active.');
function openBuy() {
  buying.value = { collection: addr.value, tokenId: id.value, price: L.value.price, priceWei: L.value.priceWei, seller: L.value.seller, name: title.value };
}
const bought = async () => { await load(); loadCollections(true); };
const LABEL = { sale: 'Sale', list: 'Listed', cancel: 'Cancelled', mint: 'Minted', transfer: 'Transfer', burn: 'Burned' };
const expiresText = (e) => (e ? `Ends ${dateText(e)}` : 'No end date');
// the sales as a small chart: one point per sale, oldest first
const chart = computed(() => {
  const s = (it.value && it.value.sales) || [];
  if (s.length < 1) return null;
  const vals = s.map((x) => Number(x.price));
  const hi = Math.max(...vals) || 1;
  const w = 320;
  const h = 96;
  const pts = vals.map((v, i) => [s.length === 1 ? w / 2 : (i / (s.length - 1)) * (w - 16) + 8, h - 10 - (v / hi) * (h - 24)]);
  return { w, h, pts, line: pts.map((p) => p.join(',')).join(' '), hi };
});
let t;
onMounted(async () => {
  await Promise.all([load(), loadMeta()]);
  t = setInterval(load, 30000);
});
onBeforeUnmount(() => clearInterval(t));
</script>

<template>
  <div class="n-page n-wrap">
    <p v-if="err && !it" class="n-empty" role="alert">{{ err }} <RouterLink :to="`/collection/${addr}`">Open the collection</RouterLink></p>
    <template v-else-if="it">
      <div class="n-item">
        <div class="n-frame n-item-frame"><NImg :src="img(addr, id)" :label="`#${id}`" :seed="addr" :alt="title" eager /></div>
        <div class="n-item-media">
          <section v-if="traitsShown.length" class="n-panel" aria-labelledby="n-tr-h">
            <h2 id="n-tr-h">Traits</h2>
            <ul class="n-traitgrid">
              <li v-for="t in traitsShown" :key="t.type + t.value">
                <RouterLink :to="{ path: `/collection/${addr}`, query: { t: `${t.type}:${t.value}` } }">
                  <small>{{ t.type }}</small><b>{{ t.value }}</b><em v-if="t.count">{{ t.count }} of {{ t.of }} · {{ Math.round((t.count / t.of) * 1000) / 10 }}%</em>
                </RouterLink>
              </li>
            </ul>
          </section>
          <section class="n-panel" aria-labelledby="n-det-h">
            <h2 id="n-det-h">Details</h2>
            <dl class="n-facts">
              <div><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${addr}`)">{{ short(addr, 8, 6) }}</a> <button class="n-icon xs" type="button" aria-label="Copy the contract address" @click="copy(addr)"><Icon name="copy" /></button></dd></div>
              <div><dt>Token ID</dt><dd class="mono">{{ id }}</dd></div>
              <div><dt>Standard</dt><dd>ERC-721 · {{ sym === 'tOYS' ? 'OysBio Chain Testnet' : 'OysBio Chain' }}</dd></div>
              <div v-if="meta && meta.metadataUrl"><dt>Metadata</dt><dd><a :href="meta.metadataUrl" target="_blank" rel="noopener nofollow">Stored off the chain ↗</a></dd></div>
              <div v-else-if="meta && !meta.error"><dt>Metadata</dt><dd>Stored on the chain</dd></div>
              <div><dt>Creator royalty</dt><dd>{{ it.royaltyBps ? `${it.royaltyBps / 100}%` : 'None' }}</dd></div>
            </dl>
          </section>
        </div>

        <div class="n-item-main">
          <RouterLink class="n-item-col" :to="`/collection/${addr}`">
            <span>{{ it.collection.name }}</span>
            <span v-if="it.collection.studio" class="n-badge">Studio</span><span v-else-if="it.collection.verified" class="n-badge">Verified</span><span v-else class="n-badge warn">Unverified contract</span>
          </RouterLink>
          <h1 class="n-item-title">{{ title }}</h1>
          <p class="n-item-own">
            Owned by <RouterLink class="mono" :to="`/account/${it.owner}`">{{ short(it.owner, 6, 4) }}</RouterLink><span v-if="mine" class="n-you"> (you)</span>
            <span v-if="it.rank" class="n-rank" :title="'From how rare its traits are in this collection'">Rarity #{{ it.rank }} of {{ it.collection.items }}</span>
          </p>
          <p v-if="meta && meta.description" class="n-item-desc">{{ meta.description }}</p>

          <section class="n-buybox" data-test="n-buybox">
            <template v-if="forSale">
              <span class="n-kicker"><i class="on" />For sale · {{ expiresText(L.expires) }}</span>
              <p class="n-bigprice"><b class="mono">{{ price(L.price) }}</b> <span>{{ sym }}</span></p>
              <div v-if="!mine" class="n-buyrow">
                <button class="n-btn lime lg" type="button" data-test="n-buynow" @click="openBuy">Buy now</button>
              </div>
              <div v-else class="n-buyrow">
                <button class="n-btn ghost" type="button" :disabled="!!step" @click="editing = !editing">Change price</button>
                <button class="n-btn ghost" type="button" :disabled="!!step" data-test="n-cancel" @click="doCancel">{{ step && !editing ? step : 'Cancel listing' }}</button>
              </div>
            </template>
            <template v-else-if="waiting && mine">
              <span class="n-kicker"><i />Price set, not active yet</span>
              <p class="n-bigprice"><b class="mono">{{ price(L.price) }}</b> <span>{{ sym }}</span></p>
              <p class="n-muted">The market still needs your approval for this one NFT before anyone can buy it.</p>
              <div class="n-buyrow"><button class="n-btn ink" type="button" :disabled="!!step" data-test="n-finish" @click="doApprove">{{ step || 'Finish listing' }}</button><button class="n-btn ghost" type="button" :disabled="!!step" @click="doCancel">Remove the price</button></div>
            </template>
            <template v-else>
              <span class="n-kicker"><i />Not for sale</span>
              <p class="n-bigprice muted">{{ it.lastSale ? `Last sale ${price(it.lastSale.price)} ${sym}` : 'Not listed' }}</p>
              <p v-if="!mine" class="n-muted">The holder has not set a price. Offers are not part of this market yet.</p>
            </template>

            <form v-if="mine && (!forSale || editing) && !(waiting && !editing)" class="n-listform" data-test="n-listform" @submit.prevent="doList">
              <label class="n-field big"><input v-model="priceIn" type="text" inputmode="decimal" placeholder="Price" :aria-label="`Price in ${sym}`" data-test="n-price"><em>{{ sym }}</em></label>
              <label class="n-select"><span>Ends</span><select v-model="days" aria-label="Listing ends"><option :value="0">Never</option><option :value="1">In 1 day</option><option :value="7">In 7 days</option><option :value="30">In 30 days</option></select></label>
              <button class="n-btn ink" type="submit" :disabled="!!step" data-test="n-list">{{ step || (forSale ? 'Set the new price' : 'List for sale') }}</button>
              <small v-if="youGet">{{ youGet }}</small>
              <small v-else>Your wallet asks twice: the price, then the approval of this one NFT. It stays in your wallet until it sells.</small>
            </form>
            <p v-if="msg" class="n-ok-msg" data-test="n-msg">{{ msg }} <a v-if="tx" :href="explorerHref(`/tx/${tx}`)" target="_blank" rel="noopener">View the transaction ↗</a></p>
            <p v-if="fail" class="n-err" role="alert">{{ fail }}</p>
            <p v-if="!wallet.account" class="n-muted sm">Holding this NFT? <button class="n-link" type="button" @click="connect().catch(() => {})">Connect your wallet</button> to list it.</p>
          </section>

          <section class="n-panel" aria-labelledby="n-ph-h">
            <h2 id="n-ph-h">Price history</h2>
            <p v-if="it.sales.length === 1" class="n-muted">One sale: <b class="mono">{{ price(it.sales[0].price) }}</b> {{ sym }}{{ it.sales[0].ts ? `, ${ago(it.sales[0].ts)}` : '' }}.</p>
            <svg v-else-if="chart" class="n-chart" :viewBox="`0 0 ${chart.w} ${chart.h}`" role="img" :aria-label="`${it.sales.length} sales, highest ${price(chart.hi)} ${sym}`">
              <polyline :points="chart.line" fill="none" stroke="currentColor" stroke-width="1.6" />
              <circle v-for="(p, i) in chart.pts" :key="i" :cx="p[0]" :cy="p[1]" r="3" />
            </svg>
            <p v-else class="n-muted">No sales yet.</p>
          </section>

          <section class="n-panel" aria-labelledby="n-pv-h">
            <h2 id="n-pv-h">Provenance</h2>
            <ol class="n-prov" data-test="n-prov">
              <li v-for="h in it.history" :key="h.tx + h.kind + h.block">
                <span class="n-ev" :class="h.kind">{{ LABEL[h.kind] }}</span>
                <span class="n-prov-main">
                  <template v-if="h.kind === 'sale'"><RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink> → <RouterLink class="mono" :to="`/account/${h.to}`">{{ short(h.to, 6, 4) }}</RouterLink></template>
                  <template v-else-if="h.kind === 'mint'">to <RouterLink class="mono" :to="`/account/${h.to}`">{{ short(h.to, 6, 4) }}</RouterLink></template>
                  <template v-else-if="h.kind === 'transfer' || h.kind === 'burn'"><RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink> → <span class="mono">{{ short(h.to, 6, 4) }}</span></template>
                  <template v-else>by <RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink></template>
                </span>
                <span class="n-prov-price"><template v-if="h.price"><b class="mono">{{ price(h.price) }}</b> {{ sym }}</template></span>
                <a class="n-prov-when" :href="explorerHref(`/tx/${h.tx}`)" :title="`Block ${h.block}`">{{ h.ts ? ago(h.ts) : `block ${h.block}` }} ↗</a>
              </li>
            </ol>
          </section>
        </div>
      </div>

      <section v-if="it.more.length" class="n-sec" aria-labelledby="n-more-h">
        <header class="n-sec-head"><h2 id="n-more-h">More from {{ it.collection.name }}</h2><RouterLink class="n-more" :to="`/collection/${addr}`">View collection <Icon name="arrowRight" /></RouterLink></header>
        <div class="n-grid six">
          <NCard v-for="m in it.more.slice(0, 6)" :key="m" :item="{ tokenId: m }" :collection="addr" :col-name="it.collection.name" :coin="sym" />
        </div>
      </section>
      <NBuy v-if="buying" :item="buying" :market="it.market" :coin="sym" :fee-bps="it.feeBps" :col-name="it.collection.name" @close="buying = null" @done="bought" />
    </template>
    <div v-else class="n-skel-head" aria-busy="true" />
  </div>
</template>
