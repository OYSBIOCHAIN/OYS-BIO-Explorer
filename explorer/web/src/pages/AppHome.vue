<script setup>
// Home of the app host (app.oys.bio) and its front door: the apps open once a wallet is connected.
// In the look of oys.bio/buy since 13 December 2026: one desk with the ivory connect panel (and how signing works) on the
// left, the apps in two windows with their figures read from the chain, and the wallet tools under them. Then OysBio
// Studio, the checkable facts behind the programs, and where to learn. No illustrations: every number here is real.
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PenLine from '../components/PenLine.vue';
import { api } from '../lib/api.js';
import { store, chainName, isTestnet, sym, copy, toast, onBlock } from '../lib/store.js';
import { v2, offeredV2, leavingV2 } from '../lib/private-v2.js';
import { explorerHref } from '../lib/net.js';
import { group, short, avatarStyle, units } from '../lib/format.js';
import { wallet, wallets, hasWallet, addOrSwitch, walletError, rpcCall } from '../lib/wallet.js';
import { connectAndGo, leave, safeNext } from '../lib/appgate.js';
import { startTour, tourSeen, markSeen } from '../lib/tour.js';
import TEAM from '../lib/team.json';

const route = useRoute();
const router = useRouter();

const APPS = [
  { key: 'trade', to: '/trade', title: 'Trade', text: 'A live chart and the latest trades' },
  { key: 'swap', to: '/swap', title: 'Swap', text: 'Any token for any other, by the best route' },
  { key: 'liquidity', to: '/liquidity', title: 'Liquidity', text: 'Earn the fee on every swap of a pool' },
  { key: 'market', to: '/market', title: 'Market', text: 'NFTs, kept by the seller until sold' },
  { key: 'bridge', to: '/bridge', title: 'Bridge', text: isTestnet() ? 'Between Sepolia and this testnet' : 'Base, Ethereum, Solana, TRON and more' },
  { key: 'earn', to: '/earn', title: 'Stake & earn', text: 'Rewards counted every second' },
  { key: 'mining', to: '/mining', title: 'Mining', text: 'In the browser, on any device' },
  { key: 'multisig', to: '/multisig', title: 'Multisig', text: 'Safe wallets: several owners approve before coins move.' },
  { key: 'multisend', to: '/multisend', title: 'Multi-Send', text: 'Pay many addresses at once, from a list or a CSV file.' },
  { key: 'staking', to: '/staking', title: 'Validator staking', text: 'Bond OYS and run a validator' },
];
const pick = (...keys) => keys.map((k) => APPS.find((a) => a.key === k));
const GROUPS = [
  { title: 'Exchange', apps: pick('trade', 'swap', 'liquidity', 'market', 'bridge') },
  { title: 'Earn', note: 'Rates are targets, not promises', apps: pick('earn', 'mining', 'staking') },
];
const TOOL_APPS = pick('multisig', 'multisend');
const toolCols = computed(() => ((TOOL_APPS.length + moreTools.value.length) % 4 ? 3 : 4));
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
    { key: 'portfolio', to: '/portfolio', title: 'Portfolio', text: 'What you hold on OysBio Chain and six other chains, valued in your currency.' },
  ]),
  { key: 'revoke', to: '/revoke', title: 'Token approvals', text: 'See which contracts may spend your tokens, and revoke them.' },
  { key: 'supply', to: '/supply', title: 'Supply & unlocks', text: 'Where the supply is today and when each allocation unlocks.' },
  { key: 'create', to: '/create', title: 'Create', text: 'Tokens, meme coins, NFT collections and token locks, without code.' },
  ...(isTestnet() ? [
    { key: 'faucet', to: '/faucet', title: 'Testnet faucet', text: 'Free test coins to try the apps and to build.' },
    v2.open ? { key: 'private', to: '/shielded', title: 'Private transfers', text: 'Pay from a private balance with a proof made on your device.' }
      : { key: 'private', to: '/private', title: 'Send privately', text: 'To one wallet or many, without a transaction and without a gas fee. Testnet only.' },
    { key: 'private-pool', to: '/private/pool', title: 'Private swap and bridge', text: 'Send, swap and bridge from a balance in the privacy pool. Testnet only.' },
    { key: 'privacy', to: '/privacy', title: 'Privacy pool', text: 'Pool deposits in detail and reports for an auditor. Testnet only.' },
  ] : offeredV2.value ? [
    { key: 'private', to: '/shielded', title: 'Private transfers', text: 'An optional trial: pay from a private balance with a proof made on your device.' },
  ] : leavingV2.value ? [
    { key: 'private', to: '/shielded', title: 'Private transfers: withdraw', text: 'The trial is over. Take your private balance back to the chain.' },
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
    : e.paused && Number(e.totalStaked) === 0 ? { text: isTestnet() ? 'Opens after its audit' : 'Starts at the listing', tone: 'soon' } : e.paused ? { text: 'New stakes paused', tone: 'soon' } : { text: 'Open', tone: 'ok' };
  out.mining = !m ? { text: m === false ? 'Status unavailable' : 'Checking…' } : !m.enabled ? { text: m.reason || 'Not available' }
    : m.notStarted ? { text: `Starts ${dateOf(m.startEstimate || Date.now() + m.startsInSeconds * 1000)}`, tone: 'soon' } : m.paused ? { text: 'Paused', tone: 'soon' } : { text: 'Live', tone: 'ok' };
  out.staking = !s ? { text: s === false ? 'Status unavailable' : 'Checking…' } : !s.enabled ? { text: s.reason || 'Not available' }
    : s.paused ? { text: 'Opens after its audit', tone: 'soon' } : { text: `${s.totals.active} of ${s.params.maxValidators} slots taken`, tone: s.totals.active >= s.params.maxValidators ? 'soon' : 'ok' };
  return out;
});

