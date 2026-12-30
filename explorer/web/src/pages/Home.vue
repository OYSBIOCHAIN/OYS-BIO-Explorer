<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import SearchBox from '../components/SearchBox.vue';
import Icon from '../components/Icon.vue';
import { appHref } from '../lib/net.js';
import AddToWallet from '../components/AddToWallet.vue';
import BlockLine from '../components/BlockLine.vue';
import MarketStrip from '../components/MarketStrip.vue';
import { BlockLink, TxLink } from '../components/Links.js';
import { EmptyState, NO_ANSWER } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { store, onBlock, onReorg, sym, chainName, isTestnet, feeVault, feeVaultAt } from '../lib/store.js';
import { areaChart } from '../lib/charts.js';
import { dayLabel, group, gwei, units } from '../lib/format.js';
import { isVaultTx, methodName } from '../lib/sigs.js';

const ROWS = { blocks: 8, txs: 8, read: 40 };
const stats = ref(null);
const vaultWei = ref(null); // balance of the fee vault; null until read (and on a network without one)
const blocks = ref([]);
const last50 = ref([]); // for the line of blocks
const txs = ref([]);
// Payments and contract calls between accounts. Operations of the private vault are not listed here: they are in their blocks, at
// their addresses and by their hash, and in the full list of the Transactions page.
const plainTxs = computed(() => txs.value.filter((t) => !isVaultTx(t)).slice(0, ROWS.txs));
const charts = ref(null);
const error = ref(null);
const newBlocks = ref(new Set());
const newTxs = ref(new Set());
const price = ref(null); // the price of the coin, from /api/prices
const dailyEl = ref(null);
let timers = [];
let gone = false;
let statTimer = 0;

async function loadVault() {
  const f = feeVault();
  if (!f) return;
  try {
    vaultWei.value = (await api(`/address/${f.address}`)).balance;
  } catch {
    // the card keeps the last balance it read
  }
}

async function loadAll() {
  const [s, bl, tx, ch] = await Promise.all([api('/stats'), api('/blocks?limit=50'), api(`/txs?limit=${ROWS.read}`), api('/charts')]);
  store.stats = s;
  stats.value = s;
  blocks.value = bl.blocks.slice(0, ROWS.blocks);
  last50.value = bl.blocks;
  txs.value = tx.txs;
  charts.value = ch;
  loadVault();
  if (!isTestnet()) api('/prices').then((p) => { price.value = p.assets && p.assets.oys ? p.assets.oys : null; }).catch(() => {});
}

function drawCharts() {
  const ch = charts.value;
  if (!ch) return;
  if (dailyEl.value) {
    areaChart(dailyEl.value, ch.daily.map((d) => ({
      label: dayLabel(d.day), value: d.count, tipLabel: dayLabel(d.day, true),
      tipValue: `${group(d.count)} transaction${d.count === 1 ? '' : 's'}`,
    })), { label: 'Transactions per day, last 14 days', xLabelEvery: 4 });
  }
}
watch(charts, () => nextTick(drawCharts));

const today = computed(() => (charts.value ? charts.value.daily[charts.value.daily.length - 1].count : null));

function mark(set, key) {
  set.value.add(key);
  setTimeout(() => set.value.delete(key), 1900);
}

onMounted(begin);
// without an answer the page asks again every 10 seconds, as its notice says
async function begin() {
  try {
    await loadAll();
    error.value = '';
  } catch (e) {
    error.value = NO_ANSWER.test(e.message) ? 'The server did not answer.' : e.message;
    if (!gone) timers.push(setTimeout(begin, 10000));
    return;
  }
  if (gone) return;
  await nextTick();
  drawCharts();
  timers.push(everySeen(async () => {
    try {
      const ch = await api('/charts'); // the chart is drawn again only when its numbers changed
      if (JSON.stringify(ch) !== JSON.stringify(charts.value)) charts.value = ch;
    } catch {
    }
  }, 15000));
}

const offBlock = onBlock((b) => {
  if (!stats.value) return;
  blocks.value = [b, ...blocks.value.filter((x) => x.number < b.number)].slice(0, ROWS.blocks);
  mark(newBlocks, b.hash);
  if (b.txs.length) {
    txs.value = [...b.txs.slice().reverse(), ...txs.value].slice(0, ROWS.read);
    b.txs.forEach((t) => mark(newTxs, t.hash));
  }
  clearTimeout(statTimer);
  statTimer = setTimeout(async () => {
    try {
      const st = await api('/stats');
      store.stats = st;
      stats.value = st;
      if (b.txs.length) loadVault();
    } catch {
    }
  }, 400);
});
const offReorg = onReorg(() => loadAll().catch(() => {}));

