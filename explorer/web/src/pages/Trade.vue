<script setup>
// Trade: one market at a time, with its price chart, recent trades and a buy/sell ticket. Orders fill at once against
// the pool (market orders); there is no order book.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SwapTicket from '../components/SwapTicket.vue';
import PriceChart from '../components/PriceChart.vue';
import TokenIcon from '../components/TokenIcon.vue';
import DexClosed from '../components/DexClosed.vue';
import Icon from '../components/Icon.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { dex, loadDex, loadAccount, showToken, symbolOf, pairLabel, num, money, percent, fromUnits } from '../lib/dex.js';
import { api } from '../lib/api.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { ago, short } from '../lib/format.js';
import { explorerHref } from '../lib/net.js';

const route = useRoute();
const router = useRouter();
const pairAddr = ref('');
const interval = ref(3600);
const candles = ref([]);
const trades = ref([]);
const listOpen = ref(false);
const INTERVALS = [[900, '15m'], [3600, '1h'], [14400, '4h'], [86400, '1d']];

const pools = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)) : []));
const pool = computed(() => pools.value.find((p) => p.address === pairAddr.value) || null);
const valueUnit = computed(() => (isTestnet() ? 'tUSD' : '$'));
const qSym = computed(() => (pool.value ? symbolOf(pool.value.quote) : ''));
const bSym = computed(() => (pool.value ? symbolOf(pool.value.base) : ''));
const reserveOf = (p, a) => fromUnits(a === p.token0 ? p.reserve0 : p.reserve1, a === p.token0 ? p.token0Decimals : p.token1Decimals);

function pickDefault() {
  if (!pools.value.length) return;
  const q = String(route.query.pair || '').toLowerCase();
  const hit = pools.value.find((p) => p.address === q || pairLabel(p).toLowerCase().replace('/', '-') === q);
  // without a choice: the native coin against a stable coin, the market most people look for first
  const home = pools.value.find((p) => p.base === dex.info.woys && /USD/i.test(symbolOf(p.quote)));
  pairAddr.value = (hit || home || pools.value[0]).address;
}
function choose(p) {
  pairAddr.value = p.address;
  listOpen.value = false;
  router.replace({ query: { pair: pairLabel(p).replace('/', '-') } });
}
async function loadMarket() {
  if (!pool.value) return;
  const [c, t] = await Promise.all([
    api(`/swap/candles?pair=${pool.value.address}&interval=${interval.value}&limit=${interval.value >= 86400 ? 90 : 120}`).catch(() => null),
    api(`/swap/trades?pair=${pool.value.address}&limit=40`).catch(() => null),
  ]);
  if (c) candles.value = c.candles;
  if (t) trades.value = t.trades;
}
async function refresh() {
  await loadDex();
  await loadMarket();
}
async function afterTrade() {
  await loadMarket();
}
let timer;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await loadDex();
  pickDefault();
  await loadMarket();
  await loadAccount().catch(() => {});
  timer = setInterval(refresh, 10000);
});
onBeforeUnmount(() => clearInterval(timer));
watch([pairAddr, interval], loadMarket);
watch(() => wallet.account, () => loadAccount().catch(() => {}));
const onDoc = (e) => { if (listOpen.value && !e.target.closest('.tr-pick')) listOpen.value = false; };
onMounted(() => document.addEventListener('click', onDoc));
onBeforeUnmount(() => document.removeEventListener('click', onDoc));
</script>

