<script setup>
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from './components/Icon.vue';
import BrandLogo from './components/BrandLogo.vue';
import { CODE } from './lib/code-links.js';
import SearchBox from './components/SearchBox.vue';
import WalletButton from './components/WalletButton.vue';
import AppWallet from './components/AppWallet.vue';
import WalletChooser from './components/WalletChooser.vue';
import SignIn from './components/SignIn.vue';
import GuidedTour from './components/GuidedTour.vue';
import { TOURS, DOC_FOR, startTour } from './lib/tour.js';
import { store, loadStats, connectLive, toast, chainName, isTestnet } from './lib/store.js';
import { net, apiBase, onAppHost, onDexHost, DEX_PAGES, needsWallet, explorerHref, nftHref, dexHref, appHref as appLink } from './lib/net.js';
import { wallet, refreshSession, addOrSwitch, walletError } from './lib/wallet.js';
import { gateReady } from './lib/appgate.js';
import { v2, offeredV2, leavingV2, askV2 } from './lib/private-v2.js';
import { group } from './lib/format.js';

const route = useRoute();
const router = useRouter();
const menuOpen = ref(false);
const scrolled = ref(false);
// On the app host (app.oys.bio) the header shows the apps and a link back to the explorer. The DEX host (dex.oys.bio)
// is the same shell with the exchange only: Trade, Swap, Bridge and Liquidity, open before a wallet is connected.
const dex = onDexHost();
const app = onAppHost() || dex;
// The night look of oys.bio/buy (13 December 2026, styles/night.css): set on <html> before the first paint by
// /night-4.js, on every site. It is one dark look, so the theme switch is not shown there.
const night = document.documentElement.classList.contains('night');
if (app) document.documentElement.classList.add('apphost');
if (dex) document.documentElement.classList.add('dexhost');
// The app host's home page draws its own sheets; every other page sits on one.
const plainMain = computed(() => isHome.value || (app && route.name === 'home'));
// The apps need a connected wallet: when it goes away (locked, switched off, disconnected), back to the door.
// Also on arrival: a disconnect while a page was still loading must not leave the visitor inside.
watch([() => wallet.account, () => route.name], ([a, name]) => {
  if (app && !dex && !a && needsWallet(name)) router.replace({ name: 'home', query: { next: route.fullPath } });
});
// on the app host and the explorer, the exchange is a link to the DEX host when there is one
const toDex = (name) => !dex && !!net.dexUrl && DEX_PAGES.has(name);
const isHome = computed(() => route.name === 'home' && !app);
const over = computed(() => isHome.value && !scrolled.value && !menuOpen.value);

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
mq.addEventListener('change', (e) => {
  if (!document.documentElement.getAttribute('data-theme')) theme.value = e.matches ? 'dark' : 'light';
});

const onScroll = () => (scrolled.value = window.scrollY >= 40);
// Search from anywhere (2 December 2026): Ctrl K or Cmd K opens the search panel of the header; / goes to a search box
// on the page when there is one, else opens the panel too.
const searchOpen = ref(false);
const searchBox = ref(null);
async function openSearch() {
  searchOpen.value = true;
  openDd.value = null;
  toolsOpen.value = false;
  await nextTick();
  if (searchBox.value) searchBox.value.focus();
}
const onKey = (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'k') {
    e.preventDefault();
    if (searchOpen.value) searchOpen.value = false;
    else openSearch();
    return;
  }
  if (e.key !== '/' || /input|textarea|select/i.test(document.activeElement.tagName)) return;
  e.preventDefault();
  const input = [...document.querySelectorAll('main [data-search] input')].find((i) => i.offsetParent !== null);
  if (input) input.focus();
  else openSearch();
};
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
watch(() => route.fullPath, () => {
  menuOpen.value = false;
  netOpen.value = false;
  toolsOpen.value = false;
  openDd.value = null;
  searchOpen.value = false;
});

