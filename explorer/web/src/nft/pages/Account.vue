<script setup>
// An account: the NFTs it holds, what it has for sale, the collections it made and its market activity. Without an
// address in the link it is the connected wallet's own page.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import NImg from '../components/NImg.vue';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { explorerHref, appHref } from '../../lib/net.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { gateReady } from '../../lib/appgate.js';
import { copy, toast } from '../../lib/store.js';
import { ago, short, avatarStyle } from '../../lib/format.js';
import { img, colImg, price, withdraw, marketError, loadCollections } from '../lib.js';

const route = useRoute();
const who = computed(() => String(route.params.addr || wallet.account || '').toLowerCase());
const own = computed(() => !!wallet.account && who.value === wallet.account);
const data = ref(null);
const err = ref('');
const tab = ref('collected');
const buying = ref(null);
const step = ref('');
const ready = ref(false);

async function load() {
  data.value = null;
  err.value = '';
  if (!who.value) return;
  try {
    data.value = await api(`/market/account/${who.value}`);
  } catch (e) {
    err.value = e.message;
  }
}
watch(who, load);
onMounted(async () => {
  await gateReady();
  ready.value = true;
  load();
});
const LABEL = { sale: 'Sale', list: 'Listing', cancel: 'Cancelled' };
const collected = computed(() => (data.value ? data.value.collected.map((n) => ({ ...n, listing: n.listed ? { ...n.listed, seller: who.value } : null, owner: who.value })) : []));
async function onWithdraw() {
  try {
    step.value = 'Confirm in your wallet…';
    await withdraw(data.value.market, (s) => (step.value = s));
    toast('Your waiting payments were sent to your wallet.');
    await load();
  } catch (e) {
    toast(e && e.code === 4001 ? walletError(e) : marketError(e));
  } finally {
    step.value = '';
  }
}
const bought = async () => { await load(); loadCollections(true); };
</script>