<template>
  <div>
    <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Trade']" title="Trade" sub="Buy and sell against the pools at the live price. Every order fills at once; the chart and trades below come straight from the chain." />
    <div class="wrap pg-wrap">
      <Loading v-if="!dex.info && !dex.error" />
      <ErrorState v-else-if="dex.error" :message="dex.error" />
      <DexClosed v-else-if="!dex.info.enabled" what="Trading" page="trade" />
      <template v-else-if="pool">
        <p v-if="isTestnet()" class="dx-test"><b>Testnet.</b> Test assets with no value; prices come from the test pools only.</p>
        <div class="tr-top">
          <div class="tr-pick">
            <button type="button" class="tr-pair" :aria-expanded="listOpen" data-test="pair-btn" @click="listOpen = !listOpen">
              <span class="dx-icons"><TokenIcon :token="showToken(pool.base)" :size="30" /><TokenIcon :token="showToken(pool.quote)" :size="30" /></span>
              <b>{{ pairLabel(pool) }}</b><Icon name="chevD" />
            </button>
            <div v-if="listOpen" class="tr-list" role="listbox" aria-label="Markets">
              <button v-for="p in pools" :key="p.address" type="button" role="option" :aria-selected="p.address === pool.address" :data-pool="pairLabel(p)" @click="choose(p)">
                <span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="20" /><TokenIcon :token="showToken(p.quote)" :size="20" /></span><b>{{ pairLabel(p) }}</b></span>
                <span class="mono">{{ num(p.price) }}</span>
              </button>
            </div>
          </div>
          <div class="tr-price">
            <b class="mono" data-test="price">{{ num(pool.price) }}</b><span>{{ qSym }}</span>
            <em :class="pool.change24h > 0 ? 'up' : pool.change24h < 0 ? 'down' : ''">{{ pool.change24h == null ? 'no trades 24h ago' : (pool.change24h > 0 ? '+' : '') + percent(pool.change24h) + ' 24h' }}</em>
          </div>
          <dl class="tr-stats">
            <div><dt>24h volume</dt><dd class="mono">{{ num(pool.volume24h, 2) }} {{ qSym }}</dd></div>
            <div><dt>Liquidity</dt><dd class="mono">{{ money(pool.liquidityUsd, valueUnit) }}</dd></div>
            <div><dt>24h trades</dt><dd class="mono">{{ pool.trades24h }}</dd></div>
            <div><dt>Pool fee</dt><dd class="mono">0.30%</dd></div>
          </dl>
        </div>

        <div class="tr">
          <section class="tr-chart">
            <div class="tr-iv" role="tablist" aria-label="Candle interval">
              <button v-for="[s, l] in INTERVALS" :key="s" type="button" role="tab" :aria-selected="interval === s" :class="{ on: interval === s }" @click="interval = s">{{ l }}</button>
              <span class="tr-unit">Price in {{ qSym }} per {{ bSym }}</span>
            </div>
            <PriceChart :candles="candles" :interval="interval" :unit="qSym" />
          </section>
          <aside class="card tr-ticket"><SwapTicket mode="trade" :base="pool.base" :quote="pool.quote" @done="afterTrade" /></aside>
        </div>

        <section class="dx-sec">
          <div class="dx-sec-h"><h2 class="dx-h2">Recent trades</h2><span>{{ pairLabel(pool) }} · newest first</span></div>
          <p v-if="!trades.length" class="dx-empty">No trades in this pool yet.</p>
          <table v-else class="dx-table" data-test="trades">
            <thead><tr><th>Time</th><th>Side</th><th class="r">Price ({{ qSym }})</th><th class="r">Amount ({{ bSym }})</th><th class="r hide-s">Total ({{ qSym }})</th><th class="r hide-s">Transaction</th></tr></thead>
            <tbody>
              <tr v-for="t in trades" :key="t.tx + t.block + t.price">
                <td>{{ t.ts ? ago(t.ts) : '—' }}</td>
                <td :class="t.side === 'buy' ? 'up' : 'down'">{{ t.side === 'buy' ? 'Buy' : 'Sell' }}</td>
                <td class="r mono">{{ num(t.price) }}</td>
                <td class="r mono">{{ num(t.base) }}</td>
                <td class="r mono hide-s">{{ num(t.quote) }}</td>
                <td class="r hide-s"><a class="mono" :href="explorerHref(`/tx/${t.tx}`)">{{ short(t.tx, 6, 4) }}</a></td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="dx-sec">
          <div class="dx-sec-h"><h2 class="dx-h2">This pool</h2><span>Constant product, x · y = k</span></div>
          <dl class="tr-pool">
            <div><dt>{{ symbolOf(pool.base) }} in the pool</dt><dd class="mono">{{ num(reserveOf(pool, pool.base)) }}</dd></div>
            <div><dt>{{ symbolOf(pool.quote) }} in the pool</dt><dd class="mono">{{ num(reserveOf(pool, pool.quote)) }}</dd></div>
            <div><dt>Pool contract</dt><dd><a class="mono" :href="explorerHref(`/address/${pool.address}`)">{{ short(pool.address, 8, 6) }}</a></dd></div>
            <div><dt>How the price moves</dt><dd>Each buy makes the next one dearer, each sell cheaper. Large orders move the price more: the ticket shows the impact before you sign.</dd></div>
          </dl>
        </section>
      </template>
      <p v-else class="dx-empty" data-test="no-pools">No markets yet. A market opens when someone makes the first deposit for two tokens: <RouterLink to="/liquidity">add liquidity</RouterLink>.</p>
    </div>
  </div>
