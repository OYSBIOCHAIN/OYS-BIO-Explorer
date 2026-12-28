<script setup>
// One NFT: the picture on the wall and the ivory label beside it, which says who holds it, its price and what you can do
// (buy; or, as its holder, list, change the price, finish a listing or cancel it). Below: what it is (the contract, the
// traits with how rare each is), its history from the mint, and more from the collection.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import NMark from '../components/NMark.vue';
import NPrior from '../components/NPrior.vue';
import NFault from '../components/NFault.vue';
import WalletNet from '../../components/WalletNet.vue';
import Icon from '../../components/Icon.vue';
import { PageHead, Loading } from '../../components/Ui.js';
import { api } from '../../lib/api.js';
import { explorerHref } from '../../lib/net.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { once } from '../../lib/once.js';
import { copy } from '../../lib/store.js';
import { everySeen, clearSeen } from '../../lib/seen.js';
import { ago, short, dateText } from '../../lib/format.js';
import { img, idText, price, isMe, list, cancel, approveOnly, marketError, loadCollections, collectionOf, nftPriceWarning, httpsLink, nameOfToken, isNamesContract, traitShown } from '../lib.js';
import { parseNftPrice } from '../../lib/dex-guard.js';
import { freeRule } from '../name-shown.js';

const route = useRoute();
const addr = computed(() => String(route.params.addr).toLowerCase());
const id = computed(() => String(route.params.id));
const it = ref(null);
const meta = ref(null);
const err = ref('');
const gone = ref(false); // no such NFT, as opposed to a server that did not answer
const buying = ref(null);
const step = ref('');
const msg = ref('');
const fail = ref('');
const tx = ref('');
const priceIn = ref('');
const days = ref(0);
const editing = ref(false);
const allPast = ref(false);

