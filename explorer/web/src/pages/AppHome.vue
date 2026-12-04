<script setup>
// Home of the app host (app.oys.bio) and its front door: the apps open once a wallet is connected.
// Set like a statement, not a brochure: the headline and the connect panel over the ledger field, then an index of
// the apps with their figures read from the chain, OysBio Studio and its templates, how signing works, the
// checkable facts behind the programs, and where to learn. No illustrations: every number on the page is real.
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { api } from '../lib/api.js';
import { store, chainName, isTestnet, sym, copy, toast, onBlock } from '../lib/store.js';
import { explorerHref } from '../lib/net.js';
import { group, short, avatarStyle, units } from '../lib/format.js';
import { wallet, wallets, hasWallet, addOrSwitch, walletError, rpcCall } from '../lib/wallet.js';
import { connectAndGo, leave, safeNext } from '../lib/appgate.js';
import { startTour, tourSeen, markSeen } from '../lib/tour.js';
import TEAM from '../lib/team.json';

const route = useRoute();
const router = useRouter();

const APPS = [
  { key: 'trade', to: '/trade', title: 'Trade', text: 'Buy and sell against the pools with a live chart and the latest trades.' },
  { key: 'swap', to: '/swap', title: 'Swap', text: 'Any token for any other, routed through up to three pools at once.' },
  { key: 'liquidity', to: '/liquidity', title: 'Liquidity', text: 'Deposit two tokens into a pool and earn its fee on every swap.' },
  { key: 'market', to: '/market', title: 'Market', text: 'Buy and sell NFTs for OYS. Your NFT stays in your wallet until it sells.' },
  { key: 'bridge', to: '/bridge', title: 'Bridge', text: 'Between Base, Ethereum, Solana, TRON and more: compare Relay, Across, deBridge and NEAR Intents, or send privately; into OysBio Chain soon.' },
  { key: 'earn', to: '/earn', title: 'Stake & earn', text: 'Stake OYS and earn every second. The flexible plan lets you unstake any time.' },
  { key: 'mining', to: '/mining', title: 'Mining', text: 'Mine OYS with your device, right in the browser. A booster lifts the daily limit.' },
  { key: 'multisig', to: '/multisig', title: 'Multisig', text: 'Safe wallets that need several owners to approve before coins move.' },
  { key: 'multisend', to: '/multisend', title: 'Multi-Send', text: 'Pay many addresses at once, from a pasted list or a CSV file.' },
  { key: 'staking', to: '/staking', title: 'Validator staking', text: 'Bond OYS, run a validator and earn on the first million you bond.' },
];
// The quick links in the connected panel also hold Create, which has its own section on the page.
const QUICK = [{ key: 'create', to: '/create', title: 'Create' }, ...APPS];
const KINDS = [
  { key: 'token', title: 'Token', text: 'Fixed or capped supply', std: 'ERC-20' },
  { key: 'meme', title: 'Meme coin', text: 'Huge supply, no owner', std: 'ERC-20' },
  { key: 'nft', title: 'NFT collection', text: 'Pictures on chain or in an IPFS folder', std: 'ERC-721' },
  { key: 'lock', title: 'Token lock', text: 'Release on a date, or gradually after a cliff', std: 'Vesting' },
];
const studio = ref(null);
const made = computed(() => (studio.value && studio.value.recent ? studio.value.recent.slice(0, 6) : []));
const madeKind = { token: 'Token', nft: 'NFT collection', vesting: 'Token lock' };
const compiler = computed(() => (studio.value && studio.value.compiler ? String(studio.value.compiler).replace(/^v/, '').split('+')[0] : ''));
const hasTeam = (TEAM.members || []).length > 0;
const offer = ref(false);
function takeTour() {
  offer.value = false;
  startTour('home', router);
}
function dismissOffer() {
  offer.value = false;
  markSeen();
}
// The other tools moved from the explorer (verify, network status and governance stay there).
const moreTools = computed(() => [
  ...(isTestnet() ? [] : [
    { key: 'portfolio', to: '/portfolio', title: 'Portfolio', text: 'Your assets on OysBio Chain, Ethereum, Base, Arbitrum, BNB Chain and more, valued in your currency, with the 24-hour and 7-day move.' },
  ]),
  { key: 'revoke', to: '/revoke', title: 'Token approvals', text: 'See which contracts may spend your tokens and NFTs, and revoke the ones you no longer use.' },
  { key: 'supply', to: '/supply', title: 'Supply & unlocks', text: 'Where the supply is today and when each allocation unlocks.' },
  ...(isTestnet() ? [] : [
    { key: 'xchain', to: '/bridge', title: 'Bridge between chains', text: 'Compare what arrives, the cost and the time across Relay, Across, deBridge and NEAR Intents, or send privately.' },
  ]),
  ...(isTestnet() ? [
    { key: 'faucet', to: '/faucet', title: 'Testnet faucet', text: 'Free test coins to try the apps and build on the testnet.' },
    { key: 'private', to: '/private', title: 'Private', text: 'Send, swap and bridge from a private balance. Testnet only.' },
    { key: 'privacy', to: '/privacy', title: 'Private transactions', text: 'Pool deposits in detail and reports for an auditor. Testnet only.' },
  ] : []),
]);

