<script setup>
// Home of the app host (app.oys.bio) and its front door: the apps open once a wallet is connected.
// In this order: a headline over a quiet isometric floor (lib/app-ground.js), the ivory panel with the one thing to do (connect;
// after that the account), Chat, Mail and Payments under the one thing they share, the name of the wallet (pictures and lines:
// lib/iso-cards.js), then every app in four groups. Each group is one isometric platform with an object for every app on it
// (components/AppPlatform.vue) beside its list; pointing at an app raises its object. At the right of an app stands the one
// figure that matters, read from the contracts. Planned apps say when they start instead of looking open.
import { ref, computed, defineAsyncComponent, onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import AppSign from '../components/AppSign.vue';
import PayCode from '../components/PayCode.vue';
import { oysNames, oysGrace, wantName } from '../lib/oys-names.js';
import { api } from '../lib/api.js';
import { store, chainName, isTestnet, sym, copy, toast, onBlock } from '../lib/store.js';
import { v2, offeredV2, leavingV2 } from '../lib/private-v2.js';
import { net, explorerHref, needsWallet } from '../lib/net.js';
import { group, short, avatarStyle, units } from '../lib/format.js';
import { wallet, wallets, hasWallet, addOrSwitch, walletError, rpcCall } from '../lib/wallet.js';
import { connectAndGo, leave, safeNext } from '../lib/appgate.js';
import { startTour, tourSeen, markSeen } from '../lib/tour.js';
import { CODE } from '../lib/code-links.js';
import TEAM from '../lib/team.json';
import { mountCards } from '../lib/iso-cards.js';

const AppPlatform = defineAsyncComponent(() => import('../components/AppPlatform.vue')); // the drawings come after the words
const route = useRoute();
const router = useRouter();

const APPS = [
  { key: 'trade', to: '/trade', title: 'Trade', text: 'Live chart and latest trades' },
  { key: 'swap', to: '/swap', title: 'Swap', text: 'Any token for any other' },
  { key: 'bridge', to: '/bridge', title: 'Bridge', text: isTestnet() ? 'Between Sepolia and this testnet' : 'Base, Ethereum, Solana, TRON and more' },
  { key: 'liquidity', to: '/liquidity', title: 'Liquidity', text: 'A share of the fee of every swap' },
  { key: 'market', to: '/market', title: 'NFT market', text: 'Kept by the seller until sold' },
  { key: 'earn', to: '/earn', title: 'Stake & earn', text: 'Rewards counted every second' },
  { key: 'mining', to: '/mining', title: 'Mining', text: 'In the browser, on any device' },
  { key: 'staking', to: '/staking', title: 'Validator staking', text: 'Bond OYS and run a validator' },
  { key: 'multisig', to: '/multisig', title: 'Multisig', text: 'Several owners approve each payment' },
  { key: 'multisend', to: '/multisend', title: 'Multi-Send', text: 'Pay a whole list at once' },
];
const app = (key) => ({ ...APPS.find((a) => a.key === key), hook: `app-${key}` });
const KINDS = [
  { key: 'token', title: 'Token', text: 'Fixed or capped supply', std: 'ERC-20' },
  { key: 'meme', title: 'Meme coin', text: 'Huge supply, no owner', std: 'ERC-20' },
  { key: 'nft', title: 'NFT collection', text: 'Pictures on chain or in an IPFS folder', std: 'ERC-721' },
  { key: 'lock', title: 'Token lock', text: 'Release on a date, or step by step', std: 'Vesting' },
];
// The four groups. The first app of a group leads when its list is odd: it gets the whole width, and two places on the platform.
const groups = computed(() => {
  const tool = (key) => ({ ...moreTools.value.find((x) => x.key === key), hook: `tool-${key}` });
  const tools = moreTools.value.filter((x) => !['private-pool', 'chat', 'names', 'airdrop'].includes(x.key)).map((x) => tool(x.key));
  return [
    { key: 'exchange', title: 'Exchange', rows: [...['trade', 'swap', 'bridge', 'liquidity', 'market'].map(app), ...(isTestnet() ? [tool('private-pool')] : [])] },
    { key: 'earn', title: 'Earn', note: 'Targets from the reward pool, not guaranteed', rows: [...['earn', 'mining', 'staking'].map(app), tool('airdrop')] },
    { key: 'create', title: 'Create without code', more: { to: '/create', hook: 'studio-open', text: 'Open Studio' }, rows: KINDS.map((k) => ({ ...k, to: `/create#${k.key}`, hook: `studio-${k.key}`, side: { s: k.std } })) },
    { key: 'wallet', title: 'Wallet tools', rows: [app('multisig'), app('multisend'), ...tools] },
  ].map((g) => ({ ...g, keys: g.rows.map((r) => r.key), odd: g.rows.length % 2 === 1 }));
});
const lit = ref(''); // the app that is pointed at, as "group/app": its row and its object answer together
const say = (r) => { const f = side(r); return [r.title, r.text, f && [f.b, f.s].filter(Boolean).join(f.soon ? ', ' : ' '), acct.value ? '' : 'Connect a wallet to open'].filter(Boolean).join('. ') + '.'; };
// what stands at the right of a row: the figure and what it means, or when a planned app starts
function side(r) {
  if (r.side) return r.side;
  if (!r.hook.startsWith('app-') || ['multisig', 'multisend'].includes(r.key)) return null;
  const f = facts.value[r.key], st = status.value[r.key];
  return st.tone === 'ok' ? { b: f.big, s: f.unit || f.line[0] || st.text } : { b: f.big ? [f.big, f.unit].filter(Boolean).join(' ') : '', s: st.text, soon: st.tone === 'soon' };
}
// Chat, Mail and Payments answer to one name: the visitor's own when the wallet has one, else an example
const myName = computed(() => { const a = (wallet.account || '').toLowerCase(); return a && !oysGrace[a] ? oysNames[a] || '' : ''; });
const nick = computed(() => myName.value || 'yourname');
const PAY_PAGE = 'https://app.oys.bio/pay'; // what the small code on the Payments card really says
const studio = ref(null);
const made = computed(() => (studio.value && studio.value.recent ? studio.value.recent.slice(0, 6) : []));
const madeKind = { token: 'Token', nft: 'NFT collection', vesting: 'Token lock' };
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
const testnetPath = (net.list.find((n) => n.testnet) || {}).path || '';
const moreTools = computed(() => [
  { key: 'chat', to: '/chat', title: 'Chat', text: 'Public or private messages, kept on the chain' },
  // OysBio Names on both networks (contract 1.6.0 on Mainnet and Testnet): the first name of a wallet is free
  { key: 'names', to: '/names', title: 'Wallet names', text: 'A free name for your wallet, easy to remember', side: { s: 'First one free' } },
  ...(isTestnet() ? [] : [
    { key: 'portfolio', to: '/portfolio', title: 'Portfolio', text: 'All you hold, on seven chains' },
  ]),
  // the tasks are on the Testnet, the page is the same on both networks
  { key: 'airdrop', to: '/airdrop', title: 'Airdrop', text: '3,000,000 OYS for people who use OysBio', side: { s: 'Feb to May 2027' } },
  { key: 'revoke', to: '/revoke', title: 'Token approvals', text: 'Who may spend your tokens' },
  { key: 'supply', to: '/supply', title: 'Supply & unlocks', text: 'Where the supply is and when it unlocks' },
  ...(isTestnet() ? [
    { key: 'faucet', to: '/faucet', title: 'Testnet faucet', text: 'Free test coins' },
    v2.open ? { key: 'private', to: '/shielded', title: 'Private transfers', text: 'Paid with a proof made on your device' }
      : { key: 'private', to: '/private', title: 'Send privately', text: 'Without a transaction and without a fee' },
    { key: 'private-pool', to: '/private/pool', title: 'Private swap and bridge', text: 'From a balance in the privacy pool' },
    { key: 'privacy', to: '/privacy', title: 'Privacy pool', text: 'Deposits, and reports for an auditor' },
  ] : offeredV2.value ? [
    { key: 'private', to: '/shielded', title: 'Private transfers', text: 'An optional trial, with limits' },
  ] : leavingV2.value ? [
    { key: 'private', to: '/shielded', title: 'Private transfers', text: 'The trial is over: withdraw here' },
  ] : testnetPath ? [
    { key: 'faucet', href: testnetPath + '/faucet', title: 'Testnet faucet', text: 'Free test coins, to try every app first' },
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

const pct = (bps) => (Number(bps) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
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
  const b = info.value.bridge, x = info.value.xchain, unread = (v) => b === v || (!isTestnet() && x === v);
  const out = { multisig: { text: 'Open', tone: 'ok' }, multisend: { text: 'Open', tone: 'ok' }, bridge: b && b.enabled ? { text: isTestnet() ? 'Open, test ETH' : 'Open', tone: 'ok' } : x && x.enabled ? { text: 'Open between chains', tone: 'ok' } : unread(null) ? { text: 'Checking…' } : unread(false) ? { text: 'Status unavailable' } : { text: 'Opening soon', tone: 'soon' } };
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
    trade: sw && sw.oysUsd ? { big: `${sw.oysUsd.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symOf(stableSym)}`, unit: `for 1 ${S.value}`, line: [] } : { big: '', unit: '', line: sw ? [sw.pairs.length ? `${sw.pairs.length} markets` : 'No pool yet'] : [] },
    swap: { big: '0.30%', unit: 'pool fee', line: [] },
    liquidity: sw && !sw.pairs.length ? { big: `${sw.lpFeeBps / 100}%`, unit: 'of each swap', line: [] } : sw ? { big: isTestnet() ? `${usd(tvl)} tUSD` : `$${usd(tvl)}`, unit: 'in the pools', line: [`${sw.pairs.length} pools`] } : { big: '', unit: '', line: [] },
    market: mk && !mk.listings.length ? { big: `${mk.feeBps / 100}%`, unit: 'market fee', line: [] } : mk ? { big: String(mk.listings.length), unit: 'NFTs for sale', line: [`${mk.feeBps / 100}% market fee`, `royalty up to ${mk.maxRoyaltyBps / 100}%`] } : { big: '', unit: '', line: [] },
    bridge: info.value.bridge && info.value.bridge.enabled
      ? { big: '', unit: 'Test funds only', line: [] }
      : { big: '', unit: '', line: info.value.xchain && info.value.xchain.enabled ? ['Between other chains'] : [] },
    earn: earnPlanned.value ? { big: '7%', unit: 'a year', line: ['one rate for everybody'] } : { big: span(plans.value.map((p) => (p.split ? p.split.toAccountBps : p.aprBps))), unit: 'a year', line: plans.value.length > 1 ? [`${plans.value.length} plans, ${shortTerm(plans.value[0].lockDays).toLowerCase()} to ${shortTerm(plans.value[plans.value.length - 1].lockDays)}`] : [] },
    mining: m
      ? { big: `${group(Number(info.value.mining.ghai ? info.value.mining.ghai.freeDaily.toAccount : m.freeDailyCap))} ${S.value}`, unit: isTestnet() ? 'a day, free' : 'a day', line: [`${info.value.mining.ghai ? info.value.mining.ghai.perSolution.toAccount : m.baseReward} ${S.value} a solution`] }
      : { big: '', unit: '', line: [] },
    multisig: { big: '', unit: '', line: ['Safe 1.4.1', 'owners and threshold you choose'] },
    multisend: { big: '', unit: '', line: [`${S.value} or any token`, 'a list or a CSV file'] },
    staking: s
      ? { big: span(s.terms.map((t) => (t.split ? t.split.toAccountBps : t.aprBps))), unit: 'a year', line: [`bond ${group(Number(s.minStake))} ${S.value}`] }
      : { big: '', unit: '', line: [] },
  };
});

const balanceText = computed(() => (balance.value == null ? '…' : balance.value.startsWith('<') ? balance.value : Number(balance.value).toLocaleString('en-US', { maximumFractionDigits: 4 })));
async function loadBalance() {
  const who = acct.value;
  if (!who) return (balance.value = null);
  try {
    const a = await api(`/address/${who}`);
    if (acct.value !== who) return; // another account is connected now
    balance.value = units(a.balance || '0', 18, 4).replace(/,/g, '');
  } catch {
    if (acct.value === who) balance.value = null;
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

const groundEl = ref(null), topEl = ref(null), reachEl = ref(null), panelEl = ref(null);
let pictures = null, floor = null, gone = false;
// The lines of the floor glow with a wallet, are quieter without one, and rest while the wallet is on another network.
const glow = computed(() => (!acct.value ? 0.6 : chainOk.value === false ? 0.1 : 1));
watch(glow, (v) => { if (floor) floor.glow(v); });
const offBlock = onBlock(() => { if (floor) floor.block(); });
function focusPanel() {
  if (!panelEl.value) return;
  const el = panelEl.value;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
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
  if (a.href) return window.location.assign(a.href);
  // a page that opens without a wallet (Bridge, Token approvals, Wallet names) opens at once
  if (acct.value || !needsWallet(a.to.split(/[/?#]/)[1])) return router.push(a.to);
  await router.replace({ query: { ...route.query, next: a.to } });
  connectCta();
}

watch(acct, (a) => {
  if (a) wantName(a);
  balance.value = null;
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
  if (acct.value) wantName(acct.value);
  if (reachEl.value) pictures = mountCards(reachEl.value);
  // the floor behind the first screen comes after the first paint, in a file of its own
  import('../lib/app-ground.js').then(({ mountGround }) => {
    if (gone || !groundEl.value) return;
    floor = mountGround(groundEl.value, { card: panelEl.value, top: topEl.value, words: () => [...topEl.value.querySelectorAll('.ah-kick, h1'), reachEl.value.querySelector('h2')] });
    floor.glow(glow.value);
    groundEl.value.classList.add('on');
  }).catch(() => {}); // without it the page is complete, only plainer
});
onBeforeUnmount(() => { gone = true; offBlock(); if (floor) floor.remove(); if (pictures) pictures(); });
</script>

<template>
  <div class="ah" :class="{ in: !!acct }">
    <div ref="groundEl" class="ag" aria-hidden="true" />
    <section ref="topEl" class="wrap ah-top" data-tour="hero">
      <p class="ah-kick" :class="{ test: isTestnet() }"><i />{{ isTestnet() ? 'OysBio App on the Testnet, coins without value' : 'OysBio App on Mainnet' }}<template v-if="store.stats">, chain ID {{ store.stats.network.chainId }}</template></p>
      <h1 v-if="acct && myName">Welcome back, <em>{{ myName }}.</em></h1>
      <h1 v-else>Write, pay, trade and earn. <em class="ln">From one wallet.</em></h1>
    </section>

    <!-- The front door: the one light object of the page is the thing people come here to do. -->
    <section class="wrap">
      <div ref="panelEl" class="iv ah-door" :class="{ on: !!acct }" data-test="gate" data-tour="gate" aria-live="polite">
        <template v-if="!acct">
          <div class="ah-say">
            <h2>{{ nextApp ? `Connect to open ${nextApp.title}` : 'Connect a wallet' }}</h2>
            <p>The apps open with your wallet. Connecting shares your address with this page. It signs nothing and costs no fee.</p>
            <button type="button" class="ah-tl" @click="addNet">Add {{ chainName() }} to your wallet</button>
          </div>
          <div class="ah-pick">
            <div v-if="wallets.length" class="ah-wl" :class="{ odd: wallets.length % 2 }">
              <button v-for="(w, i) in wallets" :key="w.uuid" type="button" class="ah-w" :class="{ first: i === 0 }" :disabled="busy" data-test="wallet-option" @click="doConnect(w.uuid)">
                <img v-if="w.icon" :src="w.icon" alt="" width="34" height="34" /><span v-else class="ah-w-ico"><Icon name="wallet" /></span>
                <span class="ah-w-t"><b>{{ w.name }}</b><small>{{ busy ? 'Check your wallet…' : w.rdns === 'bio.oys.wallet' ? 'Recommended' : 'Detected in this browser' }}</small></span>
                <Icon name="arrowRight" />
              </button>
            </div>
            <button v-else-if="hasWallet()" type="button" class="btn primary ah-big" :disabled="busy" data-test="connect" @click="doConnect()">{{ busy ? 'Check your wallet…' : 'Connect wallet' }}</button>
            <div v-else class="ah-none" data-test="no-wallet">
              <b>No wallet in this browser</b>
              <span>Add one, then reload this page. On a phone, open app.oys.bio in the browser of your wallet app.</span>
              <p><a href="https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc" target="_blank" rel="noopener">OysBio Wallet</a><a href="https://metamask.io/download" target="_blank" rel="noopener">MetaMask</a></p>
            </div>
            <p v-if="msg" class="ah-msg" data-test="gate-msg">{{ msg }}</p>
          </div>
        </template>
        <template v-else>
          <div class="ah-me">
            <span class="ah-av" :style="avatarStyle(acct)" aria-hidden="true"></span>
            <div>
              <p class="ah-bal">{{ balanceText }} <em>{{ S }}</em></p>
              <p class="ah-id"><button type="button" class="mono" title="Copy address" data-test="gate-account" @click="copy(acct)">{{ short(acct, 6, 4) }}<Icon name="copy" /></button>
                <button v-if="chainOk === false" type="button" class="ah-tl warn" @click="switchNet">Switch to {{ chainName() }}</button>
                <a v-else class="ah-tl" :href="explorerHref(`/address/${acct}`)">View on the explorer</a>
                <button type="button" class="ah-tl" data-test="disconnect" @click="doLeave">Disconnect</button></p>
            </div>
          </div>
          <div class="ah-do">
            <RouterLink v-if="isTestnet()" class="btn primary ah-big" to="/faucet" data-test="quick-faucet">Get test coins</RouterLink>
            <RouterLink v-else class="btn primary ah-big" to="/portfolio" data-test="quick-portfolio">Open Portfolio</RouterLink>
            <RouterLink class="btn ah-big" to="/create" data-test="quick-create">Create a token</RouterLink>
          </div>
        </template>
      </div>
    </section>

    <!-- Chat first, with Mail and Payments beside it: one name leads to all three, and the line between them is drawn. -->
    <section ref="reachEl" class="wrap rc" data-tour="reach" aria-labelledby="rc-h">
      <h2 id="rc-h">One name <em>for chat, mail and payments.</em></h2>
      <button type="button" class="rc-name" data-test="tool-names" @click="openApp({ to: '/names', title: 'Wallet names' })">
        <b>{{ nick }}</b><span>{{ myName ? 'Your wallet name' : 'Get your name, the first one is free' }}<Icon name="arrowRight" /></span>
      </button>
      <span class="rc-wires" aria-hidden="true"><canvas class="rc-l" /></span>
      <div class="rc-row">
        <button type="button" class="rc-c" data-test="home-chat" @click="openApp({ to: '/chat', title: 'Chat' })">
          <span class="rc-v" aria-hidden="true">
            <canvas class="rc-s" data-scene="chat" />
            <span class="rc-cap"><Icon name="lock" /><span>Only the two of you can read it</span></span>
          </span>
          <span class="rc-t"><b>OysBio Chat</b><small>Messages written into the chain. Public ones anyone can read, private ones only the receiver and you.</small></span>
          <span class="rc-go main">Open Chat<Icon name="arrowRight" /></span>
        </button>
        <a class="rc-c" :href="CODE.mail" data-test="home-mail">
          <span class="rc-v" aria-hidden="true">
            <canvas class="rc-s" data-scene="mail" />
            <span class="rc-cap"><Icon name="lock" /><span>{{ nick }}@oys.bio</span></span>
          </span>
          <span class="rc-t"><b>OysBio Mail</b><small>Your name as an email address. Letters between two OysBio mailboxes are locked for the receiver's wallet.</small></span>
          <span class="rc-go">{{ isTestnet() ? 'Open Mail on Mainnet' : 'Open Mail' }}<Icon name="external" /></span>
        </a>
        <button type="button" class="rc-c" data-test="home-pay" @click="router.push('/pay')">
          <span class="rc-v" aria-hidden="true">
            <canvas class="rc-s" data-scene="pay" />
            <span class="qr"><PayCode :text="PAY_PAGE" /></span>
            <span class="rc-cap"><Icon name="check" /><span>2.5 {{ S }} to {{ nick }}</span></span>
          </span>
          <span class="rc-t"><b>Payments</b><small>Ask for an amount with a QR code or a link. The payer checks it and approves it in the wallet.</small></span>
          <span class="rc-go">Make a request<Icon name="arrowRight" /></span>
        </button>
      </div>
    </section>

    <!-- Every app: four groups, each a platform with its apps on it, and the list that opens them. -->
    <section id="apps" class="wrap ga" data-tour="apps" aria-labelledby="ga-h">
      <h2 id="ga-h">Every app, <em>by what you want to do.</em></h2>
      <div class="ga-in">
        <section v-for="g in groups" :key="g.key" class="gp" :class="[g.key, { odd: g.odd }]" :aria-label="g.title" :data-tour="g.key === 'create' ? 'studio' : undefined">
          <header><h3>{{ g.title }}</h3><p v-if="g.note">{{ g.note }}</p><button v-if="g.more" type="button" class="gp-more" :data-test="g.more.hook" @click="openApp(g.more)">{{ g.more.text }}<Icon name="arrowRight" /></button></header>
          <div class="gp-v" aria-hidden="true"><AppPlatform :keys="g.keys" :on="lit.startsWith(g.key + '/') ? lit.slice(g.key.length + 1) : ''" @over="lit = $event && `${g.key}/${$event}`" @open="openApp(g.rows.find((r) => r.key === $event))" /></div>
          <div class="gp-l">
            <button v-for="r in g.rows" :key="r.hook" type="button" class="ga-r" :class="{ on: lit === `${g.key}/${r.key}` }" :data-test="r.hook" :aria-label="say(r)" @click="openApp(r)" @mouseenter="lit = `${g.key}/${r.key}`" @mouseleave="lit = ''" @focus="lit = `${g.key}/${r.key}`" @blur="lit = ''">
              <AppSign :name="r.key" />
              <span class="r-t"><b>{{ r.title }}</b><small>{{ r.text }}</small></span>
              <span v-if="side(r)" class="r-s" :class="{ soon: side(r).soon }"><b v-if="side(r).b">{{ side(r).b }}</b><small data-test="status">{{ side(r).s }}</small></span>
            </button>
          </div>
        </section>
      </div>
    </section>

    <!-- What people made with Studio on this network. -->
    <section v-if="made.length" class="wrap ah-last" aria-labelledby="mk-h">
      <header class="mk-h"><h3 id="mk-h">Made with Studio</h3><span><b data-test="studio-count">{{ group(studio.count) }}</b> on {{ chainName() }}</span></header>
      <div class="ah-made">
        <a v-for="m in made" :key="m.address" :href="explorerHref(m.template === 'vesting' ? `/address/${m.address}` : `/token/${m.address}`)">
          <span class="m-pic" :class="m.template" :style="m.image ? {} : avatarStyle(m.address)"><img v-if="m.image" :src="m.image" alt="" loading="lazy" decoding="async"></span>
          <span><b>{{ m.name || 'Token lock' }}</b><small>{{ madeKind[m.template] || '' }}<template v-if="m.symbol"> · {{ m.symbol }}</template></small></span>
        </a>
      </div>
    </section>

    <!-- Where to learn: one quiet line that closes the page. -->
    <section class="wrap ah-last" data-tour="learn" aria-label="Help">
      <div class="lr">
        <div class="lr-1"><button type="button" class="btn" data-test="learn-tour" @click="takeTour">Take the tour</button><span>One minute through this page.</span></div>
        <RouterLink to="/docs" data-test="learn-docs"><b>Read the guide</b><span>Every app, step by step.</span></RouterLink>
        <RouterLink v-if="hasTeam" to="/team"><b>Meet the team</b><span>The people who build and run OysBio Chain and its apps.</span></RouterLink>
        <RouterLink v-else to="/docs/safety"><b>Stay safe</b><span>What you sign, and how to spot a fake token.</span></RouterLink>
        <a v-if="!isTestnet()" href="https://oys.bio/security" data-test="learn-review"><b>Check the contracts</b><span>Published source, a 48-hour timelock, every finding.</span></a>
        <a v-else :href="CODE.docs"><b>Build something</b><span>The developer documentation.</span></a>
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
/* In the shape of the explorer's home page (Home.vue): one name, one ivory panel, boxes with a hairline. */
.ah { --line: rgba(232, 246, 236, .08); padding-bottom: 10px; }
.ah { position: relative; }
/* the floor: canvases of lib/app-ground.js, from under the bar to the end of the first screen; nothing of the page waits for them */
.ag { position: absolute; z-index: -1; top: -80px; left: 0; right: 0; min-height: 700px; background: radial-gradient(min(760px, 56vw) 210px at 50% 265px, rgba(2, 19, 17, .74) 35%, rgba(2, 19, 17, .712) 43.1%, rgba(2, 19, 17, .632) 51.3%, rgba(2, 19, 17, .511) 59.4%, rgba(2, 19, 17, .37) 67.5%, rgba(2, 19, 17, .229) 75.6%, rgba(2, 19, 17, .108) 83.8%, rgba(2, 19, 17, .028) 91.9%, rgba(2, 19, 17, 0) 100%); opacity: 0; pointer-events: none; transition: opacity .7s ease; }
.ag.on { opacity: 1; }
.ag :deep(canvas) { position: absolute; top: 0; left: 0; display: block; }
:global(html.night #app:has(.ag) .sky-dots) { display: none; } /* one texture is enough */
.ah-top { padding-top: 92px; padding-bottom: 44px; text-align: center; }
.ah-top h1 { max-width: 18em; margin: 20px auto 0; font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); color: var(--t1); text-wrap: balance; }
.ah-top h1 .ln { display: block; }
.ah-top h1 em { font-style: normal; color: rgba(232, 246, 236, .74); }
.rc h2 em { font-style: normal; color: rgba(232, 246, 236, .5); }
.ah-kick { display: flex; align-items: center; justify-content: center; gap: 9px; margin: 0; font-size: var(--fs-small); color: var(--t2); }
.ah-kick i { width: 7px; height: 7px; border-radius: 50%; background: var(--lime); }
.ah-kick.test i { background: #f0d9a3; }
.ah-big { justify-content: center; height: 54px; padding: 0 28px; font-size: var(--fs-body); }

/* the front door */
.ah-door { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 8fr); align-items: center; gap: 28px 56px; padding: 32px; border-radius: 24px; }
.ah-say h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-wrap: balance; }
.ah-say p { margin: 12px 0 16px; max-width: 30em; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); text-wrap: pretty; }
.ah-pick { min-width: 0; }
.ah-wl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.ah-wl.odd > :first-child { grid-column: 1 / -1; }
.ah-w { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; align-items: center; gap: 14px; width: 100%; min-height: 70px; padding: 12px 18px 12px 16px; border: 1px solid var(--border-strong); border-radius: 18px; background: #fff; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s, border-color .2s; }
.ah-w:hover:not(:disabled) { border-color: var(--t1); }
.ah-w.first { border-color: transparent; background: #072e2b; color: #f3f7ee; }
.ah-w.first:hover:not(:disabled) { background: #0c5f5a; }
.ah-w:disabled { cursor: progress; opacity: .7; }
.ah-w img, .ah-w-ico { width: 34px; height: 34px; border-radius: 10px; }
.ah-w-ico { display: grid; place-items: center; background: rgba(12, 95, 90, .1); }
.ah-w.first .ah-w-ico { background: rgba(232, 246, 236, .12); }
.ah-w-ico :deep(.icon) { width: 17px; height: 17px; }
.ah-w-t { display: grid; gap: 2px; min-width: 0; line-height: 1.25; }
.ah-w-t b { overflow: hidden; font: 600 var(--fs-body)/var(--lh-body) var(--font); letter-spacing: var(--ls-body); text-overflow: ellipsis; white-space: nowrap; }
.ah-w-t small { font-size: var(--fs-small); color: var(--t3); }
.ah-w.first .ah-w-t small { color: rgba(232, 246, 236, .66); }
.ah-w > :deep(.icon) { width: 17px; height: 17px; transition: transform .2s; }
.ah-w:hover > :deep(.icon) { transform: translateX(3px); }
.ah-none { display: grid; gap: 5px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.ah-none b { font-size: var(--fs-body); color: var(--t1); }
.ah-none p { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 0; }
.ah-none a { display: inline-flex; align-items: center; height: 46px; padding: 0 22px; border: 1px solid var(--border-strong); border-radius: 999px; background: #fff; color: var(--t1); font: 500 var(--fs-small) var(--font); transition: border-color .2s; }
.ah-none a:hover { border-color: var(--t1); }
.ah-none a:first-child { border-color: transparent; background: #072e2b; color: #f3f7ee; }
.ah-none a:first-child:hover { background: #0c5f5a; }
.ah-msg { margin: 14px 0 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--bad); }
.ah-tl { padding: 0 0 2px; border: 0; border-bottom: 1px solid var(--link); background: none; color: var(--t1); font: 500 var(--fs-small)/var(--lh-small) var(--font); cursor: pointer; transition: border-color .2s; }
.ah-tl:hover { border-bottom-color: var(--t1); }
.ah-tl.warn { color: var(--warn); }
.ah-door.on { grid-template-columns: minmax(0, 1fr) auto; }
.ah-me { display: flex; align-items: center; gap: 20px; min-width: 0; }
.ah-me > div { min-width: 0; }
.ah-av { flex: none; width: 60px; height: 60px; border-radius: 50%; }
.ah-me p { margin: 0; }
.ah-bal { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ah-bal em { margin-left: 4px; font: 500 var(--fs-small) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.ah-me .ah-id { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 18px; margin-top: 9px; }
.ah-id .mono { display: inline-flex; align-items: center; gap: 7px; padding: 0; border: 0; background: none; color: var(--t2); font: 500 var(--fs-mono) var(--mono); cursor: pointer; }
.ah-id .mono:hover { color: var(--t1); }
.ah-id .mono :deep(.icon) { width: 13px; height: 13px; }
.ah-do { display: flex; flex-wrap: wrap; gap: 8px; }
.ah-door.ping { animation: ah-ping 1.5s ease-out; }
@keyframes ah-ping { 0% { box-shadow: 0 0 0 0 rgba(211, 245, 227, .8); } 100% { box-shadow: 0 0 0 20px rgba(211, 245, 227, 0); } }

/* the lists */
.rc { padding-top: 76px; }
.rc h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-align: center; color: var(--t1); text-wrap: balance; }
.rc-name { display: grid; justify-items: center; gap: 3px; margin: 26px auto 0; padding: 14px 30px 15px; border: 1px solid var(--hair-2); border-radius: 22px; background: var(--pop); color: var(--t1); font: inherit; cursor: pointer; transition: border-color .2s; }
.rc-name:hover { border-color: rgba(232, 246, 236, .4); }
.rc-name b { font: 500 var(--fs-h3)/var(--lh-h3) var(--mono); letter-spacing: var(--ls-h3); }
.rc-name span { display: inline-flex; align-items: center; gap: 7px; font-size: var(--fs-small); color: var(--t2); }
.rc-name .icon { width: 13px; height: 13px; }
.rc-wires { position: relative; display: block; height: 60px; pointer-events: none; }
.rc-l { position: absolute; top: 0; left: 0; }
.rc-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.rc-c { contain: layout paint; will-change: transform; display: flex; flex-direction: column; min-width: 0; padding: 10px; border: 1px solid var(--hair-2); border-radius: 26px; background: linear-gradient(180deg, rgba(232, 246, 236, .05), rgba(232, 246, 236, .015)); color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: border-color .25s, transform .35s var(--ease); }
.rc-c:hover { border-color: rgba(232, 246, 236, .32); }
.rc-c:hover, .rc-c:focus-visible { transform: translateY(-4px); }
.rc-t { display: block; padding: 22px 14px 0; }
.rc-t b { display: block; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.rc-t small { display: block; margin-top: 8px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); text-wrap: pretty; }
.rc-go { display: inline-flex; align-items: center; gap: 8px; align-self: flex-start; height: 42px; margin: auto 14px 14px; padding: 0 18px; border: 1px solid var(--hair-2); border-radius: 999px; font: 500 var(--fs-small) var(--font); white-space: nowrap; transition: background .2s; }
.rc-t + .rc-go { margin-top: auto; }
.rc-t { margin-bottom: 20px; }
.rc-c:hover .rc-go:not(.main) { background: var(--fill-2); }
.rc-go.main { border-color: transparent; background: var(--lime); color: #072e2b; font-weight: 600; }
.rc-go .icon { width: 14px; height: 14px; }
/* the three small scenes: two canvases each (what stands still, what moves), and one line of text under them */
.rc-v { position: relative; display: block; height: 260px; overflow: hidden; border-radius: 18px; background: radial-gradient(90% 90% at 50% 0, rgba(35, 110, 97, .42) 0%, rgba(35, 110, 97, .404) 10.5%, rgba(35, 110, 97, .359) 21%, rgba(35, 110, 97, .29) 31.5%, rgba(35, 110, 97, .21) 42%, rgba(35, 110, 97, .13) 52.5%, rgba(35, 110, 97, .061) 63%, rgba(35, 110, 97, .016) 73.5%, rgba(35, 110, 97, 0) 84%), #051d1a; }
.rc-v canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.rc-cap { position: absolute; left: 16px; right: 16px; bottom: 13px; display: flex; align-items: center; justify-content: center; gap: 7px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t1); }
.rc-cap > span { overflow: hidden; min-width: 0; text-overflow: ellipsis; white-space: nowrap; }
.rc-cap .icon { flex: none; width: 14px; height: 14px; color: var(--mint); }
.qr { position: absolute; }
.qr :deep(.pc) { border-radius: 11px; }
@media (max-width: 900px) {
  .rc { padding-top: 52px; }
  .rc-wires { height: 30px; }
  .rc-row { grid-template-columns: minmax(0, 1fr); gap: 26px; }
}
/* every app: four groups */
.ga { padding-top: 104px; }
.ga h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-align: center; color: var(--t1); text-wrap: balance; }
.ga h2 em { font-style: normal; color: rgba(232, 246, 236, .5); }
.ga-in { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; margin-top: 40px; }
.gp { --pad: 28px; position: relative; display: grid; min-width: 0; overflow: hidden; border: 1px solid var(--hair-2); border-radius: 26px; background: #051d1a; }
.gp.exchange, .gp.wallet { grid-column: 1 / -1; }
.gp.exchange { grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr); }
.gp.wallet { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); }
.gp.earn, .gp.create { grid-column: span 5; grid-template-rows: minmax(0, 1fr) auto; min-height: 604px; }
.gp.create { grid-column: span 7; }
.gp > header { position: absolute; z-index: 1; top: 24px; left: var(--pad); right: var(--pad); display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 16px; pointer-events: none; }
.gp h3, .mk-h h3 { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.gp > header p { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.gp-more { display: inline-flex; align-items: center; gap: 8px; height: 44px; margin-top: -6px; padding: 0 18px; border: 1px solid var(--hair-2); border-radius: 999px; background: var(--pop); color: var(--t1); font: 500 var(--fs-small) var(--font); cursor: pointer; pointer-events: auto; transition: background .2s, border-color .2s; }
.gp-more:hover { border-color: rgba(232, 246, 236, .32); background: #0d3631; }
.gp-more .icon { width: 14px; height: 14px; }
.gp-v { min-width: 0; min-height: 0; padding: 30px 20px 10px; }
.gp.earn .gp-v { padding: 48px 12px 6px; }
.gp.create .gp-v { padding-top: 40px; }
.gp:is(.earn, .create) .gp-v { contain: size; } /* the drawing takes the room that the list leaves */
.gp-v > :deep(svg) { height: 100%; }
.gp-l { display: grid; align-content: space-around; min-width: 0; padding: 10px 14px 14px; }
.gp.exchange .gp-l { padding: 18px 14px 18px 0; }
.gp.exchange .gp-v { height: 456px; padding: 44px 24px 16px; }
.gp.wallet .gp-v { order: 2; height: 352px; padding: 22px 16px 12px 0; }
.gp.wallet .gp-l { grid-template-columns: repeat(2, minmax(0, 1fr)); align-content: end; padding-top: 76px; }
.gp.create .gp-l { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.gp.wallet.odd .ga-r:first-child { grid-column: 1 / -1; }
.ga-r { position: relative; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; gap: 16px; width: 100%; min-height: 76px; padding: 12px 14px; border: 0; border-radius: 16px; background: none; color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background .2s; }
.ga-r.on, .ga-r:hover { background: rgba(232, 246, 236, .06); }
.ga-r > .sign { color: #8fc7b0; transition: color .2s; }
.ga-r.on > .sign { color: var(--lime); }
.r-t { display: grid; gap: 3px; min-width: 0; }
.r-t b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.r-t small, .r-s small { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.r-t small { text-wrap: pretty; }
.r-s small { text-wrap: balance; }
.r-s { display: grid; gap: 3px; justify-items: end; text-align: right; }
.r-s b { font: 500 var(--fs-body)/var(--lh-body) var(--font); letter-spacing: var(--ls-body); font-variant-numeric: tabular-nums; white-space: nowrap; }
.r-s.soon small { color: #f0d9a3; }
/* the app that leads its group */
.gp.wallet.odd .ga-r:first-child .r-t b { font-size: var(--fs-h3); letter-spacing: var(--ls-h3); }
.gp.exchange .ga-r:first-child, .gp.earn .ga-r:first-child { min-height: 104px; }
.gp.exchange .ga-r:first-child .r-t b, .gp.earn .ga-r:first-child .r-t b { font-size: var(--fs-h3); letter-spacing: var(--ls-h3); }
.gp.exchange .ga-r:first-child .r-s b, .gp.earn .ga-r:first-child .r-s b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }

.ah-last { padding-top: 56px; }
.mk-h { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 16px; }
.mk-h span { font-size: var(--fs-small); color: var(--t2); }
.mk-h b { font-weight: 500; color: var(--t1); }
.ah-made { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 32px; margin-top: 14px; }
.ah-made > a { display: grid; grid-template-columns: 34px minmax(0, 1fr); align-items: center; gap: 14px; min-height: 68px; border-top: 1px solid var(--line); color: var(--t1); }
.ah-made > a:hover b { text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; }
.ah-made span:last-child { display: grid; gap: 2px; min-width: 0; }
.ah-made b { overflow: hidden; font: 500 var(--fs-body)/var(--lh-body) var(--font); text-overflow: ellipsis; white-space: nowrap; }
.ah-made small { font-size: var(--fs-small); color: var(--t2); }
.m-pic { width: 34px; height: 34px; overflow: hidden; border-radius: 50%; }
.m-pic.nft, .m-pic.vesting { border-radius: 9px; }
.m-pic img { width: 100%; height: 100%; object-fit: cover; }
.lr { display: grid; grid-template-columns: auto 1fr 1fr 1fr; align-items: start; gap: 20px 56px; padding: 30px 0 20px; border-top: 1px solid var(--hair-2); }
.lr-1 { display: flex; align-items: center; gap: 16px; }
.lr-1 .btn { flex: none; height: 46px; padding: 0 20px; font-size: var(--fs-small); }
.lr span { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); text-wrap: pretty; }
.lr > a { display: grid; align-content: start; gap: 3px; min-height: 48px; color: var(--t1); }
.lr b { font: 500 var(--fs-body)/var(--lh-body) var(--display); letter-spacing: var(--ls-body); }
.lr > a:hover b { text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; }

/* first visit: the tour */
.ah-offer { position: fixed; left: max(20px, env(safe-area-inset-left, 0px)); bottom: calc(20px + env(safe-area-inset-bottom, 0px)); z-index: 60; display: flex; align-items: center; gap: 14px; max-width: min(430px, calc(100vw - 40px)); padding: 12px 12px 12px 22px; border-radius: 999px; border: 1px solid var(--hair-2); background: var(--pop); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .05), 0 30px 60px -24px rgba(0, 8, 7, .65); animation: ah-rise .4s ease-out; }
@keyframes ah-rise { from { opacity: 0; transform: translateY(16px); } }
.ah-offer-t { display: grid; min-width: 0; line-height: 1.35; }
.ah-offer-t b { font: 600 var(--fs-small) var(--font); color: var(--t1); }
.ah-offer-t small { font-size: var(--fs-small); color: var(--t3); }
.ah-offer .btn { height: 42px; padding: 0 20px; font-size: var(--fs-small); }
.ah-offer-x { display: grid; place-items: center; flex: none; width: 42px; height: 42px; margin-left: -6px; border: 0; border-radius: 50%; background: none; color: var(--t3); cursor: pointer; }
.ah-offer-x:hover { background: var(--fill-2); color: var(--t1); }
.ah-offer-x :deep(.icon) { width: 16px; height: 16px; }

@media (max-width: 1080px) {
  .ah-door { grid-template-columns: minmax(0, 1fr); }
  .lr { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .r-s { max-width: 150px; }
  .gp.earn, .gp.create { grid-column: 1 / -1; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: auto; min-height: 0; }
  .gp:is(.earn, .create) > header { right: 50%; display: block; }
  .gp.earn > header p, .gp.create .gp-more { margin-top: 6px; }
  .gp:is(.earn, .create) .gp-v { height: 356px; padding: 84px 0 16px 20px; }
  .gp.create .gp-l { grid-template-columns: minmax(0, 1fr); }
  .gp:is(.earn, .create) .gp-l { padding-left: 0; }
}
@media (max-width: 900px) {
  .ga { padding-top: 72px; }
  .gp.exchange, .gp.wallet { grid-template-columns: minmax(0, 1fr); }
  .gp.exchange .gp-v, .gp.wallet .gp-v { order: 0; height: 380px; padding: 34px 20px 10px; }
  .gp.exchange .gp-l, .gp.wallet .gp-l { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 6px 14px 14px; }
  .gp.exchange.odd .ga-r:first-child { grid-column: 1 / -1; }
  .ga-in { margin-top: 28px; }
  .ah-last { padding-top: 44px; }
  .ah-made { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ah-door.on { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  .ah-top { padding-top: 58px; padding-bottom: 28px; }
  .ah-kick { display: block; text-align: center; text-wrap: balance; }
  .ah-kick i { display: inline-block; margin-right: 9px; vertical-align: 1px; }
  .ah-door { gap: 22px; padding: 26px 20px 22px; border-radius: 22px; }
  .ah-say h2 { font-size: var(--fs-h2); }
  .ah-wl { grid-template-columns: minmax(0, 1fr); }
  .ah-w { min-height: 64px; }
  .ah-av { width: 48px; height: 48px; }
  .ah-bal { font-size: var(--fs-h3); }
  .ah-do > * { flex: 1; padding: 0 16px; }
  .ga-in { gap: 14px; margin-top: 24px; }
  .gp { --pad: 20px; }
  .gp.exchange, .gp.earn, .gp.create, .gp.wallet { grid-template-columns: minmax(0, 1fr); }
  .gp > header { position: static; flex-wrap: nowrap; align-items: center; min-height: 44px; padding: 14px 14px 0 20px; }
  .gp:is(.earn, .create) > header { display: flex; }
  .gp.earn > header { display: block; padding: 20px 20px 0; }
  .gp.earn > header p { margin-top: 4px; }
  .gp h3, .mk-h h3 { font-size: var(--fs-h3); }
  .gp.create .gp-more { flex: none; margin: 0; padding: 0 15px; }
  .gp-more .icon { display: none; }
  .gp.exchange .gp-v, .gp.earn .gp-v, .gp.create .gp-v, .gp.wallet .gp-v { height: min(222px, 60vw); padding: 0 8px; }
  .gp.exchange .gp-l, .gp.earn .gp-l, .gp.create .gp-l, .gp.wallet .gp-l { grid-template-columns: minmax(0, 1fr); padding: 6px; }
  .ga-r { gap: 14px; min-height: 62px; padding: 8px 14px; }
  .gp.exchange .ga-r:first-child, .gp.earn .ga-r:first-child { min-height: 84px; }
  .gp.exchange .ga-r:first-child .r-t b, .gp.earn .ga-r:first-child .r-t b { font-size: var(--fs-h3); }
  .gp.exchange .ga-r:first-child .r-s b, .gp.earn .ga-r:first-child .r-s b { font-size: var(--fs-h3); }
  .r-t b { font-size: var(--fs-body); }
  .r-s { max-width: 136px; }
  .r-s b { font-size: var(--fs-small); }
  .lr { gap: 18px 24px; }
  .lr-1 { flex-wrap: wrap; grid-column: 1 / -1; }
}
@media (max-width: 460px) { .ah-made, .lr { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 370px) {
  .gp h3 { font-size: var(--fs-h3); letter-spacing: var(--ls-h3); }
  .ga-r { gap: 11px; padding: 8px 10px; }
  .r-s { max-width: 106px; }
  .gp.exchange .ga-r:first-child .r-s b { font-size: var(--fs-body); }
  .ah-tl { justify-self: start; align-self: flex-start; text-align: left; }
  .gp.earn .ga-r:first-child .r-t b, .gp.earn .ga-r:first-child .r-s b { font-size: var(--fs-h3); }
}
@media (prefers-reduced-motion: reduce) { .ah-offer, .ah-door.ping { animation: none; } .rc-c, .ag { transition: none; } }
</style>