const netOpen = ref(false);
const netEl = ref(null);
const nets = net.list;
const netName = (n) => n.key.charAt(0).toUpperCase() + n.key.slice(1);
const current = computed(() => nets.find((n) => n.key === net.key) || null);
const KEEP = new Set(['trade', 'swap', 'bridge', 'market', 'liquidity', 'create', 'blocks', 'txs', 'pending', 'tokens', 'accounts', 'validators', 'contracts', 'verify', 'address', 'multisend', 'multisig', 'faucet', 'privacy', 'private', 'shielded', 'private-pool', 'mining', 'staking', 'earn', 'developers', 'status', 'governance', 'portfolio', 'revoke', 'stats', 'chat', 'names']);
const switchHref = (n) => n.path + (KEEP.has(route.name) ? route.fullPath : '/');
const onDocClick = (e) => {
  if (netOpen.value && netEl.value && !netEl.value.contains(e.target)) netOpen.value = false;
  if (toolsOpen.value && toolsEl.value && !toolsEl.value.contains(e.target)) toolsOpen.value = false;
  if (openDd.value && !e.target.closest('.dd')) openDd.value = null;
};
const onEsc = (e) => {
  if (e.key === 'Escape') {
    netOpen.value = toolsOpen.value = searchOpen.value = false;
    openDd.value = null;
  }
};

async function onAddNetwork() {
  try {
    const r = await addOrSwitch();
    toast(r === 'added' ? `${chainName()} added to your wallet` : `Your wallet is now on ${chainName()}`);
  } catch (e) {
    toast(walletError(e));
  }
}

onMounted(async () => {
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onEsc);
  connectLive();
  if (app) gateReady();
  else refreshSession();
  try {
    await loadStats();
  } catch {
  }
  if (app || tools.value.some(([to]) => to === '/private')) askV2(); // the menu leads to version 2 of private transactions once it is open
});
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onEsc);
});