</template>

<style scoped>
.tr-top { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: 18px 36px; align-items: center; padding-bottom: 20px; border-bottom: 1px solid var(--border-strong); }
.tr-pick { position: relative; }
.tr-pair { display: inline-flex; align-items: center; gap: 12px; height: 52px; padding: 0 14px 0 10px; border-radius: 14px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
.tr-pair b { font: 600 20px var(--display); letter-spacing: -0.02em; }
.tr-list { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; width: 300px; max-height: 360px; overflow: auto; padding: 6px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); box-shadow: var(--shadow); }
.tr-list button { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 9px 10px; border: 0; border-radius: 10px; background: none; color: var(--text); cursor: pointer; }
.tr-list button:hover, .tr-list button[aria-selected="true"] { background: var(--surface-2); }
.tr-price { display: grid; grid-template-columns: auto auto; align-items: baseline; column-gap: 8px; }
.tr-price b { font: 600 36px/1.05 var(--display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.tr-price span { color: var(--text-3); font-size: 14px; }
.tr-price em { grid-column: 1 / -1; font-style: normal; font-size: 13px; color: var(--text-3); }
.tr-price em.up { color: var(--ok); }
.tr-price em.down { color: var(--bad); }
.tr-stats { margin: 0; display: grid; grid-template-columns: repeat(4, minmax(0, auto)); justify-content: end; gap: 6px 32px; }
.tr-stats dt { color: var(--text-3); font-size: 12px; }
.tr-stats dd { margin: 2px 0 0; font-size: 14px; color: var(--text); }
.tr { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 28px 32px; align-items: start; margin-top: 22px; }
.tr-chart { min-width: 0; }
.tr-iv { display: flex; align-items: center; gap: 4px; margin-bottom: 12px; }
.tr-iv button { height: 30px; padding: 0 12px; border: 1px solid transparent; border-radius: 8px; background: none; color: var(--text-2); font: 600 12.5px var(--font); cursor: pointer; }
.tr-iv button.on { border-color: var(--border); background: var(--surface); color: var(--text); }
.tr-unit { margin-left: auto; color: var(--text-3); font-size: 12px; }
.tr-ticket { padding: 18px; border-radius: 22px; }
.tr-pool { margin: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px 32px; padding-top: 18px; }
.tr-pool dt { color: var(--text-3); font-size: 12.5px; }
.tr-pool dd { margin: 4px 0 0; font-size: 14px; line-height: 1.55; }
.dx-table td.up, .dx-table td.down { font-weight: 600; }
@media (max-width: 1100px) {
  .tr-top { grid-template-columns: auto minmax(0, 1fr); }
  .tr-stats { grid-column: 1 / -1; justify-content: start; }
  .tr { grid-template-columns: minmax(0, 1fr); }
  .tr-ticket { max-width: 560px; }
  .tr-pool { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .tr-top { grid-template-columns: minmax(0, 1fr); }
  .tr-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tr-price b { font-size: 30px; }
  .tr-pool { grid-template-columns: minmax(0, 1fr); }
  .tr-ticket { padding: 12px; border-radius: 18px; }
}
</style>
