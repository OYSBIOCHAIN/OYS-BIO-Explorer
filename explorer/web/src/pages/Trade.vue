<script setup>
// Trade: one market at a time, with its price chart, recent trades and a buy/sell ticket. Orders fill at once against
// the pool (market orders); there is no order book.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SwapTicket from '../components/SwapTicket.vue';
import PriceChart from '../components/PriceChart.vue';
import TokenIcon from '../components/TokenIcon.vue';
import DexClosed from '../components/DexClosed.vue';
import DexFault from '../components/DexFault.vue';
import Icon from '../components/Icon.vue';
import PoolPiles from '../components/PoolPiles.vue';
import PoolTake from '../components/PoolTake.vue';
import '../styles/dexdesk.css';
import { PageHead } from '../components/Ui.js';
import { dex, loadDex, loadAccount, showToken, symbolOf, pairLabel, num, money, percent, fromUnits, lpFee, tokenOf, isTrustedPool } from '../lib/dex.js';
import { pickPool, marketQuery } from '../lib/dex-guard.js';
import { api } from '../lib/api.js';
import { wallet, restoreAccount } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { ago, short } from '../lib/format.js';
import { net, explorerHref } from '../lib/net.js';

const route = useRoute();
const router = useRouter();
const pairAddr = ref('');
const interval = ref(3600);
const candles = ref([]);
const trades = ref([]);
// which market (and interval) the candles and the trades belong to: under another market's name they are not shown
const chartOf = ref('');
const tradesOf = ref('');
const listOpen = ref(false);
const allTrades = ref(false);
const testnetTrade = computed(() => { const n = net.list.find((x) => x.testnet && x.key !== net.key); return n ? `${n.path}/trade` : ''; });
const INTERVALS = [[900, '15m'], [3600, '1h'], [14400, '4h'], [86400, '1d']];

const pools = computed(() => (dex.info && dex.info.enabled ? dex.info.pairs.filter((p) => !p.empty).sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)) : []));
const pool = computed(() => pools.value.find((p) => p.address === pairAddr.value) || null);
const chartNow = computed(() => !!pool.value && chartOf.value === `${pool.value.address}:${interval.value}`);
const tradesNow = computed(() => !!pool.value && tradesOf.value === pool.value.address);
const valueUnit = computed(() => (isTestnet() ? 'tUSD' : '$'));
const qSym = computed(() => (pool.value ? symbolOf(pool.value.quote) : ''));
const bSym = computed(() => (pool.value ? symbolOf(pool.value.base) : ''));
const reserveOf = (p, a) => fromUnits(a === p.token0 ? p.reserve0 : p.reserve1, a === p.token0 ? p.token0Decimals : p.token1Decimals);

// ?pair= with an address opens that pool; a label ("oys-usdc") and the default only pick pools whose two tokens are on the OysBio
// list: anyone can create a pool of look-alike tokens. Without one the page asks the visitor to choose.
function pickDefault() {
  if (!pools.value.length) return;
  const p = pickPool(pools.value, route.query.pair, { label: pairLabel, tokenOf, woys: dex.info.woys, quoteSymbol: (x) => symbolOf(x.quote) });
  pairAddr.value = p ? p.address : '';
}
function choose(p) {
  pairAddr.value = p.address;
  allTrades.value = false;
  listOpen.value = false;
  // a name only where it opens this market again
  router.replace({ query: { pair: marketQuery(p, pools.value, { label: pairLabel, tokenOf, woys: dex.info.woys }) } });
}
async function loadMarket() {
  if (!pool.value) return;
  const at = pool.value.address, every = interval.value;
  const [c, t] = await Promise.all([
    api(`/swap/candles?pair=${pool.value.address}&interval=${interval.value}&limit=${interval.value >= 86400 ? 90 : 120}`).catch(() => null),
    api(`/swap/trades?pair=${pool.value.address}&limit=40`).catch(() => null),
  ]);
  // another market or interval was chosen meanwhile: this answer belongs to the one before
  if (!pool.value || pool.value.address !== at || interval.value !== every) return;
  if (c) { candles.value = c.candles; chartOf.value = `${at}:${every}`; }
  if (t) { trades.value = t.trades; tradesOf.value = at; }
}
let placed = false; // the market is chosen once, when the exchange first answers
async function refresh() {
  await loadDex();
  const first = !placed && !!dex.info;
  if (first) {
    placed = true;
    pickDefault();
  }
  await loadMarket();
  if (first) await loadAccount().catch(() => {});
}
async function afterTrade() {
  await loadMarket();
}
let timer;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await refresh();
  timer = everySeen(refresh, 10000);
});
onBeforeUnmount(() => clearSeen(timer));
watch([pairAddr, interval], loadMarket);
watch(() => wallet.account, () => loadAccount().catch(() => {}));
const onDoc = (e) => { if (listOpen.value && !e.target.closest('.tr-pick')) listOpen.value = false; };
onMounted(() => document.addEventListener('click', onDoc));
onBeforeUnmount(() => document.removeEventListener('click', onDoc));
</script>