const appMenu = [
  ['/trade', 'Trade', 'trade'],
  ['/swap', 'Swap', 'swap'],
  ['/bridge', 'Bridge', 'bridge'],
  ['/market', 'Market', 'market'],
  ['/liquidity', 'Liquidity', 'liquidity'],
];
const menu = app ? appMenu : [
  ['/blocks', 'Blocks', 'blocks'],
  ['/txs', 'Transactions', 'txs'],
  ['/tokens', 'Tokens', 'tokens'],
  ['/contracts', 'Contracts', 'contracts'],
  ['/accounts', 'Accounts', 'accounts'],
  ['/stats', 'Stats', 'stats'],
];
// The tools live on the app host (app.oys.bio); the explorer keeps verify, network status and governance
// and links to the app for the rest.
const appTools = computed(() => [
  ...(app ? [
    ['/chat', 'Chat', 'chat', 'Public or private messages, kept on the chain'],
    ['/pay', 'Payments', 'pay', 'Ask for an amount with a link or a QR code'],
    ['/names', 'Wallet names', 'names', 'A free name for your wallet, easy to remember'],
    ['/portfolio', 'Portfolio', 'portfolio', 'Your assets on every chain, in your currency'],
    ['/revoke', 'Token approvals', 'revoke', 'See and revoke what contracts may spend'],
    ['/create', 'Create', 'create', 'Tokens, meme coins and NFT collections'],
    ['/earn', 'Stake & earn', 'earn', isTestnet() ? 'Stake test OYS: target 5% flexible up to 12% locked, from the reward pool, not guaranteed' : 'Stake OYS: target 7% a year from the reward pool, not guaranteed'],
    ['/mining', 'Mining', 'mining', 'Earn coins with your device'],
    ['/staking', 'Validator staking', 'staking', 'Bond OYS, run a validator, earn'],
    ['/multisig', 'Multisig', 'multisig', 'Wallets that need several approvals'],
    ['/multisend', 'Multi-Send', 'multisend', 'Send to many addresses at once'],
  ] : []),
  ['/supply', 'Supply & unlocks', 'supply', 'Where the supply is, when it unlocks'],
  ...(isTestnet() ? [['/faucet', 'Testnet faucet', 'faucet', 'Free test coins'], v2.open ? ['/shielded', 'Private transfers', 'shielded', 'Paid with a proof made on your device'] : ['/private', 'Send privately', 'private', 'Without a transaction, without a gas fee'], ['/private/pool', 'Private swap and bridge', 'swap', 'From a balance in the privacy pool'], ['/privacy', 'Privacy pool', 'privacy', 'Deposits in detail, reports for an auditor']] : offeredV2.value ? [['/shielded', 'Private transfers', 'shielded', 'An optional trial, with limits']] : leavingV2.value ? [['/shielded', 'Private transfers', 'shielded', 'The trial is over: withdraw']] : []),
]);
// network status and governance are in the Explorer menu (2 December 2026)
const explorerTools = [
  ['/verify', 'Verify contract', 'verify', 'Publish a contract\'s source'],
  ['/revoke', 'Token approvals', 'revoke', 'See and revoke what contracts may spend'],
];
const tools = computed(() => {
  if (dex) return [];
  if (app) return appTools.value;
  if (net.appUrl) return explorerTools;
  return [
    ['/multisend', 'Multi-Send', 'multisend', 'Send to many addresses at once'],
    ['/multisig', 'Multisig', 'multisig', 'Wallets that need several approvals'],
    ['/mining', 'Mining', 'mining', 'Earn coins with your device'],
    ['/earn', 'Stake & earn', 'earn', isTestnet() ? 'Stake test OYS: target 5% flexible up to 12% locked, from the reward pool, not guaranteed' : 'Stake OYS: target 7% a year from the reward pool, not guaranteed'],
    ['/staking', 'Validator staking', 'staking', 'Bond OYS, run a validator, earn'],
    ...appTools.value,
    ...explorerTools,
  ];
});
const appHref = computed(() => (net.appUrl ? net.appUrl + net.path + '/' : ''));
// The ? button: a tour of this page when it has one, else its part of the guide.
function help() {
  if (TOURS[route.name]) return startTour(route.name, router);
  router.push(DOC_FOR[route.name] && DOC_FOR[route.name] !== 'start' ? `/docs/${DOC_FOR[route.name]}` : '/docs');
}
const toolsOpen = ref(false);
const toolsEl = ref(null);
// The explorer's menu in groups (2 December 2026): Explorer and Tokens open a list, Stats and Developers are links,
// Tools keeps verify, token approvals and the links to the app and the DEX.
const openDd = ref(null);
const groups = computed(() => [
  {
    key: 'explorer', label: 'Explorer',
    items: [
      ['/', 'Overview', 'home'], ['/blocks', 'Blocks', 'blocks'], ['/txs', 'Transactions', 'txs'], ['/pending', 'Pending transactions', 'pending'],
      ['/accounts', 'Accounts', 'accounts'], ['/contracts', 'Verified contracts', 'contracts'],
      '-',
      ['/supply', 'Supply & unlocks', 'supply'], ['/status', 'Network status', 'status'], ['/governance', 'Governance', 'governance'],
    ],
  },
  {
    key: 'tokens', label: 'Tokens',
    items: [['/tokens', 'All tokens', 'tokens'], ...(net.nftUrl ? [{ href: nftHref('/'), label: 'NFT market' }] : [])],
  },
]);
const groupActive = (g) => g.items.some((it) => Array.isArray(it) && it[2] !== 'home' && route.name === it[2]);
const toggleDd = (k) => {
  openDd.value = openDd.value === k ? null : k;
  toolsOpen.value = false;
};
const toolsActive = computed(() => tools.value.some(([, , n]) => route.name === n));
const activeFor = (name) =>
  route.name === name || (name === 'txs' && route.name === 'pending') || (name === 'contracts' && route.name === 'verify');
</script>

