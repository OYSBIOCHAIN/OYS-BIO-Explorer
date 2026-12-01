<script setup>
// The shell of the NFT market site (nft.oys.bio): header with search, the market's pages, the wallet; footer.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import BrandLogo from '../components/BrandLogo.vue';
import { CODE } from '../lib/code-links.js';
import { store, loadStats, toast, chainName, isTestnet } from '../lib/store.js';
import { net, explorerHref, appHref } from '../lib/net.js';
import { wallet, wallets, hasWallet, addOrSwitch, walletError } from '../lib/wallet.js';
import { gateReady, enter, leave } from '../lib/appgate.js';
import { avatarStyle, short } from '../lib/format.js';
import { market, loadCollections, avatar } from './lib.js';
import NImg from './components/NImg.vue';
import './nft.css';

const route = useRoute();
const router = useRouter();
const menuOpen = ref(false);

// theme, as on the other OysBio sites
const mq = window.matchMedia('(prefers-color-scheme: dark)');
const theme = ref(document.documentElement.getAttribute('data-theme') || (mq.matches ? 'dark' : 'light'));
function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme.value);
  try {
    localStorage.setItem('oys-theme', theme.value);
  } catch {
  }
}

// networks: the mainnet here, the testnet under /testnet/
const nets = net.list;
const current = computed(() => nets.find((n) => n.key === net.key) || null);
const netOpen = ref(false);
const netName = (n) => n.key.charAt(0).toUpperCase() + n.key.slice(1);

// search: a collection by name, an address (collection or account), "address #id" for one NFT
const q = ref('');
const qFocus = ref(false);
const RE = /^(0x[0-9a-fA-F]{40})(?:\s*[#/ ]\s*(\d{1,78}))?$/;
const hits = computed(() => {
  const s = q.value.trim().toLowerCase();
  if (!s || RE.test(q.value.trim())) return [];
  return (market.collections || []).filter((c) => c.name.toLowerCase().includes(s) || c.symbol.toLowerCase().includes(s) || c.address.startsWith(s)).slice(0, 6);
});
const onBlur = () => setTimeout(() => (qFocus.value = false), 150);
function onSearch() {
  const s = q.value.trim();
  if (!s) return;
  const m = s.match(RE);
  if (m) {
    const a = m[1].toLowerCase();
    if (m[2]) router.push(`/item/${a}/${m[2]}`);
    else if ((market.collections || []).some((c) => c.address === a)) router.push(`/collection/${a}`);
    else router.push(`/account/${a}`);
  } else if (hits.value.length === 1) router.push(`/collection/${hits.value[0].address}`);
  else router.push({ path: '/collections', query: { q: s } });
  q.value = '';
  qFocus.value = false;
  document.activeElement && document.activeElement.blur();
}

// wallet: connect (choose when there are several), the account menu, disconnect
const pick = ref(false);
const acctOpen = ref(false);
const busy = ref(false);
async function onConnect(uuid) {
  if (!uuid && wallets.length > 1) {
    pick.value = !pick.value;
    return;
  }
  if (!hasWallet()) {
    toast('No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload.');
    return;
  }
  pick.value = false;
  busy.value = true;
  try {
    await enter(uuid || (wallets[0] && wallets[0].uuid));
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = false;
  }
}
async function onLeave() {
  acctOpen.value = false;
  await leave();
  toast('Disconnected');
}
async function onAddNetwork() {
  acctOpen.value = false;
  try {
    const r = await addOrSwitch();
    toast(r === 'added' ? `${chainName()} added to your wallet` : `Your wallet is now on ${chainName()}`);
  } catch (e) {
    toast(walletError(e));
  }
}

const root = ref(null);
const onDoc = (e) => {
  if (!root.value) return;
  for (const [el, open] of [['.n-net', netOpen], ['.n-wallet', acctOpen], ['.n-wallet', pick]]) {
    const node = root.value.querySelector(el);
    if (open.value && node && !node.contains(e.target)) open.value = false;
  }
};
const onKey = (e) => {
  if (e.key === 'Escape') netOpen.value = acctOpen.value = pick.value = menuOpen.value = false;
  if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) {
    const i = root.value && root.value.querySelector('.n-search input');
    if (i) {
      e.preventDefault();
      i.focus();
    }
  }
};
watch(() => route.fullPath, () => { menuOpen.value = netOpen.value = acctOpen.value = pick.value = false; });

onMounted(async () => {
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);
  gateReady();
  loadCollections();
  try {
    await loadStats();
  } catch {
  }
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDoc);
  document.removeEventListener('keydown', onKey);
});
const NAV = [['/', 'Discover', 'n-home'], ['/collections', 'Collections', 'n-collections'], ['/activity', 'Activity', 'n-activity']];
const active = (name) => route.name === name || (name === 'n-collections' && ['n-collection', 'n-item'].includes(route.name));
</script>

