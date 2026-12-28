<script setup>
// An account: the NFTs it holds, what it has for sale, the collections it made and its market activity. Without an
// address in the link it is the connected wallet's own page.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import NCard from '../components/NCard.vue';
import NBuy from '../components/NBuy.vue';
import NCol from '../components/NCol.vue';
import NEvents from '../components/NEvents.vue';
import NPrior from '../components/NPrior.vue';
import NFault from '../components/NFault.vue';
import { PageHead } from '../../components/Ui.js';
import Icon from '../../components/Icon.vue';
import { api } from '../../lib/api.js';
import { explorerHref, appHref } from '../../lib/net.js';
import { wallet, connect, walletError } from '../../lib/wallet.js';
import { gateReady } from '../../lib/appgate.js';
import { copy, toast } from '../../lib/store.js';
import { short, avatarStyle } from '../../lib/format.js';
import { price, withdraw, marketError, loadCollections } from '../lib.js';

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
  const of = who.value;
  try {
    const d = await api(`/market/account/${of}`);
    if (who.value === of) data.value = d; // not a late answer for the account before
  } catch (e) {
    if (who.value === of) err.value = e.message;
  }
}
watch(who, load);
onMounted(async () => {
  await gateReady();
  ready.value = true;
  load();
});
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
const earlier = computed(() => (own.value && data.value && data.value.earlier) || { prices: [], credits: [] });
const bought = async () => { await load(); loadCollections(true); };
</script>

<template>
<div>
    <template v-if="!who">
      <PageHead art="wallet" :crumbs="['Your NFTs']" title="Your NFTs," quiet="read from your wallet’s address" />
      <div class="wrap desk pg-wrap n-door">
        <section class="card iv pg-act">
          <h2>Connect a wallet to see what it holds</h2>
          <p>Connecting shares your address with this page. It does not sign anything or cost a fee.</p>
          <button class="btn primary pg-cta" type="button" :disabled="!ready" @click="connect().catch((e) => toast(walletError(e)))">Connect wallet</button>
        </section>
      </div>
    </template>
    <template v-else>
      <PageHead :crumbs="[own ? 'Your NFTs' : 'Account']">
        <div class="id-head"><span class="n-acct-av" :style="avatarStyle(who)" aria-hidden="true" /><div><h1>{{ short(who, 6, 4) }}</h1></div></div>
        <template #after><div class="n-chips">
          <button type="button" :title="`Copy ${who}`" @click="copy(who)">Copy address <Icon name="copy" /></button>
          <a :href="explorerHref(`/address/${who}`)">On the explorer ↗</a>
        </div></template>
      </PageHead>
      <div class="wrap desk pg-wrap">
        <section v-if="data && Number(data.credit) > 0" class="card iv n-credit">
          <p><b>{{ price(data.credit) }} {{ data.coin }}</b> from sales could not be paid out automatically and is waiting{{ own ? ' for you' : '' }}.</p>
          <button v-if="own" class="btn primary" type="button" :disabled="!!step" @click="onWithdraw">{{ step || 'Withdraw' }}</button>
        </section>
        <NPrior v-if="earlier.prices.length || earlier.credits.length" :prices="earlier.prices" :credits="earlier.credits" :coin="data.coin" @done="load" />
        <section class="card pg-win n-book">
          <header class="card-h n-bar">
            <nav class="n-tabs" role="tablist" aria-label="Account">
              <button v-for="[k, l, n] in [['collected', 'Collected', data && data.collected.length], ['listed', 'For sale', data && data.listed.length], ['created', 'Created', data && data.created.length], ['activity', 'Activity', data && data.activity.length]]" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :data-test="`n-acct-${k}`" @click="tab = k">{{ l }}<span v-if="n != null">{{ n }}</span></button>
            </nav>
          </header>
          <NFault v-if="err && !data" :message="err" @again="load" />
          <div v-else-if="!data" class="n-wait" aria-busy="true"><span v-for="i in 4" :key="i" class="skeleton" /></div>
          <template v-else-if="tab === 'collected'">
            <p v-if="!collected.length" class="pg-empty"><Spot :k="own ? 'nft' : 'empty'" /><b>{{ own ? 'This wallet holds no NFTs on this network yet' : 'This account holds no NFTs on this network' }}</b><template v-if="own">Collect one from the market, or <a :href="appHref('/create')">make a collection in Studio</a>.</template></p>
            <div v-else class="n-grid n-pad" data-test="n-collected">
              <div v-for="n in collected" :key="n.collection + n.tokenId" class="n-cardwrap">
                <NCard :item="n" :collection="n.collection" :col-name="n.name" :coin="data.coin" show-collection @buy="buying = { ...$event }" />
                <RouterLink v-if="own && !n.listing" class="btn n-card-sell" :to="`/item/${n.collection}/${n.tokenId}`">{{ n.waiting ? 'Finish listing' : 'List for sale' }}</RouterLink>
              </div>
            </div>
          </template>
          <template v-else-if="tab === 'listed'">
            <p v-if="!data.listed.length" class="pg-empty"><Spot k="empty" /><b>Nothing for sale from this account</b></p>
            <div v-else class="n-grid n-pad">
              <NCard v-for="l in data.listed" :key="l.collection + l.tokenId" :item="l" :col-name="l.name" :coin="data.coin" show-collection @buy="buying = $event" />
            </div>
          </template>
          <template v-else-if="tab === 'created'">
            <p v-if="!data.created.length" class="pg-empty"><Spot k="empty" /><b>No collections made by this account</b><a v-if="own" :href="appHref('/create')">Open Studio ↗</a></p>
            <div v-else class="n-cols n-pad">
              <NCol v-for="c in data.created" :key="c.address" :c="c"><span>{{ c.studio ? 'Made with OysBio Studio' : c.verified ? 'Source verified' : 'Unverified contract' }}</span></NCol>
            </div>
          </template>
          <template v-else>
            <p v-if="!data.activity.length" class="pg-empty"><Spot k="empty" /><b>No market activity yet</b></p>
            <NEvents v-else :events="data.activity" :coin="data.coin" />
          </template>
        </section>
      </div>
      <NBuy v-if="buying && data" :item="buying" :market="data.market" :coin="data.coin" :fee-bps="data.feeBps" @close="buying = null" @done="bought" />
    </template>
  </div>
</template>