onBeforeUnmount(() => {
  gone = true;
  offBlock();
  offReorg();
  timers.forEach((x) => clearSeen(x));
  clearTimeout(statTimer);
});

const c = computed(() => (stats.value ? stats.value.consensus : null));

const head = computed(() => blocks.value[0] || null);
const period = computed(() => (store.stats ? store.stats.network.blockPeriod : 3));
const safeHead = computed(() => (c.value ? c.value.safeHead : null));
const behind = computed(() => (head.value && safeHead.value != null ? Math.max(0, head.value.number - safeHead.value) : null));
const supply = computed(() => (stats.value ? stats.value.network.totalSupply : null));
const oys = computed(() => {
  if (isTestnet()) return { big: 'No value', small: 'test coins' };
  const a = price.value;
  if (a && a.usd) return { big: `$${Number(a.usd).toFixed(2)}`, small: 'OysBio DeFi pool price' };
  if (a && a.referenceUsd) return { big: `$${Number(a.referenceUsd).toFixed(2)}`, small: 'reference, no market yet' };
  return { big: '…', small: '' };
});
</script>

<template>
  <div class="hb">
    <section class="wrap hb-top">
      <div class="hb-h">
        <h1>{{ chainName() }} Explorer</h1>
        <div class="hb-meta">
          <p class="hb-net" :class="{ test: isTestnet() }"><i /><span>{{ isTestnet() ? 'Testnet' : 'Mainnet' }}, chain ID <span class="hb-id">{{ store.stats ? store.stats.network.chainId : '…' }}</span></span></p>
          <AddToWallet compact />
        </div>
      </div>
      <div class="iv hb-search"><SearchBox id="hero-q" hint="Search by address, OysBio name, transaction hash, block, token or ENS name" short="Address, tx or block" /></div>
      <a class="hb-chat" :href="appHref('/chat')" data-test="home-chat"><Icon name="chat" /><span><b>OysBio Chat</b> Messages written into the chain, public or private. Every address page has a Messages tab.</span><em>Open Chat<Icon name="arrowRight" /></em></a>
      <div v-if="error" class="notice err" style="margin-top:20px"><b>{{ error }}</b><p style="margin:6px 0 0">The explorer cannot reach the chain right now. It retries on its own; reload in a moment.</p></div>
    </section>

    <BlockLine :blocks="last50" :safe="safeHead" :period="period" />

    <section class="wrap" aria-label="The network right now" data-test="live-seal">
      <div class="hb-box hb-sum">
        <dl>
          <div data-test="market-oys"><dt>{{ sym() }} price</dt><dd><b>{{ oys.big }}</b><small>{{ oys.small }}</small></dd></div>
          <div><dt>Transactions</dt><dd><RouterLink to="/txs">{{ stats ? group(stats.txCount) : '…' }}</RouterLink><small v-if="today != null">{{ group(today) }} today (UTC)</small></dd></div>
          <div><dt>Latest block</dt><dd><RouterLink :to="head ? `/block/${head.number}` : '/blocks'">{{ head ? group(head.number) : '…' }}</RouterLink><small v-if="stats && stats.avgBlockTime">one every {{ stats.avgBlockTime.toFixed(2) }} s</small></dd></div>
          <div><dt>Total supply</dt><dd><RouterLink to="/supply">{{ supply ? group(supply) : '…' }}</RouterLink><small>{{ sym() }}, fixed</small></dd></div>
          <div v-if="!stats || feeVaultAt(stats.head)"><dt>Gas price</dt><dd><RouterLink to="/stats">{{ stats ? gwei(stats.gasPrice) : '…' }}</RouterLink><small v-if="stats"><RouterLink :to="`/address/${feeVault().address}`" data-test="fee-vault">fee vault: {{ vaultWei == null ? '…' : units(vaultWei, 18, 4) }} {{ sym() }}</RouterLink></small></dd></div>
          <div v-else><dt>Gas price</dt><dd><RouterLink to="/stats">{{ gwei(stats.gasPrice) }}</RouterLink><small>per unit of gas</small></dd></div>
          <div><dt>Final block</dt><dd><RouterLink :to="safeHead != null ? `/block/${safeHead}` : '/status'">{{ safeHead != null ? group(safeHead) : '…' }}</RouterLink><small v-if="behind != null">{{ behind }} behind the latest</small></dd></div>
        </dl>
        <figure>
          <figcaption>Transactions in 14 days</figcaption>
          <div ref="dailyEl" class="hb-plot" />
        </figure>
      </div>
    </section>

    <section class="wrap hb-low"><MarketStrip /></section>

    <section class="wrap hb-lists">
      <div class="hb-box hb-blocks">
        <h2>Latest blocks<i v-if="head" :key="head.number" class="hb-tick" :style="{ animationDuration: period + 's' }" aria-hidden="true" /></h2>
        <ul v-if="stats">
          <li v-for="b in blocks" :key="b.hash" :class="{ new: newBlocks.has(b.hash) }">
            <div><BlockLink :n="b.number" /><small><Ago :ts="b.timestamp" /></small></div>
            <div><span>{{ b.txCount }} transaction{{ b.txCount === 1 ? '' : 's' }}</span><small>{{ group(b.gasUsed) }} gas used</small></div>
            <div class="f" :class="{ ok: safeHead != null && b.number <= safeHead }">{{ safeHead != null && b.number <= safeHead ? 'Final' : 'Becoming final' }}</div>
          </li>
        </ul>
        <ul v-else aria-hidden="true"><li v-for="i in ROWS.blocks" :key="i"><div><span class="n-ph" style="width:74px;height:11px" /></div><div><span class="n-ph" style="width:150px;height:11px" /></div></li></ul>
        <RouterLink class="hb-all" to="/blocks">View all blocks</RouterLink>
      </div>
      <div class="hb-box hb-txs">
        <h2>Latest transactions</h2>
        <ul v-if="stats && plainTxs.length">
          <li v-for="t in plainTxs" :key="t.hash" :class="{ new: newTxs.has(t.hash) }">
            <div><TxLink :hash="t.hash" /><small><Ago :ts="t.timestamp" /></small></div>
            <div class="p"><span><em>From</em><Addr :address="t.from" /></span><span><em>To</em><Addr v-if="t.to" :address="t.to" /><template v-else>New contract</template></span></div>
            <div><b>{{ units(t.value, 18, 4) }} {{ sym() }}</b><small>{{ methodName(t) }}</small></div>
          </li>
        </ul>
        <EmptyState v-else-if="stats" title="No transactions yet" :sub="`Send ${sym()} from any wallet and it shows up here within a block.`" />
        <ul v-else aria-hidden="true"><li v-for="i in ROWS.txs" :key="i"><div><span class="n-ph" style="width:130px;height:11px" /></div><div><span class="n-ph" style="width:150px;height:11px" /></div></li></ul>
        <RouterLink class="hb-all" to="/txs">View all transactions</RouterLink>
      </div>
    </section>

  </div>