<template>
  <header class="nav" :class="{ over, 'with-search': !isHome }">
    <div class="wrap nav-row">
      <RouterLink class="brand" to="/" :aria-label="dex ? 'OysBio DEX home' : app ? 'OysBio App home' : 'OysBio Explorer home'">
        <BrandLogo class="bl-full" :tone="app ? 'auto' : 'on-dark'" :height="20" />
        <BrandLogo class="bl-sym" variant="symbol" :tone="app ? 'auto' : 'on-dark'" :height="24" />
        <span class="brand-label">{{ dex ? 'DEX' : app ? 'App' : 'Explorer' }}</span>
      </RouterLink>
      <div v-if="nets.length > 1 && current" ref="netEl" data-tour="network" class="net-select" :class="{ open: netOpen, test: current.testnet }">
        <button class="net-btn" type="button" aria-haspopup="true" :aria-expanded="netOpen" :title="`${current.name}, chain ID ${current.chainId}. Choose a network`" @click="netOpen = !netOpen">
          <i class="net-dot" />{{ netName(current) }}
          <svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <div v-if="netOpen" class="net-menu">
          <span class="net-menu-h">Choose network</span>
          <a v-for="n in nets" :key="n.key" :href="switchHref(n)" :class="{ on: n.key === net.key, test: n.testnet }" :aria-current="n.key === net.key ? 'page' : undefined">
            <i class="net-dot" />
            <span class="net-txt"><b>{{ netName(n) }}</b><small>{{ n.name }} · Chain ID {{ n.chainId }}</small><small v-if="n.testnet">Test coins ({{ n.symbol }}) have no value</small></span>
            <Icon v-if="n.key === net.key" name="check" />
          </a>
        </div>
      </div>
      <span v-else-if="isTestnet()" class="net-pill" title="Testnet coins have no value">Testnet</span>
      <nav v-if="!app || dex || wallet.account" class="menu" :class="{ open: menuOpen, grouped: !app }" aria-label="Main">
        <template v-if="!app">
          <div v-for="g in groups" :key="g.key" class="dd" :class="{ open: openDd === g.key }">
            <button type="button" class="tools-btn dd-btn" :class="{ active: groupActive(g) }" aria-haspopup="true" :aria-expanded="openDd === g.key" :data-test="`nav-${g.key}`" @click="toggleDd(g.key)">{{ g.label }}<Icon name="chevD" /></button>
            <div class="dd-pop">
              <span class="dd-h">{{ g.label }}</span>
              <template v-for="(it, i) in g.items" :key="i">
                <hr v-if="it === '-'" />
                <a v-else-if="!Array.isArray(it)" :href="it.href">{{ it.label }} <span aria-hidden="true">↗</span></a>
                <RouterLink v-else :to="it[0]" :class="{ active: route.name === it[2] }">{{ it[1] }}</RouterLink>
              </template>
            </div>
          </div>
          <RouterLink to="/stats" :class="{ active: route.name === 'stats' }">Stats</RouterLink>
        </template>
        <template v-for="[to, label, name] in (app ? menu : [])" :key="to">
          <a v-if="name === 'market' && net.nftUrl" :href="nftHref('/')" data-test="nav-nft">NFT</a>
          <a v-else-if="toDex(name)" :href="dexHref(to)" :data-test="`nav-dex-${name}`">{{ label }}</a>
          <RouterLink v-else :to="to" :class="{ active: activeFor(name) }">{{ label }}</RouterLink>
        </template>
        <a v-if="dex && net.appUrl" :href="appLink('/')" data-test="nav-app">App</a>
        <div v-if="tools.length" ref="toolsEl" class="tools" :class="{ open: toolsOpen }">
          <button type="button" class="tools-btn" :class="{ active: toolsActive }" aria-haspopup="true" :aria-expanded="toolsOpen" data-test="tools-btn" @click="toolsOpen = !toolsOpen">{{ app ? 'More' : 'Tools' }}<Icon name="chevD" /></button>
          <div class="tools-pop">
            <span v-if="night && !app" class="dd-h">Tools</span>
            <a v-if="!app && net.dexUrl" class="tools-app" :href="dexHref('/swap')" data-test="tools-dex"><b>OysBio DEX <span aria-hidden="true">↗</span></b><small>Trade, swap, bridge and liquidity pools</small></a>
            <a v-if="!app && appHref" class="tools-app" :href="appHref" data-test="tools-app"><b>OysBio App <span aria-hidden="true">↗</span></b><small>{{ net.dexUrl ? 'Create tokens and NFTs' : 'Trade, swap, NFT market and liquidity; create tokens and NFTs' }}, multisig, Multi-Send, staking, mining{{ isTestnet() ? ', faucet, private transactions' : '' }} and supply</small></a>
            <RouterLink v-for="[to, label, name, hint] in tools" :key="to" :to="to" :class="{ active: route.name === name }"><b>{{ label }}</b><small>{{ hint }}</small></RouterLink>
            <button v-if="night && !app" type="button" data-test="tools-addnet" @click="toolsOpen = menuOpen = false; onAddNetwork()"><b>Add to your wallet</b><small>{{ chainName() }}, in one step</small></button>
          </div>
        </div>
        <a v-if="app" :href="explorerHref('/')">Explorer</a>
        <RouterLink v-else to="/developers" :class="{ active: route.name === 'developers' }">Developers</RouterLink>
      </nav>
      <div class="nav-right">
        <button v-if="!app" class="hsearch" type="button" :aria-label="`Search (${isMac ? 'Command' : 'Control'} K)`" data-test="nav-search" @click="openSearch">
          <Icon name="search" /><span class="hs-t">Search</span><kbd>{{ isMac ? '⌘' : 'Ctrl' }} K</kbd>
        </button>
        <span class="live" :class="{ on: store.connected }" :title="`Live connection to ${chainName()}`">
          <i /><span class="lbl-text">Block</span> <b>{{ store.liveBlock != null ? group(store.liveBlock) : '…' }}</b>
        </span>
        <button v-if="!night" class="btn icon-only" type="button" aria-label="Switch light or dark theme" @click="toggleTheme">
          <Icon :name="theme === 'dark' ? 'sun' : 'moon'" />
        </button>
        <button v-if="!app && !night" class="btn icon-only add-net" type="button" :title="`Add ${chainName()} to your wallet`" :aria-label="`Add ${chainName()} to your wallet`" @click="onAddNetwork">
          <Icon name="layers" />
        </button>
        <button v-if="app" class="btn icon-only" type="button" aria-label="Help: a short tour of this page, or its guide" title="Help" data-test="help" @click="help"><span class="help-q" aria-hidden="true">?</span></button>
        <AppWallet v-if="app" />
        <WalletButton v-else />
        <button v-if="!app || dex || wallet.account" class="btn icon-only menu-toggle" type="button" aria-label="Open menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          <Icon name="menu" />
        </button>
      </div>
    </div>
  </header>
  <!-- night: light from above and a dot grid behind the head of every page -->
  <div v-if="night" class="sky" aria-hidden="true"><div class="sky-dots" /></div>
  <!-- inner pages: the band behind the header, without a search of its own (the header has one since 2 Dec 2026) -->
  <div v-else-if="!isHome && !app" class="band band-thin" aria-hidden="true"></div>
  <div v-if="searchOpen" class="skp" role="dialog" aria-modal="true" aria-label="Search" data-test="search-panel" @click.self="searchOpen = false">
    <div class="skp-in">
      <SearchBox id="nav-q" ref="searchBox" short="Address, tx hash or block" />
      <p class="skp-hint">An address, ENS name, transaction hash, block number or token symbol on {{ chainName() }}. <kbd>Esc</kbd> closes.</p>
    </div>
  </div>

  <main :class="{ sheet: !plainMain }">
    <RouterView v-slot="{ Component }">
      <component :is="Component" :key="route.path" />
    </RouterView>
  </main>

  <footer class="site">
    <div class="wrap foot-row">
      <div>
        <RouterLink v-if="night" class="foot-logo" to="/" :aria-label="`${dex ? 'OysBio DEX' : app ? 'OysBio App' : 'OysBio Explorer'} home`"><BrandLogo :height="28" /></RouterLink>
        <p class="foot-tag">{{ dex ? 'The OysBio DEX: trade, swap, bridge and add liquidity from your own wallet' : app ? (net.dexUrl ? 'The OysBio App: Chat, Mail, payments, Studio, staking, mining, multisig and Multi-Send, next to the DEX and the NFT market' : 'The OysBio DeFi app: trade, swap, bridge, NFT market and liquidity, plus Studio, staking, mining, multisig and Multi-Send') : 'Block explorer for OysBio Chain' }}</p>
        <p v-if="isTestnet()">{{ chainName() }} is the public test network of OysBio Chain. Its coin, {{ store.stats ? store.stats.network.symbol : 'tOYS' }}, has no value and the network may be reset.</p>
        <p v-else>OysBio Chain is an EVM-compatible Proof of Authority network. $OYS is its native coin, used for network fees and OysBio services.</p>
      </div>
      <div class="foot-cols">
        <div>
          <h4>Explore</h4>
          <RouterLink to="/blocks">Blocks</RouterLink><RouterLink to="/txs">Transactions</RouterLink>
          <RouterLink to="/pending">Pending transactions</RouterLink><RouterLink to="/tokens">Tokens</RouterLink>
        </div>
        <div>
          <h4>Developers</h4>
          <a :href="CODE.docs" data-test="foot-docs">Documentation</a><RouterLink to="/developers/api">Explorer API</RouterLink><RouterLink to="/verify">Verify a contract</RouterLink><RouterLink to="/contracts">Verified contracts</RouterLink>
          <RouterLink to="/faucet">Testnet faucet</RouterLink><a :href="CODE.github">GitHub</a><a :href="CODE.npm">SDK on npm</a>
        </div>
        <div>
          <h4>Network</h4>
          <span>Chain ID {{ store.stats ? store.stats.network.chainId : '…' }}</span>
          <a v-for="n in nets.filter((x) => x.key !== net.key)" :key="n.key" :href="(n.explorer ?? n.path) + '/'">{{ netName(n) }} explorer</a>
          <span class="mono foot-rpc">{{ store.stats ? store.stats.network.publicRpcUrl : '' }}</span>
          <RouterLink to="/status">Network status</RouterLink><RouterLink to="/governance">Governance</RouterLink>
        </div>
        <div>
          <h4>OysBio</h4>
          <RouterLink v-if="app" to="/chat" data-test="foot-chat">OysBio Chat</RouterLink><a v-else :href="appHref ? appHref + 'chat' : '/chat'" data-test="foot-chat">OysBio Chat</a><a :href="CODE.mail" data-test="foot-mail">OysBio Mail</a>
          <a :href="CODE.site">oys.bio</a><a :href="CODE.docs">docs.oys.bio</a><a :href="CODE.medium" rel="noopener" data-test="foot-medium">Medium</a><a :href="CODE.site + '/announcements'">Announcements</a>
        </div>
      </div>
    </div>
    <div v-if="!night" class="wrap foot-mark">
      <RouterLink to="/" :aria-label="dex ? 'OysBio DEX home' : app ? 'OysBio App home' : 'OysBio Explorer home'"><BrandLogo :height="64" /></RouterLink>
      <span>{{ dex ? 'DEX' : app ? 'App' : 'Explorer' }}</span>
    </div>
    <div class="wrap foot-base">
      <span>© {{ new Date().getFullYear() }} OysBio Chain</span>
      <span class="foot-contact" data-test="foot-contact">Contact <a :href="'mailto:' + CODE.contact">{{ CODE.contact }}</a> · Security <a :href="'mailto:' + CODE.security">{{ CODE.security }}</a></span>
      <span>Chain ID {{ store.stats ? store.stats.network.chainId : '…' }} · {{ isTestnet() ? 'Test network, coins have no value' : 'Mainnet' }}</span>
    </div>
  </footer>

  <div class="toast" :class="{ show: !!store.toast }" role="status" aria-live="polite">{{ store.toast }}</div>
  <GuidedTour v-if="app" />
  <SignIn v-else />
  <WalletChooser />
</template>