// Mainnet (tokenomics v3): not the five plans of the paused contract but one rate in the release contract, as on /earn
const earnPlanned = computed(() => !!info.value.earn && info.value.earn.enabled && info.value.earn.paused && !isTestnet() && Number(info.value.earn.totalStaked) === 0);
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
    trade: sw && sw.oysUsd ? { big: `${sw.oysUsd.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symOf(stableSym)}`, unit: `per ${S.value}`, line: [`${sw.pairs.length} markets`] } : { big: '', unit: '', line: sw ? [sw.pairs.length ? `${sw.pairs.length} markets` : 'no pool yet'] : [] },
    swap: { big: '0.30%', unit: 'pool fee', line: ['up to 3 pools per route'] },
    liquidity: sw && !sw.pairs.length ? { big: `${sw.lpFeeBps / 100}%`, unit: 'of each swap to the pool', line: ['no pool yet'] } : sw ? { big: isTestnet() ? `${usd(tvl)} tUSD` : `$${usd(tvl)}`, unit: 'in the pools', line: [`${sw.pairs.length} pools`] } : { big: '', unit: '', line: [] },
    market: mk && !mk.listings.length ? { big: `${mk.feeBps / 100}%`, unit: 'market fee', line: ['nothing for sale yet'] } : mk ? { big: String(mk.listings.length), unit: 'NFTs for sale', line: [`${mk.feeBps / 100}% market fee`, `royalty up to ${mk.maxRoyaltyBps / 100}%`] } : { big: '', unit: '', line: [] },
    bridge: info.value.bridge && info.value.bridge.enabled
      ? { big: info.value.bridge.routes[0].remoteSymbol, unit: `from ${info.value.bridge.remote.name}`, line: ['test funds only'] }
      : { big: '', unit: '', line: info.value.xchain && info.value.xchain.enabled ? ['not into OysBio Chain yet'] : [] },
    earn: earnPlanned.value ? { big: '7%', unit: 'a year', line: ['one rate for everybody'] } : { big: span(plans.value.map((p) => p.aprBps)), unit: 'a year', line: plans.value.length > 1 ? [`${plans.value.length} plans, ${shortTerm(plans.value[0].lockDays).toLowerCase()} to ${shortTerm(plans.value[plans.value.length - 1].lockDays)}`] : [] },
    mining: m
      ? { big: `${group(Number(m.freeDailyCap))} ${S.value}`, unit: 'a day free, per address', line: [`${m.baseReward} ${S.value} a solution`] }
      : { big: '', unit: '', line: [] },
    multisig: { big: '', unit: '', line: ['Safe 1.4.1', 'owners and threshold you choose'] },
    multisend: { big: '', unit: '', line: [`${S.value} or any token`, 'a list or a CSV file'] },
    staking: s
      ? { big: span(s.terms.map((t) => t.aprBps)), unit: 'a year', line: [`bond ${group(Number(s.minStake))} ${S.value}`] }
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