const info = ref({ earn: null, mining: null, staking: null, swap: null, market: null, bridge: null, xchain: null });
// Three loads run at once: read the current value only after the await, or one overwrites another.
async function load(key, path, tries = 3) {
  let v = false;
  for (let i = 0; i < tries; i++) {
    try {
      v = await api(path);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  info.value = { ...info.value, [key]: v };
}

const S = computed(() => sym());
const acct = computed(() => wallet.account);
const next = computed(() => safeNext(route.query.next));
const nextApp = computed(() => APPS.find((a) => next.value && next.value.startsWith(a.to)) || null);
const busy = ref(false);
const msg = ref('');
const chainOk = ref(null);
const balance = ref(null);

const pct = (bps) => (Number(bps) / 100).toLocaleString('en-US', { maximumFractionDigits: 1 });
const span = (list) => {
  if (!list.length) return '';
  const lo = Math.min(...list);
  const hi = Math.max(...list);
  return lo === hi ? `${pct(lo)}%` : `${pct(lo)}–${pct(hi)}%`;
};
const shortTerm = (d) => (!d ? 'Flexible' : d < 28 ? `${d} d` : d < 360 ? `${Math.round(d / 30)} mo` : `${Math.round(d / 365)} yr`);
const dateOf = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const status = computed(() => {
  const { earn: e, mining: m, staking: s } = info.value;
  const b = info.value.bridge;
  const out = { multisig: { text: 'Open', tone: 'ok' }, multisend: { text: 'Open', tone: 'ok' }, bridge: b && b.enabled ? { text: isTestnet() ? 'Open, test ETH' : 'Open', tone: 'ok' } : info.value.xchain && info.value.xchain.enabled ? { text: 'Open between chains', tone: 'ok' } : { text: 'Opening soon', tone: 'soon' } };
  out.xchain = info.value.xchain && info.value.xchain.enabled ? { text: 'Open', tone: 'ok' } : { text: info.value.xchain === false ? 'Status unavailable' : 'Checking…' };
  const dexState = (x) => (!x ? { text: x === false ? 'Status unavailable' : 'Checking…' } : !x.enabled ? { text: 'After its audit', tone: 'soon' } : x.paused ? { text: 'Paused', tone: 'soon' } : { text: 'Open', tone: 'ok' });
  out.trade = dexState(info.value.swap);
  out.swap = dexState(info.value.swap);
  out.liquidity = dexState(info.value.swap);
  out.market = dexState(info.value.market);
  out.earn = !e ? { text: e === false ? 'Status unavailable' : 'Checking…' } : !e.enabled ? { text: e.reason || 'Not available' }
    : e.paused && Number(e.totalStaked) === 0 ? { text: 'Opens after audit and legal opinion', tone: 'soon' } : e.paused ? { text: 'New stakes paused', tone: 'soon' } : { text: 'Open', tone: 'ok' };
  out.mining = !m ? { text: m === false ? 'Status unavailable' : 'Checking…' } : !m.enabled ? { text: m.reason || 'Not available' }
    : m.notStarted ? { text: `Starts ${dateOf(m.startEstimate || Date.now() + m.startsInSeconds * 1000)}`, tone: 'soon' } : m.paused ? { text: 'Paused', tone: 'soon' } : { text: 'Live', tone: 'ok' };
  out.staking = !s ? { text: s === false ? 'Status unavailable' : 'Checking…' } : !s.enabled ? { text: s.reason || 'Not available' }
    : { text: `${s.totals.active} of ${s.params.maxValidators} slots taken`, tone: s.totals.active >= s.params.maxValidators ? 'soon' : 'ok' };
  return out;
});

const plans = computed(() => (info.value.earn && info.value.earn.plans ? info.value.earn.plans.filter((p) => p.open) : []));
// The figure of each app, as the chain reports it: a headline number, its unit, and the terms behind it.
const facts = computed(() => {
  const m = info.value.mining && info.value.mining.params ? info.value.mining.params : null;
  const s = info.value.staking && info.value.staking.params ? info.value.staking.params : null;
  const sw = info.value.swap && info.value.swap.enabled ? info.value.swap : null;
  const mk = info.value.market && info.value.market.enabled ? info.value.market : null;
  const stableSym = sw ? sw.oysUsdToken || '' : '';
  const symOf = (a) => (sw ? ((sw.tokens.find((t) => t.address === a) || {}).symbol || '') : '');
  const tvl = sw ? sw.pairs.reduce((n, p) => n + (p.liquidityUsd || 0), 0) : 0;
  const usd = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0));
  return {
    trade: sw && sw.oysUsd ? { big: `${sw.oysUsd.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symOf(stableSym)}`, unit: `per ${S.value}`, line: [`${sw.pairs.length} markets`, 'orders fill at once'] } : { big: '', unit: '', line: sw ? [`${sw.pairs.length} markets`] : [] },
    swap: { big: '0.30%', unit: 'pool fee', line: ['any two tokens', 'up to 3 pools per route'] },
    liquidity: sw ? { big: isTestnet() ? `${usd(tvl)} tUSD` : `$${usd(tvl)}`, unit: 'in the pools', line: [`${sw.pairs.length} pools`, 'withdraw any time'] } : { big: '', unit: '', line: [] },
    market: mk ? { big: String(mk.listings.length), unit: 'NFTs for sale', line: [`${mk.feeBps / 100}% market fee`, `royalty up to ${mk.maxRoyaltyBps / 100}%`] } : { big: '', unit: '', line: [] },
    bridge: info.value.bridge && info.value.bridge.enabled
      ? { big: info.value.bridge.routes[0].remoteSymbol, unit: `from ${info.value.bridge.remote.name}`, line: [`arrives as ${info.value.bridge.routes[0].symbol} or any DeFi token`, 'test funds only'] }
      : { big: '', unit: '', line: ['USDC first, then ETH', 'backed by what is locked on Ethereum'] },
    earn: { big: span(plans.value.map((p) => p.aprBps)), unit: 'a year', line: plans.value.map((p) => `${shortTerm(p.lockDays)} ${pct(p.aprBps)}%`) },
    mining: m
      ? { big: `${group(Number(m.freeDailyCap))} ${S.value}`, unit: 'a day free, per address', line: [`${m.baseReward} ${S.value} a solution`, `${group(Math.round(Number(m.rewardPerDay)))} ${S.value} a day for all miners`] }
      : { big: '', unit: '', line: [] },
    multisig: { big: '', unit: '', line: ['Safe 1.4.1', 'owners and threshold you choose'] },
    multisend: { big: '', unit: '', line: [`${S.value} or any token`, 'a list or a CSV file'] },
    staking: s
      ? { big: span(s.terms.map((t) => t.aprBps)), unit: 'a year', line: [...s.terms.map((t) => `${shortTerm(t.days)} ${pct(t.aprBps)}%`), `bond ${group(Number(s.minStake))} ${S.value}`] }
      : { big: '', unit: '', line: [] },
  };
});

const balanceText = computed(() => (balance.value == null ? '…' : Number(balance.value).toLocaleString('en-US', { maximumFractionDigits: 4 })));
async function loadBalance() {
  if (!acct.value) return (balance.value = null);
  try {
    const a = await api(`/address/${acct.value}`);
    balance.value = units(a.balance || '0', 18, 4).replace(/,/g, '');
  } catch {
    balance.value = null;
  }
}
async function checkChain() {
  if (!acct.value || !store.stats) return;
  try {
    chainOk.value = parseInt(await rpcCall('eth_chainId'), 16) === store.stats.network.chainId;
  } catch {
    chainOk.value = null;
  }
}

async function doConnect(uuid) {
  if (busy.value) return;
  busy.value = true;
  msg.value = '';
  try {
    const went = await connectAndGo(router, uuid);
    if (!went) toast('Wallet connected');
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = false;
  }
}
async function switchNet() {
  try {
    await addOrSwitch();
    await checkChain();
  } catch (e) {
    toast(walletError(e));
  }
}
async function addNet() {
  try {
    const r = await addOrSwitch();
    toast(r === 'added' ? `${chainName()} added to your wallet` : `Your wallet is on ${chainName()}`);
  } catch (e) {
    toast(walletError(e));
  }
}
async function doLeave() {
  await leave();
  toast('Disconnected');
}

