<script setup>
// Market prices on the explorer home: OYSD, then nine well-known coins in US dollars from GET /api/prices (CoinGecko, with Coinbase and
// Binance as backups; lib/prices.js on the server). The same prices are on the RPC (oys_getPrices). Display only: nothing here
// signs or settles anything. OYSD has no market price: it is shown at the one US dollar of USDC its reserve holds for each coin.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../lib/api.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { money, pct, fiatOf } from '../lib/portfolio-core.js';
import { ago } from '../lib/format.js';
import oysd from '../assets/coins/oysd.svg?no-inline';
import btc from '../assets/coins/btc.svg?no-inline';
import eth from '../assets/coins/eth.svg?no-inline';
import sol from '../assets/coins/sol.svg?no-inline';
import bnb from '../assets/coins/bnb.svg?no-inline';
import xrp from '../assets/coins/xrp.svg?no-inline';
import hype from '../assets/coins/hype.svg?no-inline';
import doge from '../assets/coins/doge.svg?no-inline';
import link from '../assets/coins/link.svg?no-inline';
import cc from '../assets/coins/cc.png?no-inline';

const COINS = [
  { key: 'oysd', name: 'OysBio Dollar', logo: oysd, fixed: 1, note: 'backed 1:1 by USDC' },
  { key: 'btc', name: 'Bitcoin', logo: btc },
  { key: 'eth', name: 'Ether', logo: eth },
  { key: 'sol', name: 'Solana', logo: sol },
  { key: 'bnb', name: 'BNB', logo: bnb },
  { key: 'xrp', name: 'XRP', logo: xrp },
  { key: 'hype', name: 'Hyperliquid', logo: hype },
  { key: 'doge', name: 'Dogecoin', logo: doge },
  { key: 'link', name: 'Chainlink', logo: link },
  { key: 'cc', name: 'Canton', logo: cc },
];
const data = ref(null);
const failed = ref(false);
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
onMounted(() => {
  load();
  timer = everySeen(load, 60000);
  clock = setInterval(() => { nowTs.value = Math.floor(Date.now() / 1000); }, 15000);
});
onBeforeUnmount(() => {
  clearSeen(timer);
  clearInterval(clock);
});

const fiat = computed(() => fiatOf(data.value, 'usd'));
// a coin below one dollar needs four decimals ($0.0470, not $0.05)
const price = (v) => money(v, v != null && v < 1 ? { ...fiat.value, decimals: 4 } : fiat.value);
const dir = (p) => (p == null ? '' : p > 0 ? 'up' : p < 0 ? 'down' : '');

const rows = computed(() => COINS.map((c) => {
  const a = data.value && data.value.assets && data.value.assets[c.key];
  return { ...c, price: c.fixed || (a ? a.usd : null), change: a ? a.change24h : null };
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
    </div>
    <ul class="mkt-row">
      <li v-for="r in rows" :key="r.key" class="mkt-c" :data-test="`market-${r.key}`">
        <span class="mkt-t"><img class="mkt-l" :src="r.logo" alt="" width="24" height="24"><b>{{ r.key.toUpperCase() }}</b> <em v-if="r.name !== r.key.toUpperCase()">{{ r.name }}</em></span>
        <span class="mkt-p">{{ data || r.fixed ? price(r.price) : '…' }}</span>
        <span v-if="r.note" class="mkt-s">{{ r.note }}</span>
        <span v-else class="mkt-s"><span :class="dir(r.change)">{{ pct(r.change) }}</span> 24h</span>
      </li>
    </ul>
    <p class="mkt-f">In US dollars, for display only. Market prices are also on the RPC: <code>oys_getPrices</code>, <code>oys_getPrice</code>.</p>
  </section>
</template>

<style scoped>
.mkt { margin-top: 28px; }
.mkt-h { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; flex-wrap: wrap; }
.mkt-k { display: inline-flex; align-items: center; gap: 8px; color: var(--text-3); font: 500 var(--fs-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; }
.mkt-k i { width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.mkt-src { color: var(--text-3); font-size: var(--fs-small); flex: 1; min-width: 0; }
.mkt-stale { color: var(--warn); font-weight: 600; }
.mkt-row { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(5, 1fr); border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.mkt-c { display: flex; flex-direction: column; gap: 4px; padding: 16px 18px; border-left: 1px solid var(--border); min-width: 0; }
.mkt-c:nth-child(5n + 1) { border-left: 0; }
.mkt-c:nth-child(n + 6) { border-top: 1px solid var(--border); }
.mkt-l { flex: none; width: 24px; height: 24px; margin-right: 2px; border-radius: 50%; box-shadow: 0 0 0 1px rgba(232, 246, 236, .16); }
.mkt-t b { font-weight: inherit; }
.mkt-t { display: flex; align-items: center; gap: 7px; min-width: 0; font: 600 var(--fs-label) var(--mono); letter-spacing: 0; color: var(--text); }
.mkt-t em { font: 400 var(--fs-small) var(--font); font-style: normal; letter-spacing: 0; color: var(--text-3); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mkt-p { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
.mkt-s { font-size: var(--fs-small); color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mkt-s .up { color: var(--ok); font-weight: 600; font-variant-numeric: tabular-nums; }
.mkt-s .down { color: var(--bad); font-weight: 600; font-variant-numeric: tabular-nums; }
.mkt-f { margin: 8px 0 0; color: var(--text-3); font-size: var(--fs-small); }
.mkt-f code { font: 500 var(--fs-mono) var(--mono); color: var(--text-2); }
@media (max-width: 900px) {
  .mkt-row { grid-template-columns: 1fr 1fr; }
  .mkt-c { border-left: 0; border-top: 1px solid var(--border); padding: 14px 12px 14px 16px; }
  .mkt-c:nth-child(even) { border-left: 1px solid var(--border); }
  .mkt-p { font-size: var(--fs-h3); }
  .mkt-src { flex-basis: 100%; order: 3; }
}
</style>