// The ledger field behind the desk (lib/field3d.js), as on the explorer's home page; a ring of light per block.
const fieldEl = ref(null);
const fieldOn = ref(false);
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
    if (fieldEl.value) field = createField(fieldEl.value, { variant: 'forest', origin: [0, -10], look: { fog: '#041a18', base: '#082d29', top: '#17594f', fogDensity: 0.02 } });
    if (field) setTimeout(() => { fieldOn.value = true; }, 400);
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
    <section class="hx">
      <div ref="fieldEl" class="hx-field" :class="{ on: fieldOn }" aria-hidden="true"></div>
      <div class="wrap hx-lead" data-tour="hero">
        <p class="n-chip ah-kick" :class="{ test: isTestnet() }"><i />{{ isTestnet() ? 'Test coins, no value' : 'Mainnet' }}<em v-if="store.stats">Chain ID {{ store.stats.network.chainId }}</em></p>
        <h1>Trade, swap and create <em>from your own wallet.</em></h1>
        <p class="hx-intro">You hold the keys and sign every action. The rates, limits and dates on this page are read from the contracts; planned ones are marked.</p>
      </div>

      <div class="wrap desk ah-desk">
        <div class="ah-main">
          <!-- The front door: the one light object of the page is the thing people come here to do. -->
          <aside ref="panelEl" class="iv ah-door" :class="{ on: !!acct }" data-test="gate" data-tour="gate" aria-live="polite">
            <template v-if="!acct">
              <h2>{{ nextApp ? `Connect to open ${nextApp.title}` : 'Connect a wallet' }}</h2>
              <p class="ah-lead">The apps open with your wallet. Connecting shares your address with this page. It signs nothing and costs no fee.</p>
              <div v-if="wallets.length" class="ah-wl">
                <button v-for="(w, i) in wallets" :key="w.uuid" type="button" class="ah-w" :class="{ first: i === 0 }" :disabled="busy" data-test="wallet-option" @click="doConnect(w.uuid)">
                  <img v-if="w.icon" :src="w.icon" alt="" width="34" height="34" /><span v-else class="ah-w-ico"><Icon name="wallet" /></span>
                  <span class="ah-w-t"><b>{{ w.name }}</b><small>{{ busy ? 'Check your wallet…' : w.rdns === 'bio.oys.wallet' ? 'Recommended' : 'Detected in this browser' }}</small></span>
                  <Icon name="arrowRight" />
                </button>
              </div>
              <button v-else-if="hasWallet()" type="button" class="btn primary ah-big" :disabled="busy" data-test="connect" @click="doConnect()">{{ busy ? 'Check your wallet…' : 'Connect wallet' }}</button>
              <div v-else class="ah-none" data-test="no-wallet">
                <b>No browser wallet found</b>
                <span>Install a wallet such as MetaMask, then reload this page. On a phone, open app.oys.bio in your wallet app's browser.</span>
              </div>
              <p v-if="msg" class="ah-msg" data-test="gate-msg">{{ msg }}</p>
              <button type="button" class="ah-tl" @click="addNet">Add {{ chainName() }} to your wallet</button>
            </template>
            <template v-else>
              <div class="ah-me">
                <span class="ah-av" :style="avatarStyle(acct)" aria-hidden="true"></span>
                <span class="ah-me-t"><small>Connected</small><b data-test="gate-account">{{ short(acct, 6, 4) }}</b></span>
                <button type="button" class="ah-copy" title="Copy address" aria-label="Copy address" @click="copy(acct)"><Icon name="copy" /></button>
              </div>
              <p class="ah-bal"><small>Balance</small><b>{{ balanceText }}<em>{{ S }}</em></b></p>
              <dl class="ah-kv">
                <div>
                  <dt>Network</dt>
                  <dd v-if="chainOk === false"><button type="button" class="ah-tl warn" @click="switchNet">Switch to {{ chainName() }}</button></dd>
                  <dd v-else>{{ chainName() }}</dd>
                </div>
                <div><dt>Latest block</dt><dd class="num">{{ store.liveBlock != null ? group(store.liveBlock) : '…' }}</dd></div>
              </dl>
              <div class="ah-do">
                <RouterLink v-if="isTestnet()" class="btn primary ah-big" to="/faucet" data-test="quick-faucet">Get test coins</RouterLink>
                <RouterLink v-else class="btn primary ah-big" to="/portfolio" data-test="quick-portfolio">Open Portfolio</RouterLink>
                <RouterLink class="btn ah-big" to="/create" data-test="quick-create">Create a token</RouterLink>
              </div>
              <p class="ah-links">
                <a class="ah-tl" :href="explorerHref(`/address/${acct}`)">View on the explorer</a>
                <button type="button" class="ah-tl" data-test="disconnect" @click="doLeave">Disconnect</button>
              </p>
            </template>

            <PenLine v-if="!acct" />
            <!-- How signing works, next to the button that starts it. -->
            <dl class="ah-how">
              <div><dt>Connect</dt><dd>Your wallet shares its address. No signature, no fee.</dd></div>
              <div><dt>Review</dt><dd>The app shows the amount, the contract and the network fee.</dd></div>
              <div><dt>Sign</dt><dd>Your wallet asks you. The transaction is on the explorer within seconds.</dd></div>
            </dl>
          </aside>

          <!-- The apps, each with its figures as the chain reports them. -->
          <div id="apps" class="ah-apps" data-tour="apps">
            <section v-for="(g, n) in GROUPS" :key="g.title" class="card" :class="{ test: isTestnet() }" :aria-label="g.title">
              <div class="card-h"><h2>{{ g.title }}</h2><span v-if="n === 0" class="on-air"><i />{{ store.liveBlock != null ? `Block ${group(store.liveBlock)}` : 'Reading the chain' }}</span><span v-else class="tag-r">{{ g.note }}</span></div>
              <button v-for="a in g.apps" :key="a.key" type="button" class="ah-row" :data-test="`app-${a.key}`"
                :aria-label="`${a.title}. ${status[a.key].text}. ${acct ? 'Open' : 'Connect a wallet to open'}.`" @click="openApp(a)">
                <span class="r-main"><b>{{ a.title }}</b><span>{{ a.text }}</span></span>
                <span class="r-fig">
                  <span v-if="facts[a.key].big" class="r-big"><b>{{ facts[a.key].big }}</b><small>{{ facts[a.key].unit }}</small></span>
                  <span v-if="facts[a.key].line.length" class="r-line"><span v-for="(x, i) in facts[a.key].line" :key="i">{{ x }}</span></span>
                </span>
                <small class="ah-st" :class="status[a.key].tone" data-test="status">{{ status[a.key].text }}</small>
                <Icon name="arrowRight" />
              </button>
            </section>
          </div>
        </div>

        <!-- Wallet tools: the two apps that move coins for a group, then everything that came over from the explorer. -->
        <section class="card" aria-label="Wallet tools">
          <div class="card-h"><h2>Wallet tools</h2><span class="tag-r">{{ acct ? 'Open with your wallet' : 'Connect to open' }}</span></div>
          <div class="ah-tools" :style="{ '--n': toolCols }">
            <button v-for="a in TOOL_APPS" :key="a.key" type="button" :data-test="`app-${a.key}`" :aria-label="`${a.title}. ${status[a.key].text}. ${acct ? 'Open' : 'Connect a wallet to open'}.`" @click="openApp(a)">
              <b>{{ a.title }}</b><span>{{ a.text }}</span><small class="ah-st" :class="status[a.key].tone" data-test="status">{{ status[a.key].text }}</small>
            </button>
            <button v-for="t in moreTools" :key="t.key" type="button" :data-test="`tool-${t.key}`" :aria-label="`${t.title}. ${acct ? 'Open' : 'Connect a wallet to open'}.`" @click="openApp(t)">
              <b>{{ t.title }}</b><span>{{ t.text }}</span>
            </button>
          </div>
        </section>
      </div>
    </section>

    <!-- OysBio Studio: the templates and what people made with them. -->
    <section id="studio" class="wrap n-sec" data-tour="studio">
      <div class="ah-sh">
        <div class="n-sec-h"><p>OysBio Studio</p><h2>Make your own token <em>or NFT collection.</em></h2></div>
        <div class="ah-sh-r">
          <p>No code. Pick a template, fill in a short form and confirm in your wallet. The contract is yours from the first block and its source is verified on the explorer within seconds.</p>
          <div>
            <button type="button" class="btn primary ah-big" data-test="studio-open" @click="openApp({ to: '/create' })">{{ acct ? 'Open Create' : 'Connect to create' }}</button>
            <RouterLink class="btn ah-big" to="/docs/create">How it works</RouterLink>
          </div>
        </div>
      </div>
      <div class="n-sec-desk ah-studio" :class="{ one: !made.length }">
        <section class="card">
          <div class="card-h"><h2>Templates</h2><span class="tag-r">OpenZeppelin 5.4.0<template v-if="compiler"> · solc {{ compiler }}</template></span></div>
          <div class="ah-kinds">
            <button v-for="k in KINDS" :key="k.key" type="button" class="ah-kind" :data-test="`studio-${k.key}`" @click="openApp({ to: `/create#${k.key}` })">
              <b>{{ k.title }}</b><span>{{ k.text }}</span><em>{{ k.std }}</em><Icon name="arrowRight" />
            </button>
          </div>
        </section>
        <section class="card ah-made">
          <div class="card-h"><h2>Made with Studio</h2><span v-if="studio && studio.count != null" class="tag-r"><b data-test="studio-count">{{ group(studio.count) }}</b> on {{ chainName() }}</span></div>
          <div v-if="made.length" class="ah-made-list">
            <a v-for="m in made" :key="m.address" class="ah-made-row" :href="explorerHref(m.template === 'vesting' ? `/address/${m.address}` : `/token/${m.address}`)">
              <span class="m-pic" :class="m.template" :style="m.image ? {} : avatarStyle(m.address)"><img v-if="m.image" :src="m.image" alt=""></span>
              <span class="m-t"><b>{{ m.name || 'Token lock' }}</b><small>{{ madeKind[m.template] || '' }}<template v-if="m.symbol"> · {{ m.symbol }}</template></small></span>
              <span class="mono">{{ short(m.address, 6, 4) }}</span>
            </a>
          </div>
          <p v-else class="ah-made-empty">None yet. The first token or collection on {{ chainName() }} could be yours.</p>
        </section>
      </div>
    </section>

    <!-- Checkable facts (about the mainnet programs). -->
    <section v-if="!isTestnet()" class="wrap n-sec">
      <div class="n-sec-h"><p>Checkable</p><h2>Every claim here <em>can be checked.</em></h2></div>
      <div class="n-sec-desk">
        <div class="card ah-facts">
          <a :href="explorerHref('/contracts')">
            <b>Verified source</b>
            <p>The Stake & earn, mining and validator staking contracts match their published source on the explorer.</p>
            <span>See the contracts</span>
          </a>
          <a :href="explorerHref('/governance')">
            <b>48-hour timelock</b>
            <p>Program settings change only through a public timelock that waits 48 hours. Proposals come from Safes signed by 3 of 4 owners.</p>
            <span>See governance</span>
          </a>
          <a href="https://oys.bio/security">
            <b>Every finding on the record</b>
            <p>The internal security review publishes each finding with its fix and its test.</p>
            <span>Read the review</span>
          </a>
        </div>
      </div>
    </section>

    <!-- Where to learn. -->
    <section class="wrap n-sec n-split ah-learn" data-tour="learn">
      <div class="n-sec-h">
        <p>Start here</p>
        <h2>New here? <em>Look around first.</em></h2>
        <div class="n-sec-i"><p>The tour and the docs open without a wallet. On the testnet you can try every app with free test coins before you sign anything real.</p></div>
      </div>
      <div class="card ah-ways">
        <button type="button" data-test="learn-tour" @click="takeTour"><b>Take the tour</b><span>One minute through this page: networks, connecting, the apps and Create.</span><Icon name="arrowRight" /></button>
        <RouterLink to="/docs" data-test="learn-docs"><b>Read the docs</b><span>Every feature step by step, from adding the network to minting 115 NFTs from a folder.</span><Icon name="arrowRight" /></RouterLink>
        <RouterLink v-if="hasTeam" to="/team"><b>Meet the team</b><span>The people who build and run OysBio Chain and its apps.</span><Icon name="arrowRight" /></RouterLink>
        <RouterLink v-else to="/docs/safety"><b>Stay safe</b><span>What you sign, why nobody from OysBio will ever ask for your recovery phrase, and how to spot fake tokens.</span><Icon name="arrowRight" /></RouterLink>
      </div>
    </section>

    <!-- First visit: offer the tour. -->
    <div v-if="offer" class="ah-offer" role="dialog" aria-label="Take a tour" data-test="tour-offer">
      <span class="ah-offer-t"><b>New to OysBio App?</b><small>A one-minute tour shows you around.</small></span>
      <button type="button" class="btn primary" data-test="tour-offer-start" @click="takeTour">Start</button>
      <button type="button" class="ah-offer-x" aria-label="Not now" data-test="tour-offer-close" @click="dismissOffer"><Icon name="x" /></button>
    </div>
  </div>
