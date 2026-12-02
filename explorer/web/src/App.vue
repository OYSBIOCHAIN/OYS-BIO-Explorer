<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from './components/Icon.vue';
import BrandLogo from './components/BrandLogo.vue';
import { CODE } from './lib/code-links.js';
import SearchBox from './components/SearchBox.vue';
import WalletButton from './components/WalletButton.vue';
import AppWallet from './components/AppWallet.vue';
import GuidedTour from './components/GuidedTour.vue';
import { TOURS, DOC_FOR, startTour } from './lib/tour.js';
import { store, loadStats, connectLive, toast, chainName, isTestnet } from './lib/store.js';
import { net, apiBase, onAppHost, onDexHost, DEX_PAGES, needsWallet, explorerHref, nftHref, dexHref, appHref as appLink } from './lib/net.js';
import { wallet, refreshSession, addOrSwitch, walletError } from './lib/wallet.js';
import { gateReady } from './lib/appgate.js';
import { group } from './lib/format.js';

const route = useRoute();
const router = useRouter();
const menuOpen = ref(false);
const scrolled = ref(false);
const navSearch = ref(null);
// On the app host (app.oys.bio) the header shows the apps and a link back to the explorer. The DEX host (dex.oys.bio)
// is the same shell with the exchange only: Trade, Swap, Bridge and Liquidity, open before a wallet is connected.
const dex = onDexHost();
const app = onAppHost() || dex;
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
const onKey = (e) => {
  if (e.key !== '/' || /input|textarea|select/i.test(document.activeElement.tagName)) return;
  const input = [...document.querySelectorAll('[data-search] input')].find((i) => i.offsetParent !== null);
  if (input) {
    e.preventDefault();
    input.focus();
  }
};
watch(() => route.fullPath, () => {
  menuOpen.value = false;
  netOpen.value = false;
  toolsOpen.value = false;
});

