<script setup>
// The shell of the NFT market site (nft.oys.bio): the floating bar with the market's pages, search and the wallet, and
// the footer. It wears the same classes as the app's and the DEX's shell (App.vue, styles/night.css), so the sites stay
// one family; the market's own pieces are in nft.css.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import BrandLogo from '../components/BrandLogo.vue';
import GhaiLink from '../components/GhaiLink.vue';
import SiteFooter from '../components/SiteFooter.vue';
import AppWallet from '../components/AppWallet.vue';
import WalletChooser from '../components/WalletChooser.vue';
import NSearch from './components/NSearch.vue';
import { focusBack, keepIn } from '../lib/keep-focus.js';
import { store, loadStats, retryStats, isTestnet } from '../lib/store.js';
import { net, explorerHref, appHref } from '../lib/net.js';
import { gateReady } from '../lib/appgate.js';
import { short } from '../lib/format.js';
import { market, loadCollections, loadNamesContract } from './lib.js';
import './nft.css';

const route = useRoute();
const menuOpen = ref(false);
const searchOpen = ref(false);

// networks: the mainnet here, the testnet under /testnet/
const nets = net.list;
const current = computed(() => nets.find((n) => n.key === net.key) || null);
const netOpen = ref(false);
const netEl = ref(null);
const netName = (n) => n.key.charAt(0).toUpperCase() + n.key.slice(1);

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const onDoc = (e) => {
  if (netOpen.value && netEl.value && !netEl.value.contains(e.target)) netOpen.value = false;
};
// Escape goes back to where the visitor was when the search opened
let searchFrom = null;
watch(searchOpen, (on) => { if (on) searchFrom = document.activeElement; }, { flush: 'sync' });
// opened from the keyboard (a click without a pointer has detail 0), the next Tab is in the menu, not on the page behind it
async function toggleMenu(e) {
  menuOpen.value = !menuOpen.value;
  if (!menuOpen.value || e.detail) return;
  await nextTick();
  focusBack('.menu.open a');
}
const onKey = (e) => {
  if (searchOpen.value) keepIn(e, document.querySelector('.skp'));
  if (e.key === 'Escape') {
    const back = searchOpen.value ? searchFrom : netOpen.value ? '.net-btn' : menuOpen.value ? '.menu-toggle' : null;
    if (back) focusBack(back);
    netOpen.value = menuOpen.value = searchOpen.value = false;
  }
  const k = (e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'k';
  if (k || (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName))) {
    e.preventDefault();
    searchOpen.value = k ? !searchOpen.value : true;
    netOpen.value = menuOpen.value = false;
  }
};
watch(() => route.fullPath, () => { menuOpen.value = netOpen.value = searchOpen.value = false; });

onMounted(async () => {
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);
  gateReady();
  loadCollections();
  // the official names collection of this network (its items show their name, its Expiry as a date, its own mark)
  loadNamesContract();
  try {
    await loadStats();
  } catch {
    retryStats();
  }
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDoc);
  document.removeEventListener('keydown', onKey);
});
const NAV = [['/', 'Discover', 'n-home'], ['/collections', 'Collections', 'n-collections'], ['/activity', 'Activity', 'n-activity']];
const active = (name) => (route.name === name && !(name === 'n-account' && route.params.addr)) || (name === 'n-collections' && ['n-collection', 'n-item'].includes(route.name));
const sym = () => (store.stats ? store.stats.network.symbol : isTestnet() ? 'tOYS' : 'OYS');
</script>

<template>
  <header class="nav with-search">
    <div class="wrap nav-row">
      <RouterLink class="brand" to="/" aria-label="OysBio NFT home">
        <BrandLogo class="bl-full" tone="auto" :height="20" />
        <BrandLogo class="bl-sym" variant="symbol" tone="auto" :height="24" />
        <span class="brand-label">NFT</span>
      </RouterLink>
      <GhaiLink />
      <div v-if="nets.length > 1 && current" ref="netEl" class="net-select" :class="{ open: netOpen, test: current.testnet }">
        <button class="net-btn" type="button" aria-haspopup="true" :aria-expanded="netOpen" :title="`${current.name}, chain ID ${current.chainId}. Choose a network`" @click="netOpen = !netOpen">
          <i class="net-dot" />{{ netName(current) }}
          <svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <div v-if="netOpen" class="net-menu">
          <span class="net-menu-h">Choose network</span>
          <a v-for="n in nets" :key="n.key" :href="(n.path || '') + '/'" :class="{ on: n.key === net.key, test: n.testnet }" :aria-current="n.key === net.key ? 'page' : undefined">
            <i class="net-dot" />
            <span class="net-txt"><b>{{ netName(n) }}</b><small>{{ n.name }} · Chain ID {{ n.chainId }}</small><small v-if="n.testnet">NFTs and test coins ({{ n.symbol }}) have no value</small></span>
            <Icon v-if="n.key === net.key" name="check" />
          </a>
        </div>
      </div>
      <span v-else-if="isTestnet()" class="net-pill" title="NFTs and test coins have no value">Testnet</span>
      <nav class="menu" :class="{ open: menuOpen }" aria-label="Main">
        <RouterLink v-for="[to, label, name] in NAV" :key="to" :to="to" :class="{ active: active(name) }">{{ label }}</RouterLink>
        <RouterLink to="/account" :class="{ active: active('n-account') }">Your NFTs</RouterLink>
        <a :href="appHref('/create')" title="Make a collection in OysBio Studio">Create <span aria-hidden="true">↗</span></a>
      </nav>
      <div class="nav-right">
        <button class="hsearch" type="button" :aria-label="`Search (${isMac ? 'Command' : 'Control'} K)`" data-test="nav-search" @click="searchOpen = true">
          <Icon name="search" /><kbd>{{ isMac ? '⌘' : 'Ctrl' }} K</kbd>
        </button>
        <AppWallet>
          <template #links><RouterLink role="menuitem" to="/account"><Icon name="layers" />Your NFTs</RouterLink></template>
        </AppWallet>
        <button class="btn icon-only menu-toggle" type="button" aria-label="Open menu" :aria-expanded="menuOpen" @click="toggleMenu"><Icon name="menu" /></button>
      </div>
    </div>
  </header>
  <div class="sky" aria-hidden="true"><div class="sky-dots" /></div>
  <NSearch v-if="searchOpen" @close="searchOpen = false" />

  <main>
    <RouterView v-slot="{ Component }">
      <component :is="Component" :key="route.path" />
    </RouterView>
  </main>

  <SiteFooter site="nft">
    <template #note>
      <p v-if="isTestnet()" class="of-note">This is the test network: NFTs and {{ sym() }} here have no value, and it may be reset.</p>
      <p class="of-note">Prices are in {{ sym() }}. Each sale pays the seller, the creator’s royalty and a {{ market.info ? market.info.feeBps / 100 : 2 }}% market fee in one transaction.<template v-if="market.info && market.info.market"> Market contract: <a :href="explorerHref(`/address/${market.info.market}`)">{{ short(market.info.market, 6, 4) }}</a></template></p>
    </template>
  </SiteFooter>
  <div class="toast" :class="{ show: !!store.toast }" role="status" aria-live="polite">{{ store.toast }}</div>
  <WalletChooser />
</template>