<template>
<div class="dx dq">
    <div class="wrap desk pg-wrap dq-desk">
      <PageHead :crumbs="[{ to: '/trade', label: 'OysBio DeFi' }, 'Trade']" title="Trade" quiet="at the live pool price." sub="Every order fills at once against the pool. The chart and the trades are read from the chain.">
        <template #after><p v-if="isTestnet()" class="dq-test"><b>Testnet.</b> Test assets with no value; prices come from the test pools only.</p></template>
      </PageHead>
      <div v-if="!dex.info && !dex.error" class="pg-deal tr-deal" aria-busy="true">
        <section class="card pg-win tr-hold"><i class="skeleton"></i><i class="skeleton"></i></section>
        <section class="card iv pg-act dx-ticket dq-wait" aria-hidden="true"><i></i><i></i><i></i><i></i></section>
      </div>
      <div v-else-if="dex.error" class="pg-deal tr-deal">
        <section class="card pg-win dx-win tr-none"><p class="dq-say"><b>How a pool sets its price.</b> Move the slider to see it on an example.</p><PoolTake /></section>
        <DexFault :message="dex.error" :read="refresh" />
      </div>
      <DexClosed v-else-if="!dex.info.enabled" what="Trading" page="trade" />
      <template v-else-if="pool">
        <section class="card tr-top" aria-label="Market">
          <div class="tr-mk">
            <div class="tr-pick">
              <button type="button" class="tr-pair" :aria-expanded="listOpen" data-test="pair-btn" @click="listOpen = !listOpen">
                <span class="dx-icons"><TokenIcon :token="showToken(pool.base)" :size="30" /><TokenIcon :token="showToken(pool.quote)" :size="30" /></span>
                <b>{{ pairLabel(pool) }}</b><Icon name="chevD" />
              </button>
              <div v-if="listOpen" class="tr-list" role="listbox" aria-label="Markets">
                <button v-for="p in pools" :key="p.address" type="button" role="option" :aria-selected="p.address === pool.address" :data-pool="pairLabel(p)" @click="choose(p)">
                  <span class="dx-pair"><span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="22" /><TokenIcon :token="showToken(p.quote)" :size="22" /></span><b>{{ pairLabel(p) }}</b><small v-if="!isTrustedPool(p)" class="tr-unl">not listed</small></span>
                  <span class="mono">{{ num(p.price) }}</span>
                </button>
              </div>
            </div>
            <div class="tr-price">
              <p><b data-test="price">{{ num(pool.price) }}</b> <span>{{ qSym }}</span></p>
              <em :class="!pool.trades24h ? '' : pool.change24h > 0 ? 'up' : pool.change24h < 0 ? 'down' : ''">{{ !pool.trades24h ? '— in 24h' : pool.change24h == null ? 'no trades 24h ago' : (pool.change24h > 0 ? '+' : '') + percent(pool.change24h) + ' in 24h' }}</em>
            </div>
          </div>
          <dl class="tr-stats">
            <div><dt>24h volume</dt><dd>{{ num(pool.volume24h, 2) }} <i>{{ qSym }}</i></dd></div>
            <div><dt>24h trades</dt><dd>{{ pool.trades24h }}</dd></div>
            <div><dt>Liquidity</dt><dd>{{ money(pool.liquidityUsd, valueUnit) }}</dd></div>
            <div><dt>Pool fee</dt><dd>0.30%</dd></div>
          </dl>
        </section>

        <div class="pg-deal tr-deal">
          <section class="card pg-win tr-chart" aria-label="Price chart">
            <div class="card-h">
              <div class="tr-iv" role="tablist" aria-label="Candle interval">
                <button v-for="[s, l] in INTERVALS" :key="s" type="button" role="tab" :aria-selected="interval === s" :class="{ on: interval === s }" @click="interval = s">{{ l }}</button>
              </div>
              <span class="sub">{{ qSym }} per {{ bSym }}</span>
            </div>
            <div class="tr-plot"><p v-if="!chartNow" class="pg-empty" data-test="chart-wait">Reading the prices of this market…</p><PriceChart v-else :candles="candles" :interval="interval" :unit="qSym" /></div>
          </section>
          <section class="card iv pg-act dx-ticket" aria-label="Order"><SwapTicket mode="trade" :base="pool.base" :quote="pool.quote" @done="afterTrade" /></section>
        </div>

        <div class="pg-deal tr-deal">
          <section class="card pg-win dx-win">
            <div class="card-h"><h2>Recent trades</h2><span class="sub">{{ pairLabel(pool) }}, newest first</span></div>
            <p v-if="!tradesNow" class="pg-empty" data-test="trades-wait">Reading the trades of this market…</p>
            <p v-else-if="!trades.length" class="pg-empty"><Spot k="empty" /><b>No trades yet</b>The first swap through this pool shows here.</p>
            <template v-else>
              <div class="table-wrap"><table class="tr-last" data-test="trades">
                <thead><tr><th>Time</th><th>Side</th><th class="r">Price</th><th class="r">Amount<span class="tr-u">, {{ bSym }}</span></th><th class="r hide-s hide-m">Total</th><th class="r hide-s">Transaction</th></tr></thead>
                <tbody>
                  <tr v-for="t in allTrades ? trades : trades.slice(0, 10)" :key="t.tx + t.block + t.price">
                    <td>{{ t.ts ? ago(t.ts) : '—' }}</td>
                    <td :class="t.side === 'buy' ? 'up' : 'down'">{{ t.side === 'buy' ? 'Buy' : 'Sell' }}</td>
                    <td class="r mono">{{ num(t.price) }}</td>
                    <td class="r mono">{{ num(t.base) }}<span class="hide-s">&nbsp;{{ bSym }}</span></td>
                    <td class="r mono hide-s hide-m">{{ num(t.quote) }} {{ qSym }}</td>
                    <td class="r hide-s"><a class="mono" :href="explorerHref(`/tx/${t.tx}`)">{{ short(t.tx, 6, 4) }}</a></td>
                  </tr>
                </tbody>
              </table></div>
              <div v-if="trades.length > 10" class="card-f"><button type="button" class="dx-more" @click="allTrades = !allTrades">{{ allTrades ? 'Show the newest 10' : `Show all ${trades.length}` }}</button></div>
            </template>
          </section>

          <section class="card pg-win dx-win">
            <div class="card-h"><h2>This pool</h2><span class="sub mono">x · y = k</span></div>
            <div class="tr-piles"><PoolPiles :label="`Two piles of the same worth: ${num(reserveOf(pool, pool.base), 2)} ${bSym} and ${num(reserveOf(pool, pool.quote), 2)} ${qSym}`" /></div>
            <dl class="pg-rows dx-rows">
              <div><dt>{{ symbolOf(pool.base) }} in the pool</dt><dd>{{ num(reserveOf(pool, pool.base)) }}</dd></div>
              <div><dt>{{ symbolOf(pool.quote) }} in the pool</dt><dd>{{ num(reserveOf(pool, pool.quote)) }}</dd></div>
              <div><dt>Contract</dt><dd><a class="mono" :href="explorerHref(`/address/${pool.address}`)">{{ short(pool.address, 8, 6) }}</a></dd></div>
              <div><dt>Earn its fees</dt><dd><RouterLink :to="`/liquidity?pool=${pool.address}`">Add liquidity</RouterLink></dd></div>
            </dl>
            <p class="pg-cap">Each buy makes the next one dearer, each sell cheaper. Large orders move the price more: the ticket shows the impact before you sign.</p>
          </section>
        </div>
      </template>

      <div v-else-if="pools.length" class="pg-deal">
        <section class="card pg-win dx-win tr-none" data-test="choose-market">
          <div class="card-h"><h2>Choose a market</h2><span class="sub">{{ pools.length }} {{ pools.length === 1 ? 'pool' : 'pools' }}</span></div>
          <p class="pg-small tr-choose-note">None of these pools is made only of tokens on the OysBio list, so none is opened for you. Anyone can create a token with any name: check both addresses before you trade.</p>
          <div class="tr-choose">
            <button v-for="p in pools" :key="p.address" type="button" class="btn" :data-pool="pairLabel(p)" @click="choose(p)">
              <span class="dx-icons"><TokenIcon :token="showToken(p.base)" :size="22" /><TokenIcon :token="showToken(p.quote)" :size="22" /></span><b>{{ pairLabel(p) }}</b><small class="mono">{{ short(p.address, 6, 4) }}</small>
            </button>
          </div>
        </section>
      </div>

      <div v-else class="pg-deal">
        <section class="card pg-win dx-win tr-none">
          <p class="tr-no" data-test="no-pools"><b>No market yet</b>A market opens when someone makes the first deposit for two tokens. Its price, chart and trades then show here.</p>
          <PoolTake />
        </section>
        <section class="card iv pg-act tr-first" aria-label="Open the first market">
          <h2>Open the first market.</h2>
          <p>Choose two tokens and the amounts. The two amounts set the starting price, and anyone can trade against the pool from the next block.</p>
          <dl class="pg-rows">
            <div><dt>You deposit</dt><dd>two tokens</dd></div>
            <div><dt>You earn</dt><dd>{{ lpFee() }} of every swap, by share</dd></div>
            <div><dt>You can leave</dt><dd>at any time</dd></div>
          </dl>
          <div class="pg-do">
            <RouterLink class="btn primary pg-cta" to="/liquidity">Add liquidity</RouterLink>
            <a v-if="testnetTrade" class="btn pg-cta" :href="testnetTrade">See trading on the testnet</a>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tr-unl { margin-left: 8px; font-size: var(--fs-label); color: var(--warn, #e8b04b); }
.tr-choose-note { padding: 0 22px; }
.tr-choose { display: flex; flex-wrap: wrap; gap: 10px; padding: 12px 22px 22px; }
.tr-choose .btn { display: inline-flex; align-items: center; gap: 8px; }
/* the market bar: the pair, its price, four figures */
.tr-top { position: relative; z-index: 3; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: stretch; overflow: visible !important; }
.tr-mk { display: flex; align-items: center; gap: 22px 30px; padding: 22px 34px 22px 22px; }
.tr-pick { position: relative; flex: none; }
.tr-pair { display: inline-flex; align-items: center; gap: 13px; height: 58px; padding: 0 20px 0 14px; border-radius: 29px; border: 1px solid var(--hair-2); background: var(--fill); color: var(--t1); cursor: pointer; transition: border-color .2s, background-color .2s; }
.tr-pair:hover, .tr-pair[aria-expanded="true"] { border-color: rgba(232, 246, 236, .34); background: var(--fill-2); }
.tr-pair b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); white-space: nowrap; }
.tr-pair .icon { width: 15px; height: 15px; color: var(--t3); transition: transform .2s; }
.tr-pair[aria-expanded="true"] .icon { transform: rotate(180deg); }
.tr-list { position: absolute; z-index: 20; top: calc(100% + 8px); left: 0; width: 330px; max-width: calc(100vw - 48px); max-height: 400px; overflow: auto; padding: 8px; border: 1px solid var(--hair-2); border-radius: 24px; background: var(--pop); box-shadow: 0 40px 80px -24px #000; }
.tr-list button { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 11px 12px; border: 0; border-radius: 16px; background: none; color: var(--t1); font-size: var(--fs-small); cursor: pointer; }
.tr-list .mono { font-size: var(--fs-mono); color: var(--t2); }
.tr-list button:hover, .tr-list button[aria-selected="true"] { background: var(--fill-2); }
.tr-price p { margin: 0; white-space: nowrap; }
.tr-price b { font: 500 var(--fs-h2)/1 var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; color: var(--t1); }
.tr-price span { margin-left: 3px; color: var(--t3); font: 500 var(--fs-mono) var(--mono); }
.tr-price em { display: block; margin-top: 7px; font: 500 var(--fs-small) var(--font); color: var(--t3); }
.tr-price em.up { color: var(--ok); }
.tr-price em.down { color: var(--bad); }
.tr-stats { margin: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.tr-stats > div { display: grid; align-content: center; gap: 8px; padding: 18px 20px; border-left: 1px solid var(--hair); }
.tr-stats dt { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.tr-stats dd { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; color: var(--t1); }
.tr-stats i { font: 500 var(--fs-mono) var(--mono); letter-spacing: 0; color: var(--t3); }

.tr-iv { display: flex; gap: 2px; margin-left: -10px; }
.tr-iv button { height: 32px; padding: 0 13px; border: 0; border-radius: 999px; background: none; color: var(--t3); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.tr-iv button:hover { color: var(--t1); }
.tr-iv button.on { background: var(--fill-2); color: var(--t1); }
.tr-plot { display: flex; flex: 1; min-width: 0; padding: 18px 16px 14px 24px; }
.tr-no { margin: 0; padding: 26px 28px 0; max-width: 40em; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); } .tr-no b { display: block; margin-bottom: 4px; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.tr-piles { display: grid; place-items: center; flex: 1; padding: 20px 24px 8px; } .tr-piles > * { max-width: 330px; }
.tr-u { display: none; text-transform: none; }
.card.pg-win.tr-hold { display: grid; grid-template-rows: 44px minmax(0, 1fr); gap: 14px; min-height: 520px; padding: 20px 22px 22px; } .tr-hold i { display: block; height: auto; margin: 0; border-radius: 16px; background: rgba(232, 246, 236, .07) !important; } .tr-hold i:first-child { width: 46%; border-radius: 22px; }
/* the order beside the chart is as wide as the ticket on Swap */
html.night .tr-deal { grid-template-columns: minmax(0, 1fr) minmax(0, 468px); }
@media (max-width: 1180px) { html.night .tr-deal { grid-template-columns: minmax(0, 1fr) minmax(0, 430px); } }
@media (max-width: 1020px) { html.night .tr-deal { grid-template-columns: minmax(0, 1fr); } }
.tr-first .btn { text-decoration: none; }
@media (max-width: 1100px) {
  .tr-top { grid-template-columns: minmax(0, 1fr); }
  .tr-stats { border-top: 1px solid var(--hair); }
  .tr-stats > div:first-child { border-left: 0; }
}
@media (max-width: 720px) {
  .tr-mk { flex-wrap: wrap; justify-content: space-between; padding: 16px 18px 18px; }
  .tr-pick { flex: 1 1 100%; }
  .tr-pair { width: 100%; }
  .tr-pair .icon { margin-left: auto; }
  .tr-list { width: 100%; max-width: none; }
  .tr-price { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; width: 100%; flex-wrap: wrap; }
  .tr-price b { font-size: var(--fs-h2); }
  .tr-price em { margin: 0; }
  .tr-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tr-stats > div { padding: 14px 18px 15px; gap: 5px; }
  .tr-stats > div:nth-child(odd) { border-left: 0; }
  .tr-stats > div:nth-child(n + 3) { border-top: 1px solid var(--hair); }
  .tr-plot { padding: 14px 12px 10px 18px; } .tr-u { display: inline; } .card.pg-win.tr-hold { min-height: 260px; padding: 16px; }
  .tr-no { padding: 20px 18px 0; } .tr-iv button { height: 44px; }
}
</style>