const netOpen = ref(false);
const netEl = ref(null);
const nets = net.list;
const netName = (n) => n.key.charAt(0).toUpperCase() + n.key.slice(1);
const current = computed(() => nets.find((n) => n.key === net.key) || null);
const KEEP = new Set(['trade', 'swap', 'bridge', 'market', 'liquidity', 'create', 'blocks', 'txs', 'pending', 'tokens', 'accounts', 'validators', 'contracts', 'verify', 'address', 'multisend', 'multisig', 'faucet', 'privacy', 'private', 'mining', 'staking', 'earn', 'developers', 'status', 'governance', 'portfolio', 'revoke', 'stats']);
const switchHref = (n) => n.path + (KEEP.has(route.name) ? route.fullPath : '/');
const onDocClick = (e) => {
  if (netOpen.value && netEl.value && !netEl.value.contains(e.target)) netOpen.value = false;
  if (toolsOpen.value && toolsEl.value && !toolsEl.value.contains(e.target)) toolsOpen.value = false;
};
const onEsc = (e) => {
  if (e.key === 'Escape') netOpen.value = toolsOpen.value = false;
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
  ['/validators', 'Validators', 'validators'],
  ['/stats', 'Stats', 'stats'],
];
// The tools live on the app host (app.oys.bio); the explorer keeps verify, network status and governance
// and links to the app for the rest.
const appTools = computed(() => [
  ...(app ? [
    ['/portfolio', 'Portfolio', 'portfolio', 'Your assets on every chain, in your currency'],
    ['/revoke', 'Token approvals', 'revoke', 'See and revoke what contracts may spend'],
    ['/create', 'Create', 'create', 'Tokens, meme coins and NFT collections'],
    ['/earn', 'Stake & earn', 'earn', 'Stake OYS: 5% flexible up to 12% locked'],
    ['/mining', 'Mining', 'mining', 'Earn coins with your device'],
    ['/staking', 'Validator staking', 'staking', 'Bond OYS, run a validator, earn'],
    ['/multisig', 'Multisig', 'multisig', 'Wallets that need several approvals'],
    ['/multisend', 'Multi-Send', 'multisend', 'Send to many addresses at once'],
  ] : []),
  ['/supply', 'Supply & unlocks', 'supply', 'Where the supply is, when it unlocks'],
  ...(isTestnet() ? [['/faucet', 'Testnet faucet', 'faucet', 'Free test coins'], ['/private', 'Private', 'private', 'Send, swap and bridge from a private balance'], ['/privacy', 'Private transactions', 'privacy', 'Pool deposits in detail, reports for an auditor']] : []),
]);
const explorerTools = [
  ['/verify', 'Verify contract', 'verify', 'Publish a contract\'s source'],
  ['/status', 'Network status', 'status', 'Live health of the network'],
  ['/governance', 'Governance', 'governance', 'Proposals, timelock, treasury'],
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
    ['/earn', 'Stake & earn', 'earn', 'Stake OYS: 5% flexible up to 12% locked'],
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
      <nav v-if="!app || dex || wallet.account" class="menu" :class="{ open: menuOpen }" aria-label="Main">
        <template v-for="[to, label, name] in menu" :key="to">
          <a v-if="name === 'market' && net.nftUrl" :href="nftHref('/')" data-test="nav-nft">NFT</a>
          <a v-else-if="toDex(name)" :href="dexHref(to)" :data-test="`nav-dex-${name}`">{{ label }}</a>
          <RouterLink v-else :to="to" :class="{ active: activeFor(name) }">{{ label }}</RouterLink>
        </template>
        <a v-if="dex && net.appUrl" :href="appLink('/')" data-test="nav-app">App</a>
        <div v-if="tools.length" ref="toolsEl" class="tools" :class="{ open: toolsOpen }">
          <button type="button" class="tools-btn" :class="{ active: toolsActive }" aria-haspopup="true" :aria-expanded="toolsOpen" data-test="tools-btn" @click="toolsOpen = !toolsOpen">{{ app ? 'More' : 'Tools' }}<Icon name="chevD" /></button>
          <div class="tools-pop">
            <a v-if="!app && net.dexUrl" class="tools-app" :href="dexHref('/swap')" data-test="tools-dex"><b>OysBio DEX <span aria-hidden="true">↗</span></b><small>Trade, swap, bridge and liquidity pools</small></a>
            <a v-if="!app && appHref" class="tools-app" :href="appHref" data-test="tools-app"><b>OysBio App <span aria-hidden="true">↗</span></b><small>{{ net.dexUrl ? 'Create tokens and NFTs' : 'Trade, swap, NFT market and liquidity; create tokens and NFTs' }}, multisig, Multi-Send, staking, mining{{ isTestnet() ? ', faucet, private transactions' : '' }} and supply</small></a>
            <RouterLink v-for="[to, label, name, hint] in tools" :key="to" :to="to" :class="{ active: route.name === name }"><b>{{ label }}</b><small>{{ hint }}</small></RouterLink>
          </div>
        </div>
        <a v-if="app" :href="explorerHref('/')">Explorer</a>
        <RouterLink v-else to="/developers" :class="{ active: route.name === 'developers' }">Developers</RouterLink>
      </nav>
      <div class="nav-right">
        <span class="live" :class="{ on: store.connected }" :title="`Live connection to ${chainName()}`">
          <i /><span class="lbl-text">Block</span> <b>{{ store.liveBlock != null ? group(store.liveBlock) : '…' }}</b>
        </span>
        <button class="btn icon-only" type="button" aria-label="Switch light or dark theme" @click="toggleTheme">
          <Icon :name="theme === 'dark' ? 'sun' : 'moon'" />
        </button>
        <button v-if="!app" class="btn icon-only add-net" type="button" :title="`Add ${chainName()} to your wallet`" :aria-label="`Add ${chainName()} to your wallet`" @click="onAddNetwork">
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
  <div v-if="!isHome && !app" class="band"><div class="wrap band-search"><SearchBox id="nav-q" ref="navSearch" /></div></div>

  <main :class="{ sheet: !plainMain }">
    <RouterView v-slot="{ Component }">
      <component :is="Component" :key="route.path" />
    </RouterView>
  </main>

  <footer class="site">
    <div class="wrap foot-row">
      <div>
        <p class="foot-tag">{{ dex ? 'The OysBio DEX: trade, swap, bridge and add liquidity from your own wallet' : app ? (net.dexUrl ? 'The OysBio App: Studio, staking, mining, multisig and Multi-Send, next to the DEX and the NFT market' : 'The OysBio DeFi app: trade, swap, bridge, NFT market and liquidity, plus Studio, staking, mining, multisig and Multi-Send') : 'Block explorer for OysBio Chain' }}</p>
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
          <RouterLink to="/developers">Developer docs</RouterLink><RouterLink to="/developers/api">Explorer API</RouterLink><RouterLink to="/faucet">Testnet faucet</RouterLink><RouterLink to="/verify">Verify a contract</RouterLink><RouterLink to="/contracts">Verified contracts</RouterLink>
          <RouterLink to="/status">Network status</RouterLink><RouterLink to="/governance">Governance</RouterLink><a :href="apiBase() + '/health'">API health</a>
          <a :href="CODE.github">GitHub</a><a :href="CODE.npm">SDK on npm</a>
        </div>
        <div>
          <h4>Network</h4>
          <span>{{ chainName() }} · Chain ID {{ store.stats ? store.stats.network.chainId : '…' }}</span>
          <a v-for="n in nets.filter((x) => x.key !== net.key)" :key="n.key" :href="(n.explorer ?? n.path) + '/'">{{ netName(n) }} explorer</a>
          <span class="mono foot-rpc">{{ store.stats ? store.stats.network.publicRpcUrl : '' }}</span>
          <RouterLink to="/validators">Validators</RouterLink><RouterLink to="/multisend">Multi-Send</RouterLink><RouterLink to="/multisig">Multisig</RouterLink>
        </div>
      </div>
    </div>
    <div class="wrap foot-mark">
      <RouterLink to="/" :aria-label="dex ? 'OysBio DEX home' : app ? 'OysBio App home' : 'OysBio Explorer home'"><BrandLogo :height="64" /></RouterLink>
      <span>{{ dex ? 'DEX' : app ? 'App' : 'Explorer' }}</span>
    </div>
    <div class="wrap foot-base">
      <span>© {{ new Date().getFullYear() }} OysBio Chain</span>
      <span>Chain ID {{ store.stats ? store.stats.network.chainId : '…' }} · {{ isTestnet() ? 'Test network, coins have no value' : 'Mainnet' }}</span>
    </div>
  </footer>

  <div class="toast" :class="{ show: !!store.toast }" role="status" aria-live="polite">{{ store.toast }}</div>
  <GuidedTour v-if="app" />
</template>