</template>

<style scoped>
/* The shared pieces (desk, windows, ivory panel, section heads) come from styles/night.css; this is what only this page has. */
.ah-desk { margin-top: 44px; }
.ah-main { display: grid; grid-template-columns: 396px minmax(0, 1fr); gap: 9px; }
.ah-big { justify-content: center; height: 54px; padding: 0 26px; font-size: 15px; }

/* the front door */
.ah-door { display: flex; flex-direction: column; padding: 30px 30px 26px; border-radius: 29px; }
.ah-door h2 { margin: 0; font: 500 32px/1.08 var(--display); letter-spacing: -.045em; text-wrap: balance; }
.ah-lead { margin: 14px 0 24px; font-size: 15px; line-height: 1.6; color: var(--t2); }
.ah-wl { display: grid; gap: 8px; }
.ah-w { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; align-items: center; gap: 14px; width: 100%; min-height: 66px; padding: 12px 18px 12px 16px; border: 1px solid var(--border-strong); border-radius: 20px; background: #fff; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s, border-color .2s; }
.ah-w:hover:not(:disabled) { border-color: var(--t1); }
.ah-w.first { border-color: transparent; background: #072e2b; color: #f3f7ee; }
.ah-w.first:hover:not(:disabled) { background: #0c5f5a; }
.ah-w:disabled { cursor: progress; opacity: .7; }
.ah-w img, .ah-w-ico { width: 34px; height: 34px; border-radius: 10px; }
.ah-w-ico { display: grid; place-items: center; background: rgba(12, 95, 90, .1); }
.ah-w.first .ah-w-ico { background: rgba(232, 246, 236, .12); }
.ah-w-ico :deep(.icon) { width: 17px; height: 17px; }
.ah-w-t { display: grid; gap: 2px; min-width: 0; line-height: 1.25; }
.ah-w-t b { font: 600 15.5px var(--font); letter-spacing: -.012em; }
.ah-w-t small { font-size: 12.5px; color: var(--t3); }
.ah-w.first .ah-w-t small { color: rgba(232, 246, 236, .66); }
.ah-w > :deep(.icon) { width: 17px; height: 17px; transition: transform .2s; }
.ah-w:hover > :deep(.icon) { transform: translateX(3px); }
.ah-none { display: grid; gap: 5px; padding: 18px 20px; border-radius: 20px; background: #f1f5eb; font-size: 14px; line-height: 1.55; color: var(--t2); }
.ah-none b { font-size: 15px; color: var(--t1); }
.ah-msg { margin: 14px 0 0; font-size: 14px; line-height: 1.5; color: var(--bad); }
.ah-tl { align-self: flex-start; padding: 0 0 2px; border: 0; border-bottom: 1px solid var(--link); background: none; color: var(--t1); font: 500 13.5px var(--font); cursor: pointer; transition: border-color .2s; }
.ah-tl:hover { border-bottom-color: var(--t1); }
.ah-tl.warn { color: var(--warn); }
.ah-door > .ah-tl { margin-top: 18px; }
.ah-door .ah-big { width: 100%; }
.ah-me { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 14px; }
.ah-av { width: 46px; height: 46px; border-radius: 50%; }
.ah-me-t { display: grid; gap: 3px; }
.ah-me-t small, .ah-bal small { font: 500 10.5px/1.5 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.ah-me-t b { font: 500 16px/1.2 var(--mono); letter-spacing: -.02em; }
.ah-copy { display: grid; place-items: center; width: 40px; height: 40px; border: 1px solid var(--border-strong); border-radius: 50%; background: #fff; color: var(--t1); cursor: pointer; transition: border-color .2s; }
.ah-copy:hover { border-color: var(--t1); }
.ah-copy :deep(.icon) { width: 15px; height: 15px; }
.ah-bal { display: grid; gap: 6px; margin: 26px 0 20px; }
.ah-bal b { font: 500 46px/1 var(--display); letter-spacing: -.055em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ah-bal em { margin-left: 10px; font: 500 14px var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.ah-kv { margin: 0 0 22px; border-bottom: 1px solid var(--hair); }
.ah-kv > div { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 0; border-top: 1px solid var(--hair); font-size: 14.5px; }
.ah-kv dt { color: var(--t3); }
.ah-kv dd { margin: 0; font-weight: 500; }
.ah-do { display: grid; gap: 8px; }
.ah-links { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px 20px; margin: 18px 0 0; }
.ah-how { margin: auto 0 0; padding-top: 30px; }
.ah-how > div { display: grid; grid-template-columns: 78px minmax(0, 1fr); gap: 12px; padding: 13px 0; border-top: 1px solid var(--hair); }
.ah-how > div:last-child { padding-bottom: 0; }
.ah-how dt { font: 500 10.5px/1.95 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.ah-how dd { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--t2); }
.ah-door.ping { animation: ah-ping 1.5s ease-out; }
@keyframes ah-ping { 0% { box-shadow: 0 0 0 0 rgba(211, 245, 227, .8), 0 40px 80px -36px rgba(0, 0, 0, .75); } 100% { box-shadow: 0 0 0 20px rgba(211, 245, 227, 0), 0 40px 80px -36px rgba(0, 0, 0, .75); } }

/* the apps */
.ah-apps { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
.ah-apps > .card { display: flex; flex-direction: column; overflow: hidden; }
.ah-apps > .card:first-child { flex: 5 1 auto; }
.ah-apps > .card:last-child { flex: 3 1 auto; }
.ah-row { flex: 1 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 224px) 158px 16px; align-items: center; gap: 20px; width: 100%; min-height: 72px; padding: 14px 24px; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s; }
.card-h + .ah-row { border-top: 0; }
.ah-row:hover, .ah-tools button:hover, .ah-kind:hover, .ah-made-row:hover, .ah-ways > *:hover, .ah-facts > a:hover { background: rgba(232, 246, 236, .035); }
.r-main { display: grid; gap: 4px; min-width: 0; }
.r-main b { font: 500 18.5px/1.2 var(--display); letter-spacing: -.028em; }
.r-main > span { font-size: 13.5px; line-height: 1.45; color: var(--t3); text-wrap: pretty; }
.r-fig { display: grid; gap: 4px; min-width: 0; }
.r-big { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; }
.r-big b { font: 500 21px/1.15 var(--display); letter-spacing: -.035em; font-variant-numeric: tabular-nums; }
.r-big small { font-size: 12.5px; color: var(--t3); }
.r-line { display: flex; flex-wrap: wrap; gap: 0 12px; font: 500 11.5px/1.6 var(--mono); letter-spacing: -.02em; color: var(--t3); }
.r-line > span { white-space: nowrap; }
.ah-st { display: inline-flex; align-items: center; gap: 9px; font: 500 13px/1.3 var(--font); color: var(--t2); }
.ah-st::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: rgba(232, 246, 236, .3); }
.ah-st.ok::before { background: #a9e9c9; }
.ah-st.soon::before { background: #f0d9a3; }
:is(.ah-row, .ah-kind, .ah-ways > *) > :deep(.icon) { width: 16px; height: 16px; color: var(--t3); transition: transform .2s, color .2s; }
:is(.ah-row, .ah-kind, .ah-ways > *):hover > :deep(.icon) { color: var(--t1); transform: translateX(3px); }

/* tools: cells of one window */
.ah-tools { display: grid; grid-template-columns: repeat(var(--n, 3), minmax(0, 1fr)); overflow: hidden; border-radius: 0 0 29px 29px; }
.ah-tools button { display: flex; flex-direction: column; align-items: flex-start; gap: 7px; min-height: 118px; padding: 20px 24px 22px; border: 0; background: none; box-shadow: -1px 0 0 var(--hair), 0 -1px 0 var(--hair); color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s; }
.ah-tools b { font: 500 17px/1.25 var(--display); letter-spacing: -.024em; }
.ah-tools button > span { font-size: 13.5px; line-height: 1.5; color: var(--t3); text-wrap: pretty; }
.ah-tools .ah-st { margin-top: auto; padding-top: 6px; }

/* sections */
.ah-sh { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); align-items: end; gap: 56px; }
.ah-sh-r > p { margin: 0; font-size: 15.5px; line-height: 1.64; color: var(--t2); text-wrap: pretty; }
.ah-sh-r > div { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 22px; }
.ah-studio { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
.ah-studio .card { display: flex; flex-direction: column; overflow: hidden; }
.ah-kinds { display: flex; flex: 1; flex-direction: column; }
.ah-kind { flex: 1; display: grid; grid-template-columns: minmax(0, 170px) minmax(0, 1fr) auto 16px; align-items: center; gap: 18px; width: 100%; min-height: 76px; padding: 14px 24px; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s; }
.ah-kind:first-child { border-top: 0; }
.ah-kind b { font: 500 18.5px/1.2 var(--display); letter-spacing: -.028em; }
.ah-kind span { font-size: 14px; line-height: 1.45; color: var(--t3); }
.ah-kind em { font: 500 12px var(--mono); font-style: normal; color: var(--t2); }
.ah-made .tag-r b { font-weight: 500; color: var(--t1); }
.ah-made-list { display: flex; flex: 1; flex-direction: column; }
.ah-made-row { flex: 1; display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; align-items: center; gap: 13px; min-height: 54px; padding: 9px 24px; border-top: 1px solid var(--hair); color: var(--t1); transition: background .2s; }
.ah-made-row:first-child { border-top: 0; }
.m-pic { width: 30px; height: 30px; overflow: hidden; border-radius: 50%; }
.m-pic.nft, .m-pic.vesting { border-radius: 9px; }
.m-pic img { width: 100%; height: 100%; object-fit: cover; }
.m-t { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.m-t b { overflow: hidden; font: 500 14.5px var(--font); text-overflow: ellipsis; white-space: nowrap; }
.m-t small { flex: none; font-size: 12.5px; color: var(--t3); }
.ah-made-row .mono { font-size: 12px; color: var(--t3); }
.ah-made-empty { display: grid; flex: 1; place-items: center; margin: 0; padding: 34px 44px; text-align: center; font-size: 15px; line-height: 1.6; color: var(--t2); text-wrap: balance; }

.ah-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); overflow: hidden; }
.ah-facts > a { display: flex; flex-direction: column; gap: 12px; min-height: 236px; padding: 28px 28px 26px; box-shadow: -1px 0 0 var(--hair); color: var(--t1); transition: background .2s; }
.ah-facts b { font: 500 23px/1.15 var(--display); letter-spacing: -.035em; }
.ah-facts p { margin: 0; font-size: 15px; line-height: 1.6; color: var(--t2); text-wrap: pretty; }
.ah-facts span { align-self: flex-start; margin-top: auto; padding-bottom: 2px; border-bottom: 1px solid var(--link); font: 500 13.5px var(--font); transition: border-color .2s; }
.ah-facts > a:hover span { border-bottom-color: var(--t1); }

.ah-ways { overflow: hidden; }
.ah-ways > * { display: grid; grid-template-columns: minmax(0, 1fr) 16px; align-items: center; gap: 6px 20px; width: 100%; padding: 24px 28px; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s; }
.ah-ways > :first-child { border-top: 0; }
.ah-ways b { font: 500 20px/1.2 var(--display); letter-spacing: -.03em; }
.ah-ways span { grid-row: 2; grid-column: 1; font-size: 14.5px; line-height: 1.55; color: var(--t2); text-wrap: pretty; }
.ah-ways > * > :deep(.icon) { grid-row: 1 / span 2; grid-column: 2; }

/* first visit: the tour */
.ah-offer { position: fixed; left: max(20px, env(safe-area-inset-left, 0px)); bottom: calc(20px + env(safe-area-inset-bottom, 0px)); z-index: 60; display: flex; align-items: center; gap: 14px; max-width: min(430px, calc(100vw - 40px)); padding: 12px 12px 12px 22px; border-radius: 999px; border: 1px solid var(--hair-2); background: var(--pop); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .05), 0 30px 60px -20px rgba(0, 0, 0, .9); animation: ah-rise .4s ease-out; }
@keyframes ah-rise { from { opacity: 0; transform: translateY(16px); } }
.ah-offer-t { display: grid; min-width: 0; line-height: 1.35; }
.ah-offer-t b { font: 600 14.5px var(--font); color: var(--t1); }
.ah-offer-t small { font-size: 12.5px; color: var(--t3); }
.ah-offer .btn { height: 42px; padding: 0 20px; font-size: 14px; }
.ah-offer-x { display: grid; place-items: center; flex: none; width: 42px; height: 42px; margin-left: -6px; border: 0; border-radius: 50%; background: none; color: var(--t3); cursor: pointer; }
.ah-offer-x:hover { background: var(--fill-2); color: var(--t1); }
.ah-offer-x :deep(.icon) { width: 16px; height: 16px; }

@media (max-width: 1180px) {
  .ah-main { grid-template-columns: 350px minmax(0, 1fr); }
  .ah-row { grid-template-columns: minmax(0, 1fr) minmax(0, 200px) 16px; gap: 7px 18px; padding-block: 15px; }
  .r-fig:has(.r-big) .r-line { display: none; }
  .ah-row .r-main { grid-row: 1 / span 2; }
  .ah-row .r-fig { grid-column: 2; align-self: end; }
  .ah-row .ah-st { grid-row: 2; grid-column: 2; align-self: start; }
  .ah-row > :deep(.icon) { grid-row: 1 / span 2; grid-column: 3; }
}
@media (max-width: 960px) {
  .ah-main { grid-template-columns: minmax(0, 1fr); }
  .ah-how { margin-top: 0; }
  .ah-sh { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .ah-studio { grid-template-columns: minmax(0, 1fr); }
  .ah-tools { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ah-do { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ah-learn { grid-template-columns: minmax(0, 1fr); gap: 36px; }
}
@media (max-width: 720px) {
  .ah-desk { margin-top: 34px; }
  .ah-main, .ah-apps { gap: 6px; }
  .ah-door { padding: 24px 20px 22px; }
  .ah-door h2 { font-size: 29px; }
  .ah-do { grid-template-columns: minmax(0, 1fr); }
  .ah-door.on .ah-how { display: none; }
  .ah-row { grid-template-columns: minmax(0, 1fr) auto; gap: 8px 14px; min-height: 0; padding: 16px 18px; }
  .ah-row .r-main { grid-row: 1; grid-column: 1 / -1; }
  .ah-row .r-fig { grid-row: 2; grid-column: 1; align-self: center; }
  .ah-row .ah-st { grid-row: 2; grid-column: 2; align-self: center; }
  .ah-row > :deep(.icon) { display: none; }
  .r-big b { font-size: 19px; }
  .r-fig:has(.r-big) .r-line { display: none; }
  .ah-sh-r { padding-inline: 10px; }
  .ah-sh-r .ah-big { flex: 1; }
  .ah-tools { grid-template-columns: minmax(0, 1fr); }
  .ah-tools button { min-height: 0; padding: 18px; }
  .ah-kind { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 14px; padding: 16px 18px; }
  .ah-kind span { grid-row: 2; grid-column: 1 / -1; }
  .ah-kind > :deep(.icon) { display: none; }
  .ah-made-row { padding-inline: 18px; }
  .ah-facts { grid-template-columns: minmax(0, 1fr); }
  .ah-facts > a { min-height: 0; padding: 24px 20px; box-shadow: 0 -1px 0 var(--hair); }
  .ah-facts span { margin-top: 6px; }
  .ah-ways > * { padding: 20px; }
  .ah-offer { left: 12px; right: 12px; max-width: none; justify-content: space-between; }
}
@media (prefers-reduced-motion: reduce) { .ah-door.ping { animation: none; outline: 2px solid var(--mint); outline-offset: 4px; } }
</style>