<template>
  <div ref="root" class="n-root">
    <header class="n-head">
      <div class="n-wrap n-head-row">
        <RouterLink class="n-brand" to="/" aria-label="OysBio NFT home">
          <BrandLogo class="n-bl-full" tone="auto" :height="20" />
          <BrandLogo class="n-bl-sym" variant="symbol" tone="auto" :height="24" />
          <span class="n-brand-label">NFT</span>
        </RouterLink>

        <form class="n-search" data-search role="search" @submit.prevent="onSearch">
          <Icon name="search" />
          <input v-model="q" type="search" placeholder="Search collections, items or addresses" title="A name, a collection or wallet address, or an NFT as “address #id”" aria-label="Search the NFT market" autocomplete="off" spellcheck="false" @focus="qFocus = true" @blur="onBlur">
          <kbd aria-hidden="true">/</kbd>
          <div v-if="qFocus && hits.length" class="n-sugg" role="listbox">
            <RouterLink v-for="c in hits" :key="c.address" :to="`/collection/${c.address}`" role="option" @mousedown.prevent @click="q = ''; qFocus = false">
              <NImg class="n-av sm" :src="avatar(c)" :seed="c.address" />
              <b>{{ c.name }}</b><small>{{ c.items }} items</small>
            </RouterLink>
          </div>
        </form>

        <nav class="n-nav" :class="{ open: menuOpen }" aria-label="Main">
          <RouterLink v-for="[to, label, name] in NAV" :key="to" :to="to" :class="{ active: active(name) }">{{ label }}</RouterLink>
          <a :href="appHref('/create')" title="Make a collection in OysBio Studio">Create <span aria-hidden="true">↗</span></a>
          <button class="n-nav-theme" type="button" @click="toggleTheme">{{ theme === 'dark' ? 'Light mode' : 'Dark mode' }}</button>
        </nav>

        <div class="n-right">
          <div v-if="nets.length > 1 && current" class="n-net" :class="{ test: current.testnet }">
            <button type="button" class="n-chip" :aria-expanded="netOpen" aria-haspopup="true" :title="`${current.name}, chain ID ${current.chainId}`" @click="netOpen = !netOpen"><i class="n-dot" />{{ netName(current) }}<Icon name="chevD" /></button>
            <div v-if="netOpen" class="n-pop n-net-pop">
              <a v-for="n in nets" :key="n.key" :href="(n.path || '') + '/'" :class="{ on: n.key === net.key }">
                <i class="n-dot" :class="{ test: n.testnet }" /><span><b>{{ netName(n) }}</b><small>{{ n.name }} · Chain ID {{ n.chainId }}{{ n.testnet ? ' · test coins, no value' : '' }}</small></span>
                <Icon v-if="n.key === net.key" name="check" />
              </a>
            </div>
          </div>
          <button class="n-icon" type="button" aria-label="Switch light or dark theme" @click="toggleTheme"><Icon :name="theme === 'dark' ? 'sun' : 'moon'" /></button>
          <div class="n-wallet">
            <button v-if="!wallet.account" class="n-btn ink" type="button" :disabled="busy" data-test="n-connect" @click="onConnect()">
              <Icon name="wallet" /><span>{{ busy ? 'Check your wallet…' : 'Connect wallet' }}</span>
            </button>
            <button v-else class="n-acct" type="button" :aria-expanded="acctOpen" aria-haspopup="menu" data-test="n-account" @click="acctOpen = !acctOpen">
              <span class="av" :style="avatarStyle(wallet.account)" /><b class="mono">{{ short(wallet.account, 6, 4) }}</b><Icon name="chevD" />
            </button>
            <div v-if="pick" class="n-pop n-pick" role="menu">
              <span class="n-pop-h">Choose a wallet</span>
              <button v-for="w in wallets" :key="w.uuid" type="button" role="menuitem" @click="onConnect(w.uuid)"><img v-if="w.icon" :src="w.icon" alt="" width="22" height="22"><b>{{ w.name }}</b></button>
              <small>Connecting shares your address with this page. It does not sign anything or cost a fee.</small>
            </div>
            <div v-if="acctOpen" class="n-pop n-acct-pop" role="menu">
              <div class="n-acct-id"><span class="av lg" :style="avatarStyle(wallet.account)" /><span><small>Connected · {{ isTestnet() ? 'Testnet' : 'Mainnet' }}</small><b class="mono">{{ short(wallet.account, 8, 6) }}</b></span></div>
              <RouterLink to="/account" role="menuitem">Your NFTs</RouterLink>
              <a :href="explorerHref(`/address/${wallet.account}`)" role="menuitem">This address on the explorer ↗</a>
              <button type="button" role="menuitem" @click="onAddNetwork">Add {{ chainName() }} to your wallet</button>
              <button type="button" role="menuitem" @click="onLeave">Disconnect</button>
            </div>
          </div>
          <button class="n-icon n-menu" type="button" aria-label="Open menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen"><Icon name="menu" /></button>
        </div>
      </div>
      <p v-if="isTestnet()" class="n-testband"><span class="n-wrap"><b>Testnet.</b> NFTs and {{ store.stats ? store.stats.network.symbol : 'tOYS' }} here have no value. Make a test collection in <a :href="appHref('/create')">Studio</a> to try selling.</span></p>
    </header>

    <main class="n-main">
      <RouterView v-slot="{ Component }">
        <component :is="Component" :key="route.path" />
      </RouterView>
    </main>

    <footer class="n-foot">
      <div class="n-wrap n-foot-row">
        <div class="n-foot-tag">
          <p>The NFT market of OysBio Chain. Prices are in {{ store.stats ? store.stats.network.symbol : 'OYS' }}; each sale pays the seller, the creator's royalty and a {{ market.info ? market.info.feeBps / 100 : 2 }}% market fee in one transaction.</p>
          <p v-if="market.info && market.info.market">Market contract <a class="mono" :href="explorerHref(`/address/${market.info.market}`)">{{ short(market.info.market, 8, 6) }}</a>, source verified on the explorer.</p>
        </div>
        <div class="n-foot-cols">
          <div><h4>Market</h4><RouterLink to="/">Discover</RouterLink><RouterLink to="/collections">Collections</RouterLink><RouterLink to="/activity">Activity</RouterLink><RouterLink to="/account">Your NFTs</RouterLink></div>
          <div><h4>OysBio</h4><a :href="appHref('/create')">Studio: make a collection</a><a :href="appHref('/')">OysBio App</a><a :href="explorerHref('/')">Explorer</a><a :href="appHref('/docs')">Docs</a><a :href="CODE.github">GitHub</a><a :href="CODE.npm">SDK on npm</a></div>
          <div><h4>Network</h4><span>{{ chainName() }}</span><span>Chain ID {{ store.stats ? store.stats.network.chainId : '…' }}</span><a v-for="n in nets.filter((x) => x.key !== net.key)" :key="n.key" :href="(n.path || '') + '/'">{{ netName(n) }} market</a></div>
        </div>
      </div>
      <div class="n-wrap n-foot-mark"><RouterLink to="/" aria-label="OysBio NFT home"><BrandLogo :height="56" /></RouterLink><span>NFT</span></div>
      <div class="n-wrap n-foot-base"><span>© {{ new Date().getFullYear() }} OysBio Chain</span><span>{{ isTestnet() ? 'Test network, coins have no value' : 'Mainnet' }}</span></div>
    </footer>
    <div class="toast" :class="{ show: !!store.toast }" role="status" aria-live="polite">{{ store.toast }}</div>
  </div>
</template>
