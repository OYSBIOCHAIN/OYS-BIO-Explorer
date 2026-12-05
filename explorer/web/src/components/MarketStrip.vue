<script setup>
// Market prices on the explorer home (5 December 2026): OYS, then BTC, ETH, SOL and BNB, from GET /api/prices
// (CoinGecko, with Coinbase and Binance as backups; lib/prices.js on the server). OYS shows the pool price of an
// OysBio DeFi pool once one with a listed stablecoin prices it, until then the reference price OysBio sets, marked as
// such. The same prices are on the RPC (oys_getPrices). Display only: nothing here signs or settles anything.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import CoinMark from './CoinMark.vue';
import { api } from '../lib/api.js';
import { isTestnet, sym } from '../lib/store.js';
import { money, pct, fiatOf } from '../lib/portfolio-core.js';
import { ago } from '../lib/format.js';

const COINS = [
  { key: 'btc', name: 'Bitcoin' },
  { key: 'eth', name: 'Ether' },
  { key: 'sol', name: 'Solana' },
  { key: 'bnb', name: 'BNB' },
];
const KEY = 'oysbio.market.currency';
const data = ref(null);
const failed = ref(false);
const code = ref((() => { try { return localStorage.getItem(KEY) === 'idr' ? 'idr' : 'usd'; } catch { return 'usd'; } })());
const nowTs = ref(Math.floor(Date.now() / 1000));
let timer = 0;
let clock = 0;

async function load() {
  try {
    data.value = await api('/prices');
    failed.value = false;
  } catch {
    failed.value = !data.value;
  }
}
function setCode(c) {
  code.value = c;
  try { localStorage.setItem(KEY, c); } catch {}
}
onMounted(() => {
  load();
  timer = setInterval(load, 60000);
  clock = setInterval(() => { nowTs.value = Math.floor(Date.now() / 1000); }, 15000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  clearInterval(clock);
});

const fiat = computed(() => fiatOf(data.value, code.value));
const rate = computed(() => (data.value && data.value.fiat && data.value.fiat[code.value]) || (code.value === 'usd' ? 1 : null));
const inFiat = (usd) => (usd == null || rate.value == null ? null : usd * rate.value);
const dir = (p) => (p == null ? '' : p > 0 ? 'up' : p < 0 ? 'down' : '');

const oys = computed(() => {
  const a = data.value && data.value.assets && data.value.assets.oys;
  if (isTestnet()) return { price: null, note: 'Testnet coins have no value', kind: 'none' };
  if (a && a.usd) return { price: inFiat(a.usd), change: a.change24h, note: 'OysBio DeFi pool price', kind: 'pool' };
  if (a && a.referenceUsd) return { price: inFiat(a.referenceUsd), note: 'Reference price, no market yet', kind: 'reference' };
  return { price: null, note: 'No market price yet', kind: 'none' };
});
const rows = computed(() => COINS.map((c) => {
  const a = data.value && data.value.assets && data.value.assets[c.key];
  return { ...c, price: a ? inFiat(a.usd) : null, change: a ? a.change24h : null };
}));
const updated = computed(() => (data.value && data.value.updatedAt ? ago(data.value.updatedAt, nowTs.value * 1000) : null));
</script>

<template>
  <section class="mkt section" aria-label="Market prices" data-test="market-strip">
    <div class="mkt-h">
      <span class="mkt-k"><i />Market</span>
      <span class="mkt-src">
        <template v-if="data">{{ data.source }}<template v-if="updated"> · updated {{ updated }}</template><b v-if="data.stale" class="mkt-stale"> · prices may be old</b></template>
        <template v-else-if="failed">Prices are not available right now</template>
        <template v-else>Reading prices…</template>
      </span>
      <div class="seg" role="group" aria-label="Currency">
        <button type="button" :class="{ on: code === 'usd' }" :aria-pressed="code === 'usd'" @click="setCode('usd')">USD</button>
        <button type="button" :class="{ on: code === 'idr' }" :aria-pressed="code === 'idr'" @click="setCode('idr')">IDR</button>
      </div>
    </div>
    <ul class="mkt-row">
      <li class="mkt-c mkt-oys" :class="oys.kind" data-test="market-oys">
        <span class="mkt-t"><CoinMark :size="16" />{{ sym() }}</span>
        <span class="mkt-p">{{ data ? money(oys.price, fiat) : '…' }}</span>
        <span class="mkt-s">
          <span v-if="oys.kind === 'pool' && oys.change != null" :class="dir(oys.change)">{{ pct(oys.change) }} 24h · </span>{{ oys.note }}
        </span>
      </li>
      <li v-for="r in rows" :key="r.key" class="mkt-c" :data-test="`market-${r.key}`">
        <span class="mkt-t">{{ r.key.toUpperCase() }} <em>{{ r.name }}</em></span>
        <span class="mkt-p">{{ data ? money(r.price, fiat) : '…' }}</span>
        <span class="mkt-s"><span :class="dir(r.change)">{{ pct(r.change) }}</span> 24h</span>
      </li>
    </ul>
    <p class="mkt-f">For display only. Also on the RPC: <code>oys_getPrices</code>, <code>oys_getPrice</code>.</p>
  </section>
</template>

<style scoped>
.mkt { margin-top: 28px; }
.mkt-h { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; flex-wrap: wrap; }
.mkt-k { display: inline-flex; align-items: center; gap: 8px; color: var(--text-3); font: 500 11.5px var(--mono); letter-spacing: .08em; text-transform: uppercase; }
.mkt-k i { width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.mkt-src { color: var(--text-3); font-size: 12.5px; flex: 1; min-width: 0; }
.mkt-stale { color: var(--warn); font-weight: 600; }
.mkt-row { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1.25fr repeat(4, 1fr); border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.mkt-c { display: flex; flex-direction: column; gap: 4px; padding: 16px 18px; border-left: 1px solid var(--border); min-width: 0; }
.mkt-c:first-child { border-left: 0; }
.mkt-oys { background: var(--brand-soft); }
.mkt-t { display: inline-flex; align-items: center; gap: 7px; font: 600 12px var(--mono); letter-spacing: .04em; color: var(--text); }
.mkt-t em { font: 400 12.5px var(--font); font-style: normal; letter-spacing: 0; color: var(--text-3); }
.mkt-p { font: 500 22px/1.2 var(--display); letter-spacing: -0.03em; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
.mkt-s { font-size: 12.5px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mkt-s .up { color: var(--ok); font-weight: 600; font-variant-numeric: tabular-nums; }
.mkt-s .down { color: var(--bad); font-weight: 600; font-variant-numeric: tabular-nums; }
.mkt-oys.reference .mkt-s { color: var(--text-2); }
.mkt-f { margin: 8px 0 0; color: var(--text-3); font-size: 12px; }
.mkt-f code { font: 500 11.5px var(--mono); color: var(--text-2); }
@media (max-width: 900px) {
  .mkt-row { grid-template-columns: 1fr 1fr; }
  .mkt-c { border-left: 0; border-top: 1px solid var(--border); padding: 14px 12px 14px 16px; }
  .mkt-oys { grid-column: 1 / -1; border-top: 0; }
  .mkt-c:nth-child(odd):not(.mkt-oys) { border-left: 1px solid var(--border); }
  .mkt-p { font-size: 19px; }
  .mkt-src { flex-basis: 100%; order: 3; }
}
</style>