const panelEl = ref(null);
function focusPanel() {
  if (!panelEl.value) return;
  const el = panelEl.value;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const first = el.querySelector('button');
  if (first) first.focus({ preventScroll: true });
  // a short ring of light, so the eye lands on where to choose the wallet
  el.classList.remove('ping');
  void el.offsetWidth;
  el.classList.add('ping');
  setTimeout(() => el.classList.remove('ping'), 1600);
}
// One wallet in the browser: connect straight away. Several, or none: show the panel to choose or read why.
function connectCta() {
  if (wallets.length <= 1 && hasWallet()) return doConnect(wallets[0] && wallets[0].uuid);
  focusPanel();
}
async function openApp(a) {
  if (acct.value) return router.push(a.to);
  await router.replace({ query: { ...route.query, next: a.to } });
  connectCta();
}
function scrollToApps() {
  const el = document.getElementById('apps');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// The ledger field behind the headline (lib/field3d.js): ivory by day, forest at night; a ring of light per block.
const fieldEl = ref(null);
let field = null;
const offBlock = onBlock((b) => {
  if (field) field.pulse(Math.min(1, 0.55 + (b.txs ? b.txs.length : 0) * 0.15));
});

watch(acct, () => {
  loadBalance();
  chainOk.value = null;
  checkChain();
});
watch(() => wallet.chainId, checkChain);
watch(() => store.stats, checkChain);

onMounted(async () => {
  load('earn', '/earn');
  load('mining', '/mining');
  load('staking', '/staking');
  load('swap', '/swap');
  load('market', '/market');
  load('bridge', '/bridge');
  if (!isTestnet()) load('xchain', '/xchain');
  api('/studio').then((x) => (studio.value = x)).catch(() => {});
  if (!tourSeen()) setTimeout(() => (offer.value = !tourSeen()), 1800);
  loadBalance();
  checkChain();
  try {
    const { createField } = await import('../lib/field3d.js');
    if (fieldEl.value) field = createField(fieldEl.value, { variant: 'auto', origin: [10, -8], fogFrom: ['--bg'] });
  } catch (e) {
    console.warn('3D background unavailable:', e);
  }
});
onBeforeUnmount(() => {
  offBlock();
  if (field) field.dispose();
  field = null;
});
</script>

<template>
  <div class="ah" :class="{ in: !!acct }">
    <!-- Hero: headline and the front door, over the ledger field. -->
    <section class="ah-hero k-sheet k-dots">
      <div ref="fieldEl" class="ah-field" aria-hidden="true"></div>
      <div class="wrap ah-hero-grid">
        <div class="ah-hero-text" data-tour="hero">
          <span class="ah-kick" :class="{ test: isTestnet() }">
            <i></i>{{ isTestnet() ? 'Testnet · test coins have no value' : `Live on ${chainName()}` }}<template v-if="store.stats"> · Chain ID {{ store.stats.network.chainId }}</template>
          </span>
          <h1>Trade, swap and create<br class="br-wide"> <span class="hl">from your own wallet.</span></h1>
          <p class="ah-trust">Non-custodial <span>·</span> You sign every action <span>·</span> Contracts verified on the explorer</p>
          <div class="ah-learn-row">
            <button type="button" class="ah-textlink" data-test="hero-tour" @click="takeTour">Take the one-minute tour<Icon name="arrowRight" /></button>
            <RouterLink to="/docs" class="ah-textlink">Read the docs<Icon name="arrowRight" /></RouterLink>
          </div>
        </div>

        <!-- The front door. -->
        <aside ref="panelEl" class="ah-panel" :class="{ on: !!acct }" data-test="gate" data-tour="gate" aria-live="polite">
          <template v-if="!acct">
            <div class="ah-p-h">
              <b>{{ nextApp ? `Connect to open ${nextApp.title}` : 'Connect a wallet' }}</b>
            </div>
            <p class="ah-p-lead">The apps open with your wallet. Connecting shares your address with this page; it signs nothing and costs no fee.</p>
            <div v-if="wallets.length" class="ah-wl">
              <button v-for="(w, i) in wallets" :key="w.uuid" type="button" class="ah-w" :class="{ first: i === 0 }" :disabled="busy" data-test="wallet-option" @click="doConnect(w.uuid)">
                <img v-if="w.icon" :src="w.icon" alt="" width="32" height="32" /><span v-else class="ah-w-ico"><Icon name="wallet" /></span>
                <span class="ah-w-t"><b>{{ w.name }}</b><small>{{ busy ? 'Check your wallet…' : w.rdns === 'bio.oys.wallet' ? 'Recommended' : 'Detected in this browser' }}</small></span>
                <Icon name="arrowRight" />
              </button>
            </div>
            <button v-else-if="hasWallet()" type="button" class="k-btn ink wide" :disabled="busy" data-test="connect" @click="doConnect()">
              <Icon name="wallet" />{{ busy ? 'Check your wallet…' : 'Connect wallet' }}
            </button>
            <div v-else class="ah-none" data-test="no-wallet">
              <b>No browser wallet found</b>
              <span>Install a wallet such as MetaMask, then reload this page. On a phone, open app.oys.bio in your wallet app's browser.</span>
            </div>
            <p v-if="msg" class="ah-msg" data-test="gate-msg">{{ msg }}</p>
            <div class="ah-p-f">
              <button type="button" class="k-link" @click="addNet">Add {{ chainName() }} to your wallet</button>
              <span v-if="store.stats" class="num">Chain ID {{ store.stats.network.chainId }}</span>
            </div>
          </template>
          <template v-else>
            <div class="ah-me">
              <span class="ah-av" :style="avatarStyle(acct)" aria-hidden="true"></span>
              <span class="ah-me-t"><small>Connected</small><b class="mono" data-test="gate-account">{{ short(acct, 6, 4) }}</b></span>
              <button type="button" class="ah-copy" title="Copy address" aria-label="Copy address" @click="copy(acct)"><Icon name="copy" /></button>
            </div>
            <dl class="ah-kv">
              <div>
                <dt>Network</dt>
                <dd v-if="chainOk === false"><button type="button" class="k-link warn" @click="switchNet">Switch to {{ chainName() }}</button></dd>
                <dd v-else><i class="ah-ok"></i>{{ chainName() }}</dd>
              </div>
              <div><dt>Balance</dt><dd class="num">{{ balanceText }} {{ S }}</dd></div>
            </dl>
            <p class="ah-p-sub">Open an app</p>
            <div class="ah-quick">
              <RouterLink v-for="a in QUICK" :key="a.key" :to="a.to" :data-test="`quick-${a.key}`">{{ a.title }}</RouterLink>
            </div>
            <div class="ah-p-f">
              <a :href="explorerHref(`/address/${acct}`)">View on explorer <span aria-hidden="true">↗</span></a>
              <button type="button" class="k-link" data-test="disconnect" @click="doLeave">Disconnect</button>
            </div>
          </template>
        </aside>
      </div>
    </section>

    <!-- The apps: an index with each app's figures as the chain reports them. -->
    <section id="apps" class="wrap ah-apps" data-tour="apps">
      <header class="ah-ih">
        <div class="ah-h">
          <h2>Every app, <span class="hl">one wallet.</span></h2>
          <p>Each app runs straight from your wallet on {{ chainName() }}. The rates, limits and dates below are read from the contracts.</p>
        </div>
        <span class="ah-live num"><i></i>{{ store.liveBlock != null ? `Block ${group(store.liveBlock)}` : 'Reading the chain…' }}</span>
      </header>
      <div class="ah-index">
        <button v-for="a in APPS" :key="a.key" type="button" class="ah-row" :data-test="`app-${a.key}`"
          :aria-label="`${a.title}. ${status[a.key].text}. ${acct ? 'Open' : 'Connect a wallet to open'}.`" @click="openApp(a)">
          <span class="r-main"><b>{{ a.title }}</b><span>{{ a.text }}</span></span>
          <span class="r-fig">
            <span v-if="facts[a.key].big" class="r-big"><b class="num">{{ facts[a.key].big }}</b><small>{{ facts[a.key].unit }}</small></span>
            <span class="r-line num"><span v-for="(x, i) in facts[a.key].line" :key="i">{{ x }}</span></span>
          </span>
          <span class="r-end">
            <small class="ah-st" :class="status[a.key].tone" data-test="status">{{ status[a.key].text }}</small>
            <span class="ah-go">{{ acct ? 'Open' : 'Connect to open' }}<Icon :name="acct ? 'arrowRight' : 'wallet'" /></span>
          </span>
        </button>
      </div>
      <div class="ah-index ah-more">
        <p class="ah-more-h">More tools</p>
        <button v-for="t in moreTools" :key="t.key" type="button" class="ah-row tool" :data-test="`tool-${t.key}`" :aria-label="`${t.title}. ${acct ? 'Open' : 'Connect a wallet to open'}.`" @click="openApp(t)">
          <span class="r-main"><b>{{ t.title }}</b><span>{{ t.text }}</span></span>
          <span class="ah-go">{{ acct ? 'Open' : 'Connect to open' }}<Icon :name="acct ? 'arrowRight' : 'wallet'" /></span>
        </button>
      </div>
    </section>

    <!-- OysBio Studio: the templates and what people made with them. -->
    <section id="studio" class="wrap ah-studio" data-tour="studio">
      <div class="ah-studio-card">
        <div class="ah-studio-t">
          <span class="ah-pill"><i class="ah-led"></i>OysBio Studio</span>
          <h2>Make your own token <span class="hl">or NFT collection.</span></h2>
          <p>No code. Pick a template, fill in a short form and confirm in your wallet. The contract is yours from the first block and its source is verified on the explorer within seconds.</p>
          <div class="ah-studio-b">
            <button type="button" class="k-btn ink" data-test="studio-open" @click="openApp({ to: '/create' })">{{ acct ? 'Open Create' : 'Connect to create' }}<Icon name="arrowRight" /></button>
            <RouterLink class="k-btn" to="/docs/create">How it works</RouterLink>
          </div>
        </div>
        <div class="ah-studio-r">
          <p class="ah-col-h">Templates</p>
          <div class="ah-kinds">
            <button v-for="k in KINDS" :key="k.key" type="button" class="ah-kind" :data-test="`studio-${k.key}`" @click="openApp({ to: `/create#${k.key}` })">
              <span class="k-t"><b>{{ k.title }}</b><span>{{ k.text }}</span></span>
              <em class="k-std">{{ k.std }}</em>
              <Icon name="arrowRight" />
            </button>
          </div>
          <p class="ah-build">OpenZeppelin 5.4.0<template v-if="compiler"> · solc {{ compiler }}</template> · source published on the explorer</p>
          <div class="ah-made">
            <p class="ah-col-h"><span>Made with Studio on {{ chainName() }}</span><b v-if="studio && studio.count != null" class="num" data-test="studio-count">{{ group(studio.count) }}</b></p>
            <div v-if="made.length" class="ah-made-list">
              <a v-for="m in made" :key="m.address" class="ah-made-row" :href="explorerHref(m.template === 'vesting' ? `/address/${m.address}` : `/token/${m.address}`)">
                <span class="m-pic" :class="m.template" :style="m.image ? {} : avatarStyle(m.address)"><img v-if="m.image" :src="m.image" alt=""></span>
                <b>{{ m.name || 'Token lock' }}</b>
                <small>{{ madeKind[m.template] || '' }}<template v-if="m.symbol"> · {{ m.symbol }}</template></small>
                <span class="mono">{{ short(m.address, 6, 4) }}</span>
              </a>
            </div>
            <p v-else class="ah-made-empty">None yet. The first token or collection on {{ chainName() }} could be yours.</p>
          </div>
        </div>
      </div>
    </section>

    <!-- How signing works. -->
    <section class="ah-dark k-sheet">
      <div class="wrap">
        <div class="ah-dark-h">
          <h2>Nothing moves <span class="hl">without your signature.</span></h2>
          <p>The app prepares a transaction, your wallet shows it, and you decide.</p>
        </div>
        <ol class="ah-steps">
          <li><b>Connect</b><p>Your wallet shares its address with the page. No signature and no fee.</p></li>
          <li><b>Review</b><p>The app shows the amount, the contract and the network fee before anything is sent.</p></li>
          <li><b>Sign</b><p>Your wallet asks you to approve. The transaction is on the explorer within seconds.</p></li>
        </ol>
        <dl class="ah-facts">
          <div><dt>Latest block</dt><dd class="num">{{ store.liveBlock != null ? group(store.liveBlock) : '…' }}</dd></div>
          <div><dt>Block time</dt><dd>{{ store.stats ? store.stats.network.blockPeriod : '…' }} s</dd></div>
          <div><dt>Chain ID</dt><dd class="num">{{ store.stats ? store.stats.network.chainId : '…' }}</dd></div>
          <div><dt>Admin changes wait</dt><dd>48 h</dd></div>
        </dl>
      </div>
    </section>

    <!-- Checkable facts (about the mainnet programs). -->
    <section v-if="!isTestnet()" class="wrap ah-sec">
      <div class="ah-h">
        <span class="ah-pill">Checkable</span>
        <h2>Built to be checked.</h2>
        <p>Every claim here links to the chain or to the report.</p>
      </div>
      <div class="ah-facts3">
        <a class="ah-f" :href="explorerHref('/contracts')">
          <b>Verified source</b>
          <p>The Stake & earn, mining and validator staking contracts match their published source on the explorer.</p>
          <span class="ah-f-go">See the contracts <span aria-hidden="true">↗</span></span>
        </a>
        <a class="ah-f" :href="explorerHref('/governance')">
          <b>48-hour timelock</b>
          <p>Program settings change only through a public timelock that waits 48 hours. Proposals come from Safes signed by 3 of 4 owners.</p>
          <span class="ah-f-go">See governance <span aria-hidden="true">↗</span></span>
        </a>
        <a class="ah-f" href="https://oys.bio/security">
          <b>Every finding on the record</b>
          <p>The internal security review publishes each finding with its fix and its test.</p>
          <span class="ah-f-go">Read the review <span aria-hidden="true">↗</span></span>
        </a>
      </div>
    </section>

    <!-- Where to learn. -->
    <section class="wrap ah-sec ah-learn" data-tour="learn">
      <div class="ah-h">
        <span class="ah-pill">Start here</span>
        <h2>New here?</h2>
        <p>Three ways to find your feet before you sign anything.</p>
      </div>
      <div class="ah-ways">
        <button type="button" class="ah-f" data-test="learn-tour" @click="takeTour">
          <b>Take the tour</b>
          <p>A one-minute walk through this page: networks, connecting, the apps and Create.</p>
          <span class="ah-f-go">Start the tour <span aria-hidden="true">→</span></span>
        </button>
        <RouterLink class="ah-f" to="/docs" data-test="learn-docs">
          <b>Read the docs</b>
          <p>Every feature step by step, from adding the network to minting 115 NFTs from a folder.</p>
          <span class="ah-f-go">Open the docs <span aria-hidden="true">→</span></span>
        </RouterLink>
        <RouterLink v-if="hasTeam" class="ah-f" to="/team">
          <b>Meet the team</b>
          <p>The people who build and run OysBio Chain and its apps.</p>
          <span class="ah-f-go">See the team <span aria-hidden="true">→</span></span>
        </RouterLink>
        <RouterLink v-else class="ah-f" to="/docs/safety">
          <b>Stay safe</b>
          <p>What you sign, why nobody from OysBio will ever ask for your recovery phrase, and how to spot fake tokens.</p>
          <span class="ah-f-go">Read the safety guide <span aria-hidden="true">→</span></span>
        </RouterLink>
      </div>
    </section>

    <!-- First visit: offer the tour. -->
    <div v-if="offer" class="ah-offer" role="dialog" aria-label="Take a tour" data-test="tour-offer">
      <span class="ah-offer-t"><b>New to OysBio App?</b><small>A one-minute tour shows you around.</small></span>
      <button type="button" class="k-btn ink sm" data-test="tour-offer-start" @click="takeTour">Start</button>
      <button type="button" class="ah-offer-x" aria-label="Not now" data-test="tour-offer-close" @click="dismissOffer"><Icon name="x" /></button>
    </div>

    <!-- Close. -->
    <section class="ah-end k-sheet k-dots">
      <div class="wrap">
        <span class="ah-pill"><i class="ah-led"></i>OysBio App</span>
        <h2>Your wallet is the key.</h2>
        <p>{{ acct ? 'You are connected. Every app is one click away.' : 'Connect once and every app is one click away.' }}</p>
        <div class="ah-end-b">
          <button v-if="!acct" type="button" class="k-btn ink" :disabled="busy" data-test="end-connect" @click="connectCta">
            <Icon name="wallet" />Connect wallet
          </button>
          <button v-else type="button" class="k-btn ink" @click="scrollToApps">Choose an app<Icon name="arrowRight" /></button>
          <a class="k-btn" :href="explorerHref('/')">Open the explorer <span aria-hidden="true">↗</span></a>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ah { --ah-r: 40px; padding-bottom: 8px; }
.ah h1, .ah h2 { text-wrap: balance; }
.ah .hl { color: var(--text-3); }

/* Hero: the headline on the left, the front door on the right, both over the ledger field. */
.ah-hero { position: relative; margin-top: calc(-1 * var(--nav-h)); padding: calc(var(--nav-h) + 64px) 0 72px; overflow: hidden; }
.ah-hero-grid { position: relative; z-index: 1; display: grid; grid-template-columns: minmax(0, 1fr) 372px; align-items: end; gap: 56px; }
.ah-kick { display: inline-flex; align-items: center; gap: 10px; color: var(--text-2); font: 600 12px/1.4 var(--font); letter-spacing: .16em; text-transform: uppercase; }
.ah-kick i { width: 7px; height: 7px; border-radius: 50%; background: var(--leaf); box-shadow: 0 0 0 4px var(--leaf-soft); }
.ah-kick.test i { background: #e0a21b; box-shadow: 0 0 0 4px rgba(224, 162, 27, .2); }
.ah-hero h1 { max-width: 12em; margin: 26px 0 0; color: var(--text); font: 500 clamp(40px, 5.4vw, 76px)/.98 var(--display); letter-spacing: -0.052em; }
.ah-trust { margin: 24px 0 0; color: var(--text-2); font-size: 16px; }
.ah-trust span { margin: 0 6px; color: var(--text-3); }
.ah-learn-row { display: flex; flex-wrap: wrap; gap: 28px; margin-top: 34px; }
.ah-textlink { display: inline-flex; align-items: center; gap: 8px; padding: 0 0 4px; border: 0; border-bottom: 1px solid var(--border-strong); background: none; color: var(--text); font: 600 15px var(--font); text-decoration: none; cursor: pointer; transition: border-color .2s, color .2s; }
.ah-textlink:hover { color: var(--brand); border-color: var(--brand); }
.ah-textlink :deep(.icon) { width: 15px; height: 15px; transition: transform .2s; }
.ah-textlink:hover :deep(.icon) { transform: translateX(2px); }

/* The ledger field fills the sheet behind the headline and fades out under the text. */
.ah-field {
  position: absolute; inset: 0; z-index: 0; pointer-events: none;
  /* eased (smoothstep) fades: no line where a straight ramp would start or end */
  --ah-fade-y: linear-gradient(180deg, rgba(0, 0, 0, 0) 10%, rgba(0, 0, 0, .074) 20.3%, rgba(0, 0, 0, .259) 30.7%, rgba(0, 0, 0, .5) 41%, rgba(0, 0, 0, .741) 51.3%, rgba(0, 0, 0, .926) 61.7%, #000 72%);
  --ah-fade-x: linear-gradient(90deg, rgba(0, 0, 0, .16) 0%, rgba(0, 0, 0, .19) 20%, rgba(0, 0, 0, .28) 34%, rgba(0, 0, 0, .48) 44%, rgba(0, 0, 0, .72) 52%, rgba(0, 0, 0, .92) 59%, #000 64%);
  -webkit-mask-image: var(--ah-fade-y), var(--ah-fade-x);
  -webkit-mask-composite: source-in;
  mask-image: var(--ah-fade-y), var(--ah-fade-x);
  mask-composite: intersect;
}
.ah-field :deep(canvas) { position: absolute; inset: 0; width: 100% !important; height: 100% !important; display: block; }

/* The front door */
.ah-panel { position: relative; padding: 24px; border-radius: 24px; background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--hair), 0 30px 60px -36px rgba(3, 26, 23, .45); }
.ah-panel.ping { animation: ah-ping 1.5s ease-out; }
@keyframes ah-ping {
  0% { box-shadow: 0 0 0 1px var(--hair), 0 0 0 0 color-mix(in srgb, var(--lime) 70%, transparent), 0 30px 60px -36px rgba(3, 26, 23, .45); }
  100% { box-shadow: 0 0 0 1px var(--hair), 0 0 0 18px color-mix(in srgb, var(--lime) 0%, transparent), 0 30px 60px -36px rgba(3, 26, 23, .45); }
}
@media (prefers-reduced-motion: reduce) { .ah-panel.ping { animation: none; outline: 2px solid var(--lime); outline-offset: 3px; } }
.ah-p-h b { font: 600 21px/1.2 var(--display); letter-spacing: -0.03em; }
.ah-p-lead { margin: 10px 0 18px; color: var(--text-2); font-size: 14px; line-height: 1.5; }
.ah-wl { display: grid; gap: 8px; }
.ah-w { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; gap: 12px; width: 100%; min-height: 58px; padding: 10px 14px 10px 12px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface-2); color: var(--text); font: inherit; text-align: left; cursor: pointer; transition: border-color .2s, background-color .2s; }
.ah-w:hover:not(:disabled) { border-color: var(--border-strong); }
.ah-w.first { border-color: transparent; background: var(--deep); color: #f3f7ee; }
.ah-w.first:hover:not(:disabled) { background: #163a32; }
.ah-w img, .ah-w-ico { width: 32px; height: 32px; border-radius: 9px; }
.ah-w-ico { display: grid; place-items: center; background: var(--surface); color: var(--brand); }
.ah-w-t { display: grid; min-width: 0; line-height: 1.25; }
.ah-w-t b { font: 600 15px var(--font); letter-spacing: -0.01em; }
.ah-w-t small { color: var(--text-3); font-size: 12.5px; }
.ah-w.first .ah-w-t small { color: rgba(232, 246, 236, .62); }
.ah-w > :deep(.icon) { width: 17px; height: 17px; color: var(--text-3); }
.ah-w.first > :deep(.icon) { color: var(--lime); }
.ah-w:disabled { cursor: progress; opacity: .75; }
.ah-none { display: grid; gap: 4px; padding: 14px 16px; border-radius: 16px; background: var(--warn-soft); color: var(--text); font-size: 13.5px; line-height: 1.45; }
.ah-none b { font-size: 14.5px; }
.ah-msg { margin: 12px 0 0; color: var(--bad); font-size: 13.5px; }
.ah-p-f { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); color: var(--text-3); font-size: 12.5px; }
.ah-p-f a { color: var(--brand); font-weight: 600; font-size: 13px; }
.ah-me { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; }
.ah-av { width: 44px; height: 44px; border-radius: 50%; box-shadow: 0 0 0 3px var(--leaf-soft); }
.ah-me-t { display: grid; line-height: 1.2; }
.ah-me-t small { color: var(--leaf-ink); font-size: 12.5px; font-weight: 600; }
.ah-me-t b { font-size: 17px; font-weight: 600; color: var(--text); }
.ah-copy { display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--border); border-radius: 11px; background: none; color: var(--text-2); cursor: pointer; }
.ah-copy:hover { border-color: var(--border-strong); color: var(--text); }
.ah-copy :deep(.icon) { width: 16px; height: 16px; }
.ah-kv { display: grid; margin: 16px 0 0; border-top: 1px solid var(--border); }
.ah-kv > div { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--border); }
.ah-kv dt { color: var(--text-3); font-size: 13px; }
.ah-kv dd { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-weight: 600; font-size: 14px; }
.ah-ok { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.ah-p-sub { margin: 16px 0 8px; color: var(--text-3); font-size: 12.5px; font-weight: 600; }
.ah-quick { display: flex; flex-wrap: wrap; gap: 6px; }
.ah-quick a { display: inline-flex; align-items: center; height: 34px; padding: 0 13px; border-radius: 999px; border: 1px solid var(--border); color: var(--text); font-size: 13.5px; font-weight: 600; transition: background-color .2s, border-color .2s, color .2s; }
.ah-quick a:hover, .ah-quick a:focus-visible { background: var(--chip-on); border-color: var(--chip-on); color: var(--chip-on-fg); }

/* Section heads */
.ah-h { max-width: 680px; }
.ah-h h2 { margin: 0; color: var(--text); font: 500 clamp(32px, 4.2vw, 52px)/1.04 var(--display); letter-spacing: -0.045em; }
.ah-h p { margin: 14px 0 0; color: var(--text-2); font-size: 16.5px; line-height: 1.55; }
.ah-pill { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 18px; color: var(--text-3); font: 600 12px/1.4 var(--font); letter-spacing: .16em; text-transform: uppercase; }
.ah-pill:not(:has(.ah-led))::before { content: ""; width: 24px; height: 1px; background: currentColor; opacity: .6; }
.ah-led { width: 7px; height: 7px; border-radius: 50%; background: var(--leaf); box-shadow: 0 0 0 4px var(--leaf-soft); }

/* The apps: one index, hairline rows, the chain's own figures. */
.ah-apps { padding-top: 132px; }
.ah-ih { display: flex; justify-content: space-between; align-items: flex-end; gap: 32px; }
.ah-live { display: inline-flex; align-items: center; gap: 9px; flex: none; padding-bottom: 6px; color: var(--text-3); font: 500 13px var(--mono); letter-spacing: -0.01em; }
.ah-live i { width: 7px; height: 7px; border-radius: 50%; background: var(--leaf); box-shadow: 0 0 0 4px var(--leaf-soft); }
.ah-index { margin-top: 48px; border-top: 1px solid var(--text); }
.ah-row {
  display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) 340px; align-items: center; gap: 32px; width: 100%;
  padding: 30px 4px; border: 0; border-bottom: 1px solid var(--border); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer;
  transition: background-color .25s ease;
}
.ah-row:hover, .ah-row:focus-visible { background: linear-gradient(90deg, transparent, var(--surface-2) 12%, var(--surface-2) 88%, transparent); }
.r-main { display: grid; gap: 6px; min-width: 0; }
.r-main b { font: 500 26px/1.1 var(--display); letter-spacing: -0.035em; transition: color .2s; }
.ah-row:hover .r-main b { color: var(--brand); }
.r-main > span { max-width: 40ch; color: var(--text-2); font-size: 14.5px; line-height: 1.5; }
.r-fig { display: grid; gap: 8px; min-width: 0; }
.r-big { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.r-big b { font: 500 30px/1 var(--display); letter-spacing: -0.04em; }
.r-big small { color: var(--text-3); font-size: 13px; }
.r-line { display: flex; flex-wrap: wrap; gap: 2px 18px; color: var(--text-2); font: 400 12.5px/1.6 var(--mono); letter-spacing: -0.02em; }
.r-line > span { white-space: nowrap; }
.r-end { display: flex; justify-content: space-between; align-items: center; gap: 16px; min-width: 0; }
.ah-st { display: inline-flex; align-items: center; gap: 8px; color: var(--text-2); font-size: 13.5px; font-weight: 600; }
.ah-st::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--text-3); }
.ah-st.ok::before { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.ah-st.soon::before { background: #e0a21b; box-shadow: 0 0 0 3px rgba(224, 162, 27, .18); }
.ah-go { display: inline-flex; align-items: center; justify-content: flex-end; gap: 7px; color: var(--brand); font-size: 14px; font-weight: 600; white-space: nowrap; }
.ah-go :deep(.icon) { width: 15px; height: 15px; transition: transform .2s; }
.ah-row:hover .ah-go :deep(.icon) { transform: translateX(3px); }
.ah-more { margin-top: 56px; border-top-color: var(--border-strong); }
.ah-more-h { margin: 0; padding: 16px 4px 0; color: var(--text-3); font: 600 12px/1.4 var(--font); letter-spacing: .16em; text-transform: uppercase; }
.ah-row.tool { grid-template-columns: minmax(0, 1fr) 150px; padding-block: 22px; }
.ah-row.tool .r-main { grid-template-columns: minmax(0, 260px) minmax(0, 1fr); align-items: baseline; gap: 32px; }
.ah-row.tool .r-main b { font-size: 20px; }

/* Studio: the templates as a short list, the build behind them, and what was made. */
.ah-studio { padding-top: 140px; }
.ah-studio-card { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr); gap: 72px; padding: 56px; border-radius: 36px; background: var(--bg); box-shadow: 0 0 0 1px var(--hair) inset; }
.ah-studio-t h2 { margin: 0; color: var(--text); font: 500 clamp(32px, 3.8vw, 48px)/1.04 var(--display); letter-spacing: -0.045em; }
.ah-studio-t > p { margin: 18px 0 0; max-width: 44ch; color: var(--text-2); font-size: 16px; line-height: 1.6; }
.ah-studio-b { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 30px; }
.ah-studio-b .k-btn :deep(.icon) { width: 17px; height: 17px; }
.ah-col-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin: 0; padding-bottom: 12px; border-bottom: 1px solid var(--text); color: var(--text-3); font: 600 12px/1.4 var(--font); letter-spacing: .16em; text-transform: uppercase; }
.ah-col-h b { color: var(--text); font: 500 22px/1 var(--display); letter-spacing: -0.03em; }
.ah-kinds { display: grid; }
.ah-kind { display: grid; grid-template-columns: minmax(0, 1fr) auto 16px; align-items: center; gap: 18px; width: 100%; padding: 18px 2px; border: 0; border-bottom: 1px solid var(--border); background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.k-t { display: grid; gap: 3px; min-width: 0; }
.k-t b { font: 600 17px var(--display); letter-spacing: -0.02em; transition: color .2s; }
.k-t span { color: var(--text-2); font-size: 14px; }
.k-std { color: var(--text-3); font: 400 12.5px var(--mono); font-style: normal; letter-spacing: -0.02em; }
.ah-kind > :deep(.icon) { width: 16px; height: 16px; color: var(--text-3); transition: transform .2s, color .2s; }
.ah-kind:hover .k-t b { color: var(--brand); }
.ah-kind:hover > :deep(.icon) { color: var(--brand); transform: translateX(3px); }
.ah-build { margin: 16px 0 0; color: var(--text-3); font: 400 12.5px/1.6 var(--mono); letter-spacing: -0.02em; }
.ah-made { margin-top: 44px; }
.ah-made-list { display: grid; }
.ah-made-row { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto auto; align-items: center; gap: 14px; padding: 12px 2px; border-bottom: 1px solid var(--border); color: var(--text); text-decoration: none; }
.ah-made-row:hover b { color: var(--brand); }
.m-pic { width: 32px; height: 32px; overflow: hidden; border-radius: 50%; }
.m-pic.nft, .m-pic.vesting { border-radius: 9px; }
.m-pic img { width: 100%; height: 100%; object-fit: cover; }
.ah-made-row b { overflow: hidden; font-size: 15px; text-overflow: ellipsis; white-space: nowrap; }
.ah-made-row small { color: var(--text-3); font-size: 13px; }
.ah-made-row .mono { color: var(--text-3); }
.ah-made-empty { margin: 0; padding: 18px 2px; border-bottom: 1px solid var(--border); color: var(--text-2); font-size: 14.5px; }

/* Dark: how signing works */
.ah-dark { position: relative; isolation: isolate; overflow: hidden; margin-top: 140px; padding-block: 112px 96px; background: linear-gradient(180deg, var(--stage-1), var(--stage-2)); color: #f3f7ee; }
@supports (background: linear-gradient(in oklab, red, blue)) { .ah-dark { background: linear-gradient(180deg in oklab, var(--stage-1), var(--stage-2)); } }
/* fine grain, as on the other dark bands: a dark ramp this tall would otherwise show steps */
.ah-dark::before { content: ""; position: absolute; inset: 0; z-index: -1; background: var(--grain); opacity: .07; mix-blend-mode: soft-light; pointer-events: none; }
.ah-dark-h { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); align-items: end; gap: 56px; }
.ah-dark-h h2 { margin: 0; color: #f3f7ee; font: 500 clamp(34px, 4.6vw, 60px)/1.02 var(--display); letter-spacing: -0.048em; }
.ah-dark .hl { color: rgba(232, 246, 236, .5); }
.ah-dark-h p { max-width: 36ch; margin: 0 0 6px; color: rgba(232, 246, 236, .66); font-size: 16.5px; line-height: 1.55; }
.ah-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 40px; margin: 72px 0 0; padding: 0; list-style: none; }
.ah-steps li { display: grid; align-content: start; gap: 10px; padding-top: 22px; border-top: 1px solid rgba(232, 246, 236, .22); }
.ah-steps b { font: 500 24px var(--display); letter-spacing: -0.03em; }
.ah-steps p { max-width: 32ch; margin: 0; color: rgba(232, 246, 236, .66); font-size: 14.5px; line-height: 1.55; }
.ah-facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 80px 0 0; border-top: 1px solid rgba(232, 246, 236, .1); }
.ah-facts > div { padding: 22px 4px 0; }
.ah-facts > div + div { padding-left: 24px; border-left: 1px solid rgba(232, 246, 236, .1); }
.ah-facts dt { color: rgba(232, 246, 236, .55); font-size: 13px; }
.ah-facts dd { margin: 6px 0 0; color: #f3f7ee; font: 500 30px var(--display); letter-spacing: -0.04em; }

/* Checkable facts and where to learn: editorial rows of three, each a link. */
.ah-sec { padding-top: 140px; }
.ah-facts3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 44px; border-top: 1px solid var(--text); }
.ah-f { display: flex; flex-direction: column; gap: 10px; padding: 28px 32px 8px 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.ah-facts3 .ah-f + .ah-f { padding-left: 32px; border-left: 1px solid var(--border); }
.ah-f b { font: 500 22px/1.2 var(--display); letter-spacing: -0.03em; transition: color .2s; }
.ah-f:hover { color: var(--text); }
.ah-f:hover b { color: var(--brand); }
.ah-f p { max-width: 34ch; margin: 0; color: var(--text-2); font-size: 14.5px; line-height: 1.55; }
.ah-f-go { margin-top: 8px; color: var(--brand); font-size: 13.5px; font-weight: 600; }

/* Where to learn: the heading on the left, three ways in as a list on the right. */
.ah-learn { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 72px; align-items: start; }
.ah-ways { border-top: 1px solid var(--text); }
.ah-ways .ah-f { display: grid; grid-template-columns: minmax(0, 200px) minmax(0, 1fr) auto; align-items: baseline; gap: 24px; padding: 24px 2px; border: 0; border-bottom: 1px solid var(--border); }
.ah-ways .ah-f b { font-size: 20px; }
.ah-ways .ah-f p { max-width: none; }
.ah-ways .ah-f-go { margin: 0; white-space: nowrap; }

/* First-visit tour offer */
.ah-offer { position: fixed; left: max(20px, env(safe-area-inset-left, 0px)); bottom: calc(20px + env(safe-area-inset-bottom, 0px)); z-index: 60; display: flex; align-items: center; gap: 14px; max-width: min(420px, calc(100vw - 40px)); padding: 12px 12px 12px 18px; border-radius: 18px; background: var(--surface); box-shadow: 0 0 0 1px var(--hair), 0 26px 50px -24px rgba(3, 26, 23, .55); animation: ah-rise .45s cubic-bezier(.2, .7, .2, 1); }
@keyframes ah-rise { from { opacity: 0; transform: translateY(16px); } }
.ah-offer-t { display: grid; min-width: 0; line-height: 1.3; }
.ah-offer-t b { font-size: 14.5px; }
.ah-offer-t small { color: var(--text-3); font-size: 12.5px; }
.ah-offer .k-btn.sm { height: 38px; padding: 0 16px; font-size: 14px; }
.ah-offer-x { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: 0; border-radius: 10px; background: none; color: var(--text-3); cursor: pointer; }
.ah-offer-x:hover { background: var(--surface-2); color: var(--text); }
.ah-offer-x :deep(.icon) { width: 16px; height: 16px; }

/* Close */
.ah-end { margin-top: 140px; padding-block: 110px; text-align: center; }
.ah-end h2 { margin: 0; color: var(--text); font: 500 clamp(40px, 6vw, 80px)/1 var(--display); letter-spacing: -0.05em; }
.ah-end p { margin: 18px auto 0; max-width: 32em; color: var(--text-2); font-size: 17px; }
.ah-end-b { display: flex; justify-content: center; flex-wrap: wrap; gap: 10px; margin-top: 32px; }

/* Shared buttons */
.k-btn { display: inline-flex; align-items: center; justify-content: center; gap: 9px; height: 50px; padding: 0 22px; border-radius: 999px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 600 15px var(--font); letter-spacing: -0.01em; cursor: pointer; transition: background-color .2s, color .2s, border-color .2s; }
.k-btn:hover { color: var(--text); border-color: var(--text-3); }
.k-btn.ink { border-color: transparent; background: var(--ink-btn); color: var(--ink-btn-fg); }
.k-btn.ink:hover { background: var(--lime); color: var(--lime-ink); }
.k-btn.wide { width: 100%; }
.k-btn :deep(.icon) { width: 18px; height: 18px; }
.k-btn:disabled { opacity: .55; cursor: not-allowed; }
.k-link { padding: 0; border: 0; background: none; color: var(--brand); font: 600 13px var(--font); cursor: pointer; }
.k-link:hover { text-decoration: underline; }
.k-link.warn { color: var(--warn); }

@media (max-width: 1180px) {
  .ah-hero-grid { grid-template-columns: minmax(0, 1fr) 340px; gap: 40px; }
  .ah-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 190px; }
  .r-end { flex-direction: column; align-items: flex-start; gap: 10px; }
  .ah-studio-card { gap: 48px; padding: 44px; }
}
@media (max-width: 979px) {
  .ah-hero { padding-top: calc(var(--nav-h) + 44px); padding-bottom: 40px; }
  .ah-hero-grid { grid-template-columns: minmax(0, 1fr); gap: 40px; }
  .ah-panel { max-width: 560px; }
  .ah-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); row-gap: 18px; }
  .ah-row > .r-end { grid-column: 1 / -1; flex-direction: row; justify-content: space-between; align-items: center; }
  .ah-row.tool .r-main { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .ah-studio-card { grid-template-columns: minmax(0, 1fr); padding: 34px; }
  .ah-dark-h { grid-template-columns: minmax(0, 1fr); gap: 18px; }
  .ah-facts3, .ah-learn { grid-template-columns: minmax(0, 1fr); }
  .ah-learn { gap: 36px; }
  .ah-ways .ah-f { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .ah-facts3 .ah-f, .ah-facts3 .ah-f + .ah-f { padding: 24px 0 18px; border-left: 0; }
  .ah-facts3 .ah-f + .ah-f { border-top: 1px solid var(--border); }
}
@media (max-width: 720px) {
  .ah { --ah-r: 28px; }
  .ah-hero { padding-top: calc(var(--nav-h) + 28px); }
  /* the text runs the full width on a phone: the field stays softer and starts lower */
  .ah-field {
    opacity: .6;
    --ah-fade-y: linear-gradient(180deg, rgba(0, 0, 0, 0) 22%, rgba(0, 0, 0, .074) 30%, rgba(0, 0, 0, .259) 38%, rgba(0, 0, 0, .5) 46%, rgba(0, 0, 0, .741) 54%, rgba(0, 0, 0, .926) 62%, #000 70%);
    -webkit-mask-image: var(--ah-fade-y); -webkit-mask-composite: source-over;
    mask-image: var(--ah-fade-y); mask-composite: add;
  }
  .ah-hero h1 { margin-top: 18px; letter-spacing: -0.045em; }
  .br-wide { display: none; }
  .ah-trust { font-size: 14.5px; line-height: 1.6; }
  .ah-panel { padding: 20px; border-radius: 22px; }
  .ah-apps, .ah-studio, .ah-sec { padding-top: 96px; }
  .ah-ih { flex-direction: column; align-items: flex-start; gap: 18px; }
  .ah-index { margin-top: 32px; }
  .ah-row { grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 24px 0; }
  .r-main b { font-size: 23px; }
  .r-big b { font-size: 26px; }
  .ah-row.tool { grid-template-columns: minmax(0, 1fr); }
  .ah-row.tool > .ah-go { justify-content: flex-start; }
  .ah-studio-card { padding: 26px 20px; border-radius: 28px; gap: 40px; }
  .ah-kind { grid-template-columns: minmax(0, 1fr) auto; }
  .ah-kind > :deep(.icon) { display: none; }
  .ah-made-row { grid-template-columns: 32px minmax(0, 1fr) auto; }
  .ah-made-row .mono { display: none; }
  .ah-dark { margin-top: 96px; padding-block: 72px 64px; }
  .ah-steps { grid-template-columns: minmax(0, 1fr); gap: 28px; margin-top: 44px; }
  .ah-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 48px; }
  .ah-facts > div { padding: 18px 0; }
  .ah-facts > div + div { padding-left: 0; border-left: 0; }
  .ah-facts > div:nth-child(even) { padding-left: 18px; border-left: 1px solid rgba(232, 246, 236, .1); }
  .ah-facts > div:nth-child(n+3) { border-top: 1px solid rgba(232, 246, 236, .1); }
  .ah-facts dd { font-size: 24px; }
  .ah-offer { left: 12px; right: 12px; max-width: none; }
  .ah-end { margin-top: 96px; padding-block: 72px; }
}
@media (prefers-reduced-motion: reduce) {
  .ah-row, .ah-w, .k-btn, .ah-textlink :deep(.icon), .ah-go :deep(.icon), .ah-kind > :deep(.icon) { transition: none; }
  .ah-offer { animation: none; }
}
</style>