async function load() {
  try {
    it.value = await api(`/market/item/${addr.value}/${id.value}`);
    err.value = '';
  } catch (e) {
    gone.value = e.status === 404;
    err.value = gone.value ? e.message : e.message || 'Could not read this NFT.';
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
// an OysBio name (the official names collection of this network) is its token ID: shown before the metadata, and in short
// where the long number would be (the path above the title)
const nameText = computed(() => (isNamesContract(addr.value) ? nameOfToken(id.value) : ''));
const freeName = computed(() => !!nameText.value && !!meta.value && (meta.value.attributes || []).some((t) => t.type === 'Kind' && t.value === 'Free'));
const idLabel = computed(() => nameText.value || `#${idText(id.value)}`);
const title = computed(() => (meta.value && meta.value.name) || nameText.value || (it.value ? `${it.value.collection.name} #${idText(id.value)}` : `#${idText(id.value)}`));
const mine = computed(() => it.value && isMe(it.value.owner));
const L = computed(() => it.value && it.value.listing);
const forSale = computed(() => L.value && L.value.live);
const waiting = computed(() => L.value && !L.value.live && !L.value.approved);
const sym = computed(() => (it.value ? it.value.coin : 'OYS'));
const youGet = computed(() => {
  const v = Number(priceIn.value);
  if (!(v > 0) || !it.value) return '';
  const fee = (it.value.feeBps || 0) / 10000;
  const royBps = it.value.royaltyBps || 0;
  const roy = royBps / 10000;
  return `You receive about ${price(v * (1 - fee - roy))} ${sym.value} (${(it.value.feeBps || 0) / 100}% market fee${royBps ? `, ${royBps / 100}% creator royalty` : ''}). A later rise of either does not apply to this listing.`;
});
// a price under half of the floor or of the last sale is shown as a warning and needs a second press
const priceWarn = computed(() => {
  if (!it.value) return '';
  let wei;
  try { wei = parseNftPrice(priceIn.value); } catch { return ''; }
  return nftPriceWarning(wei, { floorWei: (collectionOf(addr.value) || {}).floorWei, lastSale: it.value.lastSale && it.value.lastSale.price });
});
const warnSeen = ref('');
// the metadata link only when it is https, with its host shown
const metaLink = computed(() => (meta.value && meta.value.metadataUrl ? httpsLink(meta.value.metadataUrl) : null));
// the display type of each trait comes from the metadata (the market's trait list carries none): a date trait such as
// the Expiry of a name shows as a day, not as seconds
const displayOf = computed(() => new Map(((meta.value && meta.value.attributes) || []).filter((a) => a.display).map((a) => [a.type, a.display])));
const traitsShown = computed(() => ((it.value && it.value.traits) || (meta.value ? meta.value.attributes.map((a) => ({ type: a.type, value: a.value, count: null, of: null })) : []))
  .map((t) => ({ ...t, display: t.display || displayOf.value.get(t.type) || null })));

const act = once(actNow);
async function actNow(fn, done) {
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
function doList() {
  if (priceWarn.value && warnSeen.value !== priceIn.value) { warnSeen.value = priceIn.value; return; }
  return listNow();
}
const listNow = () => act((s) => list(it.value.market, item(), priceIn.value, Number(days.value), s), `Listed for ${price(priceIn.value)} ${sym.value}.`);
const doCancel = () => act((s) => cancel(it.value.market, item(), s), 'No longer for sale.');
const doApprove = () => act((s) => approveOnly(it.value.market, item(), s), 'The listing is active.');
function openBuy() {
  buying.value = { collection: addr.value, tokenId: id.value, price: L.value.price, priceWei: L.value.priceWei, seller: L.value.seller, listingId: L.value.listingId, registration: L.value.registration, name: title.value };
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
  const w = 1100;
  const h = 120;
  const pts = vals.map((v, i) => [s.length === 1 ? w / 2 : (i / (s.length - 1)) * (w - 16) + 8, h - 10 - (v / hi) * (h - 24)]);
  return { moves: new Set(vals).size > 1, w, h, pts, line: pts.map((p) => p.join(',')).join(' '), hi };
});
let t;
onMounted(async () => {
  loadCollections().catch(() => {});
  await Promise.all([load(), loadMeta()]);
  t = everySeen(load, 30000);
});
onBeforeUnmount(() => clearSeen(t));
</script>

<template>
<div>
    <template v-if="err && !it && !gone">
      <PageHead :crumbs="[{ to: '/collections', label: 'Collections' }, { to: `/collection/${addr}`, label: short(addr, 6, 4) }]" title="This NFT" quiet="could not be read" />
      <div class="wrap desk pg-wrap"><section class="card pg-win"><NFault :message="err" @again="load" /></section></div>
    </template>
    <PageHead v-else-if="err && !it" title="This NFT is not here" quiet="on this network" :sub="err"><template #after><p class="head-actions"><RouterLink class="btn primary" :to="`/collection/${addr}`">Open the collection</RouterLink></p></template></PageHead>
    <template v-else-if="it">
      <div class="wrap page-head n-trail">
        <div class="crumbs"><RouterLink to="/collections">Collections</RouterLink><span aria-hidden="true">/</span><RouterLink :to="`/collection/${addr}`">{{ it.collection.name }}</RouterLink><span aria-hidden="true">/</span><span data-test="n-item-crumb">{{ idLabel }}</span></div>
      </div>
      <div class="wrap desk pg-wrap">
        <NPrior v-if="mine && it.earlier && it.earlier.length" :prices="it.earlier" :coin="sym" here @done="load" />
        <div class="n-piece" :class="{ plain: !traitsShown.length }">
          <figure class="card n-wall one"><NImg class="n-frame" :src="img(addr, id)" :label="idLabel" :seed="addr" :alt="title" eager /></figure>
          <article class="card iv pg-act n-label">
              <header class="n-label-h"><RouterLink :to="`/collection/${addr}`">{{ it.collection.name }}</RouterLink><NMark :c="it.collection" short /></header>
              <div class="n-label-t">
                <h1>{{ title }}</h1>
                <p>Owned by <RouterLink class="mono" :to="`/account/${it.owner}`">{{ short(it.owner, 6, 4) }}</RouterLink><b v-if="mine" class="n-you">(you)</b></p>
              </div>
              <p v-if="meta && meta.description" class="n-item-desc">{{ meta.description }}</p>

              <section class="n-buybox" data-test="n-buybox">
                <WalletNet class="n-net" />
                <template v-if="forSale">
                  <span class="n-state on">For sale<small>{{ expiresText(L.expires) }}</small></span>
                  <p class="n-bigprice"><b>{{ price(L.price) }}</b> {{ sym }}</p>
                  <button v-if="!mine" class="btn primary pg-cta" type="button" data-test="n-buynow" @click="openBuy">Buy now</button>
                  <div v-else class="n-pair">
                    <button class="btn" type="button" :disabled="!!step" :aria-expanded="editing" @click="editing = !editing">Change price</button>
                    <button class="btn" type="button" :disabled="!!step" data-test="n-cancel" @click="doCancel">{{ step && !editing ? step : 'Cancel listing' }}</button>
                  </div>
                </template>
                <template v-else-if="waiting && mine">
                  <span class="n-state">Price set, not active yet</span>
                  <p class="n-bigprice"><b>{{ price(L.price) }}</b> {{ sym }}</p>
                  <p class="pg-small">The market still needs your approval for this one NFT before anyone can buy it.</p>
                  <button class="btn primary pg-cta" type="button" :disabled="!!step" data-test="n-finish" @click="doApprove">{{ step || 'Finish listing' }}</button>
                  <button class="btn" type="button" :disabled="!!step" @click="doCancel">Remove the price</button>
                </template>
                <template v-else>
                  <span class="n-state">Not for sale</span>
                  <p v-if="it.lastSale" class="n-bigprice last"><small>Last sold for</small><b>{{ price(it.lastSale.price) }}</b> {{ sym }}</p>
                  <p v-if="!mine" class="pg-small">The holder has not set a price. Offers are not part of this market yet.</p>
                </template>

                <form v-if="mine && (!forSale || editing) && !(waiting && !editing)" class="n-listform" data-test="n-listform" @submit.prevent="doList">
                  <label class="n-price"><input v-model="priceIn" type="text" inputmode="decimal" placeholder="Your price" :aria-label="`Price in ${sym}`" data-test="n-price"><em>{{ sym }}</em></label>
                  <div class="n-ends" role="radiogroup" aria-label="Listing ends">
                    <span>Ends</span>
                    <label v-for="[d, l] in [[0, 'Never'], [1, '1 day'], [7, '7 days'], [30, '30 days']]" :key="d" :class="{ on: days === d }"><input v-model="days" type="radio" name="n-ends" :value="d">{{ l }}</label>
                  </div>
                  <p class="pg-small">{{ youGet || 'Your wallet asks twice: the price, then the approval of this one NFT. It stays in your wallet until it sells.' }}</p>
                  <p v-if="priceWarn" class="n-err" role="alert" data-test="n-price-warn">{{ priceWarn }}</p>
                  <button class="btn primary pg-cta" type="submit" :disabled="!!step" data-test="n-list">{{ step || (priceWarn && warnSeen === priceIn ? 'List at this price anyway' : forSale ? 'Set the new price' : 'List for sale') }}</button>
                </form>
                <p v-if="freeName" class="pg-small" data-test="n-name-rule">{{ freeRule(`1,000 ${sym}`) }}</p>
                <p v-if="msg" class="n-ok-msg" data-test="n-msg">{{ msg }} <a v-if="tx" :href="explorerHref(`/tx/${tx}`)" target="_blank" rel="noopener">View the transaction ↗</a></p>
                <p v-if="fail" class="n-err" role="alert">{{ fail }}</p>
                <p v-if="!wallet.account" class="pg-small">Is this NFT yours?<button class="pg-link" type="button" @click="connect().catch(() => {})">Connect your wallet</button> to list it.</p>
              </section>
          </article>
        <section class="card pg-win n-det" aria-labelledby="n-det-h">
          <header class="card-h"><h2 id="n-det-h">Details</h2></header>
          <dl class="pg-rows n-in">
            <div v-if="it.rank"><dt>Rarity</dt><dd title="From how rare its traits are in this collection">Rank {{ it.rank }} of {{ it.collection.items }}</dd></div>
            <div><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${addr}`)">{{ short(addr, 8, 6) }}</a> <button class="copy" type="button" aria-label="Copy the contract address" @click="copy(addr)"><Icon name="copy" /></button></dd></div>
            <div><dt>Token ID</dt><dd class="mono">{{ id }}</dd></div>
            <div><dt>Standard</dt><dd>ERC-721 on {{ sym === 'tOYS' ? 'OysBio Chain Testnet' : 'OysBio Chain' }}</dd></div>
            <div v-if="meta && meta.metadataUrl"><dt>Metadata</dt><dd><a v-if="metaLink" :href="metaLink.href" target="_blank" rel="noopener nofollow noreferrer">Stored off the chain at {{ metaLink.host }} ↗</a><span v-else>Stored off the chain (not an https link, so not linked)</span></dd></div>
            <div v-else-if="meta && !meta.error"><dt>Metadata</dt><dd>Stored on the chain</dd></div>
            <div><dt>Creator royalty</dt><dd>{{ it.royaltyBps ? `${it.royaltyBps / 100}%` : 'None' }}</dd></div>
          </dl>
        </section>
        <section class="card pg-win n-past" aria-labelledby="n-pv-h">
          <header class="card-h"><h2 id="n-pv-h">History</h2><span v-if="it.sales.length" class="tag-r">{{ it.sales.length }} {{ it.sales.length === 1 ? 'sale' : 'sales' }}</span></header>
          <svg v-if="chart && chart.moves" class="n-chart" :viewBox="`0 0 ${chart.w} ${chart.h}`" role="img" :aria-label="`${it.sales.length} sales, highest ${price(chart.hi)} ${sym}`">
            <polyline :points="chart.line" fill="none" stroke="currentColor" stroke-width="1.6" />
            <circle v-for="(p, i) in chart.pts" :key="i" :cx="p[0]" :cy="p[1]" r="3" />
          </svg>
          <ol class="n-prov" data-test="n-prov">
            <li v-for="h in allPast ? it.history : it.history.slice(0, 6)" :key="h.tx + h.kind + h.block">
              <span class="n-ev" :class="h.kind">{{ LABEL[h.kind] }}</span>
              <span class="n-prov-main">
                <template v-if="h.kind === 'sale'"><RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink> to <RouterLink class="mono" :to="`/account/${h.to}`">{{ short(h.to, 6, 4) }}</RouterLink></template>
                <template v-else-if="h.kind === 'mint'">to <RouterLink class="mono" :to="`/account/${h.to}`">{{ short(h.to, 6, 4) }}</RouterLink></template>
                <template v-else-if="h.kind === 'transfer' || h.kind === 'burn'"><RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink> to <span class="mono">{{ short(h.to, 6, 4) }}</span></template>
                <template v-else>by <RouterLink class="mono" :to="`/account/${h.from}`">{{ short(h.from, 6, 4) }}</RouterLink></template>
              </span>
              <span class="n-prov-price"><template v-if="h.price"><b>{{ price(h.price) }}</b> {{ sym }}</template></span>
              <a class="n-when" :href="explorerHref(`/tx/${h.tx}`)" :title="`Block ${h.block}`">{{ h.ts ? ago(h.ts) : `block ${h.block}` }} ↗</a>
            </li>
          </ol>
          <footer v-if="it.history.length > 6" class="card-f"><button type="button" class="n-all" @click="allPast = !allPast">{{ allPast ? 'Show the newest 6' : `Show all ${it.history.length}` }}</button></footer>
        </section>

        <section v-if="traitsShown.length" class="card pg-win n-tr" aria-labelledby="n-tr-h">
          <header class="card-h"><h2 id="n-tr-h">Traits</h2><span v-if="traitsShown.some((t) => t.count)" class="tag-r">Share of the collection</span></header>
          <ul class="n-traitgrid">
            <li v-for="t in traitsShown" :key="t.type + t.value">
              <RouterLink :to="{ path: `/collection/${addr}`, query: { t: `${t.type}:${t.value}` } }">
                <small>{{ t.type }}</small><b data-test="n-trait-value">{{ traitShown(addr, t) }}</b><em v-if="t.count">{{ Math.round((t.count / t.of) * 1000) / 10 }}% <i>{{ t.count }} of {{ t.of }}</i></em>
              </RouterLink>
            </li>
          </ul>
        </section>
        </div>

        <section v-if="it.more.length" class="card pg-win" aria-labelledby="n-more-h">
          <header class="card-h"><h2 id="n-more-h">More from this collection</h2><RouterLink class="n-go" :to="`/collection/${addr}`">View collection</RouterLink></header>
          <div class="n-grid six n-pad" :class="{ two: it.more.length < 3 }">
            <NCard v-for="m in it.more.slice(0, 6)" :key="m" :item="{ tokenId: m }" :collection="addr" :col-name="it.collection.name" :coin="sym" />
          </div>
        </section>
      </div>
      <NBuy v-if="buying" :item="buying" :market="it.market" :coin="sym" :fee-bps="it.feeBps" :col-name="it.collection.name" @close="buying = null" @done="bought" />
    </template>
    <Loading v-else />
  </div>
</template>