<template>
  <div class="n-page n-wrap">
    <template v-if="!who">
      <section class="n-gate">
        <span class="n-kicker"><i />Your NFTs</span>
        <h1>Connect a wallet to see <span class="n-quiet">what it holds.</span></h1>
        <p class="n-muted">Connecting shares your address with this page. It does not sign anything or cost a fee.</p>
        <button v-if="ready" class="n-btn ink" type="button" @click="connect().catch((e) => toast(walletError(e)))">Connect wallet</button>
      </section>
    </template>
    <template v-else>
      <header class="n-acct-head">
        <span class="n-acct-av" :style="avatarStyle(who)" aria-hidden="true" />
        <div>
          <span class="n-kicker"><i />{{ own ? 'Your account' : 'Account' }}</span>
          <h1 class="mono">{{ short(who, 8, 6) }}</h1>
          <p class="n-chips">
            <button class="n-chip-plain mono" type="button" @click="copy(who)">Copy address <Icon name="copy" /></button>
            <a class="n-chip-plain" :href="explorerHref(`/address/${who}`)">On the explorer ↗</a>
          </p>
        </div>
      </header>
      <p v-if="err" class="n-err" role="alert">{{ err }}</p>
      <div v-if="data && Number(data.credit) > 0" class="n-credit">
        <span><b class="mono">{{ price(data.credit) }}</b> {{ data.coin }} from sales could not be paid out automatically and is waiting{{ own ? ' for you' : '' }}.</span>
        <button v-if="own" class="n-btn ink sm" type="button" :disabled="!!step" @click="onWithdraw">{{ step || 'Withdraw' }}</button>
      </div>

      <nav class="n-tabs flush" role="tablist" aria-label="Account">
        <button v-for="[k, l, n] in [['collected', 'Collected', data && data.collected.length], ['listed', 'For sale', data && data.listed.length], ['created', 'Created', data && data.created.length], ['activity', 'Activity', data && data.activity.length]]" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :data-test="`n-acct-${k}`" @click="tab = k">{{ l }}<span v-if="n != null" class="mono">{{ n }}</span></button>
      </nav>

      <p v-if="!data" class="n-empty">Reading…</p>
      <template v-else-if="tab === 'collected'">
        <p v-if="!collected.length" class="n-empty">{{ own ? 'This wallet holds no NFTs on this network yet.' : 'This account holds no NFTs on this network.' }} <a v-if="own" :href="appHref('/create')">Make a collection in Studio</a></p>
        <div v-else class="n-grid" data-test="n-collected">
          <div v-for="n in collected" :key="n.collection + n.tokenId" class="n-cardwrap">
            <NCard :item="n" :collection="n.collection" :col-name="n.name" :coin="data.coin" show-collection @buy="buying = { ...$event }" />
            <RouterLink v-if="own && !n.listing" class="n-card-sell" :to="`/item/${n.collection}/${n.tokenId}`">{{ n.waiting ? 'Finish listing' : 'List for sale' }}</RouterLink>
          </div>
        </div>
      </template>
      <template v-else-if="tab === 'listed'">
        <p v-if="!data.listed.length" class="n-empty">Nothing for sale from this account.</p>
        <div v-else class="n-grid">
          <NCard v-for="l in data.listed" :key="l.collection + l.tokenId" :item="l" :col-name="l.name" :coin="data.coin" show-collection @buy="buying = $event" />
        </div>
      </template>
      <template v-else-if="tab === 'created'">
        <p v-if="!data.created.length" class="n-empty">No collections made by this account. <a v-if="own" :href="appHref('/create')">Open Studio</a></p>
        <div v-else class="n-colgrid">
          <RouterLink v-for="c in data.created" :key="c.address" class="n-colcard" :to="`/collection/${c.address}`">
            <NImg class="n-colcard-img" :src="c.cover != null ? img(c.address, c.cover) : c.logo ? colImg(c.address) : ''" :label="c.symbol" :seed="c.address" />
            <span class="n-colcard-cap"><b>{{ c.name }}</b><span class="n-colcard-facts"><span>{{ c.studio ? 'Made with OysBio Studio' : c.verified ? 'Source verified' : 'Unverified contract' }}</span></span></span>
          </RouterLink>
        </div>
      </template>
      <template v-else>
        <p v-if="!data.activity.length" class="n-empty">No market activity yet.</p>
        <div v-else class="n-tablewrap">
          <table class="n-table">
            <thead><tr><th>Event</th><th>Item</th><th class="r">Price</th><th class="hide-s">From</th><th class="hide-s">To</th><th class="r">When</th></tr></thead>
            <tbody>
              <tr v-for="e in data.activity" :key="e.tx + e.tokenId + e.kind">
                <td><span class="n-ev" :class="e.kind">{{ LABEL[e.kind] }}</span></td>
                <td><RouterLink class="n-c-name" :to="`/item/${e.collection}/${e.tokenId}`"><NImg class="n-thumb sm" :src="img(e.collection, e.tokenId)" :seed="e.collection" /><span><b>{{ e.name }} #{{ e.tokenId }}</b></span></RouterLink></td>
                <td class="r"><span v-if="e.price" class="mono">{{ price(e.price) }}</span><span v-else class="n-muted">—</span></td>
                <td class="hide-s"><RouterLink class="mono" :to="`/account/${e.from}`">{{ short(e.from, 6, 4) }}</RouterLink></td>
                <td class="hide-s"><RouterLink v-if="e.to" class="mono" :to="`/account/${e.to}`">{{ short(e.to, 6, 4) }}</RouterLink><span v-else class="n-muted">—</span></td>
                <td class="r"><a :href="explorerHref(`/tx/${e.tx}`)">{{ e.ts ? ago(e.ts) : `block ${e.block}` }} ↗</a></td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <NBuy v-if="buying && data" :item="buying" :market="data.market" :coin="data.coin" :fee-bps="data.feeBps" @close="buying = null" @done="bought" />
    </template>
  </div>
</template>