</template>

<style>
/* The explorer's home page, in the order people know from other explorers: search, the network in figures, the market, the
   newest blocks and transactions. Only this page uses these names. */
html.night .hb { padding-bottom: 10px; }
html.night .hb h1, html.night .hb h2 { margin: 0; font-family: var(--display); font-weight: 500; color: var(--t1); }
html.night .hb h1 { font-size: var(--fs-h1); line-height: var(--lh-h1); letter-spacing: var(--ls-h1); }
html.night .hb h2 { font-size: var(--fs-h3); line-height: var(--lh-h3); letter-spacing: var(--ls-h3); }
html.night .hb small { display: block; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
html.night .hb-box { min-width: 0; border: 1px solid var(--hair-2); border-radius: 18px; background: rgba(232, 246, 236, .022); }
html.night .hb-top { padding-top: 62px; }
html.night .hb-h { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 24px; margin-bottom: 24px; }
html.night .hb-net { display: inline-flex; align-items: center; gap: 9px; margin: 0; font-size: var(--fs-small); color: var(--t2); }
html.night .hb-id { display: inline-block; min-width: 2.95em; } /* the place of the number, so the row does not break anew when it arrives */
html.night .hb-net i { width: 7px; height: 7px; border-radius: 50%; background: var(--lime); }
html.night .hb-net.test i { background: #f0d9a3; }
html.night .hb-search { border-radius: 18px; }
html.night .hb-chat { display: flex; align-items: center; gap: 12px 14px; margin-top: 14px; padding: 12px 16px; border: 1px solid rgba(201, 242, 107, .24); border-radius: 14px; background: rgba(201, 242, 107, .05); color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); text-decoration: none; transition: border-color .2s; }
html.night .hb-chat:hover { border-color: rgba(201, 242, 107, .5); }
html.night .hb-chat > .icon { flex: none; width: 18px; height: 18px; color: #c9f26b; }
html.night .hb-chat span { flex: 1; min-width: 0; }
html.night .hb-chat b { margin-right: 6px; font-weight: 600; color: var(--t1); }
html.night .hb-chat em { display: inline-flex; align-items: center; gap: 6px; flex: none; font-style: normal; font-weight: 600; color: #c9f26b; white-space: nowrap; }
html.night .hb-chat em .icon { width: 13px; height: 13px; }
@media (max-width: 640px) { html.night .hb-chat { flex-wrap: wrap; } html.night .hb-chat { align-items: flex-start; } html.night .hb-chat span { flex-basis: calc(100% - 32px); } html.night .hb-chat em { margin-left: 32px; } html.night .hb-chat b { display: block; } }
html.night .hb-search .search { height: 66px; gap: 14px; padding: 0 9px 0 22px; border: 0; border-radius: 18px; background: none; box-shadow: none; }
html.night .hb-search .search:focus-within { box-shadow: inset 0 0 0 2px #0c5f5a; }
html.night .hb-search .search .icon { width: 20px; height: 20px; color: #5f736b; }
html.night .hb-search .search input { text-overflow: ellipsis; font: 400 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); color: #072e2b; }
html.night .hb-search .search input::placeholder { color: #5f736b; }
html.night .hb-search .search kbd { padding: 4px 9px; border-radius: 8px; border-color: #dbe4d4; font: 500 var(--fs-mono) var(--mono); color: #5f736b; }
html.night .hb-search .search button { height: 48px; padding: 0 26px; border-radius: 12px; background: #072e2b; color: #fff; font: 600 var(--fs-body) var(--font); box-shadow: none; }
html.night .hb-search .search button:hover { background: #0c5f5a; }

html.night .hb-sum { display: grid; grid-template-columns: minmax(0, 1.9fr) minmax(0, 1fr); }
html.night .hb-sum dl { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; }
html.night .hb-sum dl > div { padding: 24px 24px 23px; border-right: 1px solid var(--hair); }
html.night .hb-sum dl > div:nth-child(n + 4) { border-top: 1px solid var(--hair); }
html.night .hb-sum dt { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
html.night .hb-sum dd { margin: 5px 0 0; }
html.night .hb-sum dd > :is(a, b) { display: block; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); font-variant-numeric: tabular-nums; white-space: nowrap; transition: color .2s; }
html.night .hb-sum dd a:hover { color: var(--mint); }
html.night .hb-sum dd small { margin-top: 4px; }
html.night .hb-sum dd small a { color: inherit; border-bottom: 1px solid var(--hair-2); }
html.night .hb-sum figure { min-width: 0; margin: 0; padding: 24px 22px 10px 24px; }
html.night .hb-sum figcaption { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
html.night .hb-plot { min-height: 170px; margin-top: 8px; }

html.night .hb-lists { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; padding-top: 22px; }
html.night .hb-lists h2 { padding: 19px 24px 17px; border-bottom: 1px solid var(--hair-2); }
html.night .hb-blocks h2 { position: relative; }
html.night .hb-tick { position: absolute; left: 0; right: 0; bottom: -1px; height: 1px; background: linear-gradient(90deg, rgba(169, 233, 201, 0), #a9e9c9); transform-origin: left center; animation: seal-fill linear both; }
html.night .hb-lists ul { list-style: none; margin: 0; padding: 0; }
html.night .hb-lists li { position: relative; display: grid; align-items: center; gap: 6px 20px; height: 68px; padding: 0 24px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
html.night .hb-lists li + li::before { content: ""; position: absolute; left: 24px; right: 24px; top: 0; height: 1px; background: var(--hair); }
html.night .hb-lists li > div { min-width: 0; }
html.night .hb-lists li > div:last-child { text-align: right; }
html.night .hb-blocks li { grid-template-columns: 112px minmax(0, 1fr) auto; }
html.night .hb-blocks ul { height: 544px; overflow: hidden; }
html.night .hb-blocks .f { font-size: var(--fs-small); color: var(--t3); transition: color .8s; }
html.night .hb-blocks .f.ok { color: var(--mint); }
html.night .hb-blocks li a { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; }
html.night .hb-txs li { grid-template-columns: minmax(150px, max-content) minmax(0, 1fr) auto; }
html.night .hb-txs li > div:first-child a { white-space: nowrap; }
html.night .hb-txs li > div:last-child small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
html.night .hb-txs li .p { display: grid; gap: 3px; font-size: var(--fs-small); }
html.night .hb-txs li .p > span { display: flex; align-items: center; gap: 8px; min-width: 0; }
html.night .hb-txs .p .addr { flex: 1; min-width: 0; }
html.night .hb-txs .p .addr a { min-width: 0; max-width: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
html.night .hb-txs em { flex: none; width: 34px; font-style: normal; color: var(--t3); }
html.night .hb-txs b { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; white-space: nowrap; }
/* a new row lights up and fades: the light is a layer of its own that only changes its opacity, so the fade costs no repaint */
@keyframes hb-new { from { opacity: 1; } to { opacity: 0; } }
html.night .hb-lists li.new { isolation: isolate; }
html.night .hb-lists li.new::after { content: ""; position: absolute; inset: 0; z-index: -1; background: rgba(169, 233, 201, .13); pointer-events: none; animation: hb-new 1.8s ease-out both; }
html.night .hb-all { display: flex; align-items: center; justify-content: center; height: 56px; border-top: 1px solid var(--hair-2); font-size: var(--fs-small); font-weight: 500; color: var(--t2); transition: color .2s, background .2s; }
html.night .hb-all:hover { color: var(--t1); background: rgba(232, 246, 236, .03); }

/* the market sits right under the summary box, above the lists; same gap as the lists, 22 px (14 px on a phone) */
html.night .hb-low { padding-top: 22px; }
html.night .hb .mkt { margin: 0; border: 1px solid var(--hair-2); border-radius: 18px; background: rgba(232, 246, 236, .022); box-shadow: none; }
html.night .hb .mkt-h { min-height: 58px; border-bottom-color: var(--hair-2); }
html.night .hb .mkt-k { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); text-transform: none; color: var(--t1); }
html.night .hb .mkt-src { font-family: var(--font); font-size: var(--fs-small); }
html.night .hb .mkt-t { font-family: var(--font); font-size: var(--fs-small); }
html.night .hb .mkt-p { font-size: var(--fs-h3); }
html.night .hb .mkt-row { grid-template-columns: repeat(5, minmax(0, 1fr)); }
/* add to wallet: a small pair of buttons next to the network line; the values open in a card under them */
html.night .hb-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; }
html.night .hb-h { position: relative; align-items: center; }
/* the card hangs from the title row, not from the buttons: when they wrap under the title it still never runs off the page */
html.night .hb .atw-compact { position: static; margin: 0; }
html.night .hb .atw-compact .atw-row { gap: 6px; }
html.night .hb .atw-compact .btn { height: 36px; padding: 0 14px; border-radius: 999px; font-size: var(--fs-small); font-weight: 500; gap: 8px; }
html.night .hb .atw-compact .atw-main { border-color: var(--hair-2); background: var(--fill); color: var(--t1); }
html.night .hb .atw-compact .atw-main:hover:not(:disabled) { border-color: rgba(232, 246, 236, .34); background: var(--fill-2); color: var(--t1); }
html.night .hb .atw-compact .atw-main img { width: 16px; height: 16px; }
html.night .hb .atw-compact .atw-name { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
html.night .hb .atw-compact .atw-ghost { margin-right: -10px; border-color: transparent; background: none; color: var(--t2); padding: 0 10px; }
html.night .hb .atw-compact .atw-ghost:hover { border-color: var(--hair-2); background: none; color: var(--t1); }
html.night .hb .atw-compact .atw-ghost .icon { width: 14px; height: 14px; transition: transform .2s; }
html.night .hb .atw-compact .atw-ghost .icon.flip { transform: rotate(180deg); }
html.night .hb .atw-compact .atw-details { position: absolute; z-index: 30; top: calc(100% + 10px); right: 0; width: min(470px, 100%); max-width: none; margin: 0; padding: 16px 18px 6px; border: 1px solid var(--hair-2); border-radius: 18px; background: #0a2925; box-shadow: 0 30px 60px -24px rgba(0, 8, 7, .65); }
html.night .hb .atw-compact .atw-details p { margin: 0 0 8px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
html.night .hb .atw-compact .atw-details dl > div { grid-template-columns: 128px minmax(0, 1fr); gap: 10px; padding: 7px 0; border-top-color: var(--hair); }
html.night .hb .atw-compact .atw-details dt { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
html.night .hb .atw-compact .atw-details dd .mono { font-size: var(--fs-mono); color: var(--t1); }
html.night .hb .atw-compact .atw-copy { width: 30px; height: 30px; border: 0; border-radius: 8px; color: var(--t3); }
html.night .hb .atw-compact .atw-copy:hover { background: var(--fill-2); color: var(--t1); }
html.night .hb .atw-compact .atw-others { margin: 4px 0 0; padding: 10px 0; border-top-color: var(--hair); color: var(--t3); }
html.night .hb .atw-compact .atw-others button { color: var(--t1); font-weight: 500; text-decoration-color: var(--link); }

@media (max-width: 1180px) {
  html.night .hb .mkt-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* two prices a row: no second line along the box edge, and a line between the rows as on a phone */
  html.night .hb .mkt-c:nth-child(odd) { border-left: 0; }
  html.night .hb .mkt-c:nth-child(even) { border-left: 1px solid var(--border); }
  html.night .hb .mkt-c:nth-child(n + 3) { border-top: 1px solid var(--border); }
  html.night .hb-sum { grid-template-columns: minmax(0, 1fr); }
  html.night .hb-sum dl > div:nth-child(3n) { border-right: 0; }
  html.night .hb-sum figure { border-top: 1px solid var(--hair); }
  html.night .hb-lists { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  html.night .hb-top { padding-top: 40px; }
  html.night .hb-h { margin-bottom: 20px; }
  html.night .hb-search .search { height: 60px; padding: 0 7px 0 18px; }
  html.night .hb-search .search kbd { display: none; }
  html.night .hb-search .search button { height: 46px; padding: 0 18px; }
  html.night .hb-search .search input { font-size: var(--fs-body); }
  html.night .hb-sum dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  html.night .hb-sum dl > div { padding: 17px 18px; }
  html.night .hb-sum dl > div:nth-child(3n) { border-right: 1px solid var(--hair); }
  html.night .hb-sum dl > div:nth-child(2n) { border-right: 0; }
  html.night .hb-sum dl > div:nth-child(n + 3) { border-top: 1px solid var(--hair); }
  html.night .hb-sum figure { padding: 18px 16px 8px; }
  html.night .hb-lists { padding-top: 14px; gap: 14px; }
  html.night .hb-lists h2 { padding: 16px 18px 14px; }
  html.night .hb-lists li { padding: 0 18px; }
  html.night .hb-lists li + li::before { left: 18px; right: 18px; }
  html.night .hb-blocks li { grid-template-columns: 92px minmax(0, 1fr) auto; gap: 6px 12px; font-size: var(--fs-small); }
  html.night .hb-blocks .f { max-width: 66px; line-height: 1.3; }
  html.night .hb-txs li { grid-template-columns: max-content minmax(0, 1fr); height: auto; padding: 14px 18px; }
  html.night .hb-txs li .p { grid-row: 2; grid-column: 1 / -1; }
  html.night .hb-low { padding-top: 14px; }
  html.night .hb-h { align-items: flex-start; flex-direction: column; }
  html.night .hb .atw-compact .btn { height: 40px; }
  html.night .hb .atw-compact .atw-details { left: 0; right: 0; width: auto; }
  html.night .hb .atw-compact .atw-details dl > div { grid-template-columns: 1fr; gap: 2px; }
  html.night .hb .atw-compact .atw-ghost { margin-right: 0; }
  html.night .hb .atw-compact .atw-copy { width: 40px; height: 40px; margin: -5px -5px -5px auto; }
  html.night .hb .atw-compact .atw-others { padding: 0; }
  html.night .hb .atw-compact .atw-others button { padding: 12px 0; }
}
@media (prefers-reduced-motion: reduce) { html.night .hb-tick { display: none; } }
@media (max-width: 360px) {
  html.night .hb-blocks li { grid-template-columns: 82px minmax(0, 1fr) auto; column-gap: 6px; padding: 0 14px; white-space: nowrap; }
  html.night .hb-blocks .f { white-space: normal; }
  /* the whole supply fits its tile */
  html.night .hb-sum dl > div { padding-inline: 16px; }
  html.night .hb-sum dd > :is(a, b) { font-size: 18px; }
}
</style>
