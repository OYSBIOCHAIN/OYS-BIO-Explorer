<script setup>
// Portfolio: what the connected address holds on OysBio Chain and on Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain and
// Robinhood Chain, valued at market prices in the visitor's currency, with how the total moved in 24 hours and 7 days at today's
// balances. Balances: GET /api/portfolio (read live from each chain), prices:
// CoinGecko through the explorer (GET /api/prices is part of the same answer). Nothing is signed here.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import { PageHead, Loading } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { wallet, hasWallet, connect, restoreAccount, walletError } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { short } from '../lib/format.js';
import ASSETS from '../lib/market-assets.json';
import { toAmount, summarize, valueOf, money, moneyChange, pct, fiatOf, ratesOld } from '../lib/portfolio-core.js';

const KEY = 'oys-fiat';
const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
const code = ref(ASSETS.fiats.some((f) => f.code === saved) ? saved : 'usd');
watch(code, (v) => { try { localStorage.setItem(KEY, v); } catch {} });

const data = ref(null);
const error = ref('');
const busy = ref(false);
const msg = ref('');
const fiat = computed(() => fiatOf(ASSETS, code.value));
const prices = computed(() => (data.value ? data.value.prices : null));
const noRate = computed(() => !!prices.value && !(prices.value.fiat && prices.value.fiat[code.value]));
// exchange rates not refreshed for an hour (GET /api/prices: fiatStale, fiatUpdatedAt): the values in that currency say so
const oldRates = computed(() => ratesOld(prices.value, code.value));
const ratesAt = computed(() => (prices.value && prices.value.fiatUpdatedAt ? new Date(prices.value.fiatUpdatedAt * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''));

const rows = computed(() => (data.value ? data.value.chains.flatMap((c) => c.assets.map((a) => ({ ...a, chain: c.name, chainKey: c.key, amount: toAmount(a.balance, a.decimals) }))) : []));
const oysRef = computed(() => { const o = prices.value && prices.value.assets && prices.value.assets.oys; return o && !o.usd && o.referenceUsd ? `$${Number(o.referenceUsd).toFixed(2)}` : ''; });
const sum = computed(() => summarize(rows.value, prices.value, code.value));
const valued = computed(() => rows.value
  .map((r) => ({ ...r, v: valueOf(r.amount, r.price, prices.value, code.value) }))
  .sort((a, b) => (b.v ? b.v.value : -1) - (a.v ? a.v.value : -1) || b.amount - a.amount));
const COLORS = ['#a9e9c9', '#f0d9a3', '#8fb8ee', '#f2a58f', '#c9b2ec', '#4f9c88', '#dfe8dc'];
// the share of each coin in the total (the same coin on several chains together); small ones as "Other"
const byAsset = computed(() => {
  const m = new Map();
  for (const r of valued.value) {
    if (!r.v || !(r.v.value > 0)) continue;
    const k = r.price === 'usdc' || r.price === 'usdt' || r.price === 'dai' ? r.price.toUpperCase() : r.price === 'eth' ? 'ETH' : r.price === 'bnb' ? 'BNB' : r.symbol;
    m.set(k, (m.get(k) || 0) + r.v.value);
  }
  const list = [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  const top = list.slice(0, 6);
  const rest = list.slice(6).reduce((s, x) => s + x.value, 0);
  if (rest > 0) top.push({ label: 'Other', value: rest });
  const total = top.reduce((s, x) => s + x.value, 0);
  return top.map((x, i) => ({ ...x, share: total > 0 ? x.value / total : 0, color: COLORS[i % COLORS.length] }));
});
const byChain = computed(() => (data.value ? data.value.chains.map((c) => ({
  ...c,
  total: valued.value.filter((r) => r.chainKey === c.key && r.v).reduce((s, r) => s + r.v.value, 0),
  count: c.assets.length,
// chains that hold something first (largest value first), then the empty ones, then any that could not be read
})).sort((a, b) => (b.ok - a.ok) || ((b.count > 0) - (a.count > 0)) || b.total - a.total) : []));
const unreadable = computed(() => byChain.value.filter((c) => !c.ok));
const partly = computed(() => byChain.value.filter((c) => c.ok && c.partial)); // read, but not every token of it
const tone = (x) => (x == null ? '' : x > 0 ? 'up' : x < 0 ? 'down' : '');
const amountText = (r) => r.amount.toLocaleString('en-US', { maximumFractionDigits: r.amount >= 1000 ? 2 : r.amount >= 1 ? 4 : 8 });
const updated = computed(() => (data.value ? new Date(data.value.updatedAt * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''));

async function load(quiet = false) {
  if (!wallet.account || isTestnet()) return;
  const who = wallet.account;
  if (!quiet) busy.value = true;
  try {
    const d = await api(`/portfolio?address=${who}`);
    if (wallet.account === who) { data.value = d; error.value = ''; }
  } catch (e) {
    if (!data.value) error.value = e.message;
  } finally {
    busy.value = false;
  }
}
async function onConnect() {
  try { await connect(); } catch (e) { msg.value = walletError(e); }
}
let timer;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await load();
  timer = everySeen(() => load(true), 60000);
});
onBeforeUnmount(() => clearSeen(timer));
watch(() => wallet.account, () => { data.value = null; error.value = ''; load(); });
</script>

<template>
  <div>
    <PageHead art="portfolio" :crumbs="['Portfolio']" title="Portfolio" quiet="across seven chains." sub="What your address holds on OysBio Chain, Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain and Robinhood Chain, at market prices in your currency." />
    <div class="wrap desk pg-wrap">
      <section v-if="isTestnet()" class="card pg-na" data-test="pf-testnet"><Spot k="earn" />
        <div><h3>The portfolio values Mainnet assets</h3><p>Testnet coins have no value. Open the portfolio on Mainnet to see your assets in money.</p><a class="btn primary" href="/portfolio">Open the Mainnet portfolio</a></div>
      </section>

      <section v-else-if="!wallet.account" class="card pg-na"><Spot k="wallet" />
        <div>
          <h3>Connect your wallet</h3>
          <p>Your portfolio is read from the chains for the address you connect. Nothing is signed and no fee is paid.</p>
          <button class="btn primary" type="button" :disabled="!hasWallet()" @click="onConnect">Connect wallet</button>
          <p v-if="msg" class="pg-msg">{{ msg }}</p>
        </div>
      </section>

      <Loading v-else-if="!data && !error" />
      <div v-else-if="error && !data" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ error }} Try again in a moment.</div>

      <template v-else>
        <div class="pg-deal pf-top">
          <section class="card iv pg-act" data-test="pf-hero" aria-label="Total value">
            <div class="pf-who">
              <span class="mono">{{ short(data.address, 8, 6) }}</span>
              <select v-model="code" data-test="pf-currency" aria-label="Currency">
                <option v-for="f in ASSETS.fiats" :key="f.code" :value="f.code">{{ f.code.toUpperCase() }} · {{ f.name }}</option>
              </select>
            </div>
            <div class="pf-total"><span>Total value</span><b data-test="pf-total">{{ noRate ? '—' : money(sum.total, fiat) }}</b></div>
            <dl class="pg-rows">
              <div><dt>24 hours</dt><dd :class="tone(sum.change24h && sum.change24h.value)" data-test="pf-24h">{{ sum.change24h ? `${moneyChange(sum.change24h.value, fiat)} (${pct(sum.change24h.pct)})` : '—' }}</dd></div>
              <div><dt>7 days</dt><dd :class="tone(sum.change7d && sum.change7d.value)" data-test="pf-7d">{{ sum.change7d ? `${moneyChange(sum.change7d.value, fiat)} (${pct(sum.change7d.pct)})` : '—' }}</dd></div>
              <div><dt>Assets held</dt><dd>{{ valued.length }}</dd></div>
            </dl>
            <div class="pg-do">
              <button class="btn primary pg-cta" type="button" :disabled="busy" data-test="pf-refresh" @click="load()">{{ busy ? 'Reading the chains…' : 'Refresh' }}</button>
              <p class="pg-small">Read at {{ updated }}. Prices by {{ prices.source }}<template v-if="prices.stale">, possibly out of date</template>.</p>
            </div>
          </section>
          <section class="card pg-win" aria-label="By chain">
            <div class="card-h"><h2>By chain</h2><span class="tag-r">{{ byChain.filter((c) => c.ok).length }} of {{ byChain.length }} read</span></div>
            <ul class="pf-chains">
              <li v-for="c in byChain" :key="c.key" class="pf-chain" :class="{ off: !c.ok, nil: c.ok && !c.count }" :data-chain="c.key">
                <span>{{ c.name }}</span>
                <small>{{ c.ok ? (c.count ? `${c.count} asset${c.count === 1 ? '' : 's'}` : c.partial ? 'Not all read' : 'Nothing held') : 'Refresh in a moment' }}</small>
                <b>{{ c.ok ? money(c.total, fiat) : 'Not read' }}</b>
              </li>
            </ul>
          </section>
        </div>

        <div v-if="noRate" class="notice warn">No exchange rate for {{ fiat.name }} right now. Choose another currency, or try again in a minute.</div>
        <div v-else-if="oldRates" class="notice warn" data-test="pf-rates-old">Exchange rates for {{ fiat.name }} may be out of date<template v-if="ratesAt"> (last read {{ ratesAt }})</template>. Values in US dollars are not affected.</div>
        <div v-if="unreadable.length" class="notice warn" data-test="pf-unreadable"><b>Not read just now:</b> {{ unreadable.map((c) => c.name).join(', ') }}. The total leaves them out; refresh in a moment.</div>
        <div v-if="partly.length" class="notice warn" data-test="pf-partly"><b>Some tokens were not read:</b> {{ partly.map((c) => c.name).join(', ') }}. The total may be too low.</div>

        <section v-if="byAsset.length" class="card pf-mix">
          <div class="pg-h"><h2>Where your value is</h2></div>
          <div class="pf-bar" role="img" :aria-label="byAsset.map((a) => `${a.label} ${Math.round(a.share * 100)}%`).join(', ')">
            <i v-for="a in byAsset" :key="a.label" :style="{ width: `${Math.max(a.share * 100, 0.8)}%`, background: a.color }"></i>
          </div>
          <ul class="pf-legend">
            <li v-for="a in byAsset" :key="a.label"><i :style="{ background: a.color }"></i><b>{{ a.label }}</b><span>{{ (a.share * 100).toFixed(1) }}%</span><span>{{ money(a.value, fiat) }}</span></li>
          </ul>
        </section>

        <section class="card">
          <div class="pg-h"><h2>Assets</h2><span class="sub">{{ valued.length }} held</span></div>
          <p v-if="!valued.length" class="pg-empty"><Spot k="empty" /><b>{{ unreadable.length || partly.length ? 'Nothing found in what could be read' : 'Nothing held on these chains yet' }}</b>Coins and tokens show here a moment after they arrive.</p>
          <div v-else class="pf-table" role="table" data-test="pf-assets">
            <div class="pf-row pf-head" role="row"><span role="columnheader">Asset</span><span role="columnheader">Amount</span><span role="columnheader">Price</span><span role="columnheader">Value</span><span role="columnheader">24 hours</span><span role="columnheader">7 days</span></div>
            <div v-for="r in valued" :key="`${r.chainKey}:${r.address || 'coin'}`" class="pf-row" role="row" :data-asset="`${r.chainKey}:${r.symbol}`">
              <span class="pf-asset" role="cell"><b>{{ r.symbol }}</b><small>{{ r.chain }}</small></span>
              <span role="cell" class="num">{{ amountText(r) }}</span>
              <span role="cell" class="num">{{ r.v ? money(r.v.price, fiat) : '' }}<small v-if="!r.v" class="pf-np">{{ r.price === 'oys' ? 'No market price yet' : 'No price' }}</small></span>
              <span role="cell" class="num pf-val">{{ r.v ? money(r.v.value, fiat) : '—' }}</span>
              <span role="cell" class="num" :class="tone(r.v && r.v.change24h)">{{ r.v ? pct(r.v.change24h) : '' }}</span>
              <span role="cell" class="num" :class="tone(r.v && r.v.change7d)">{{ r.v ? pct(r.v.change7d) : '' }}</span>
            </div>
          </div>
        </section>

        <section class="card pg-help">
          <div>
            <h3>How the figures are made</h3>
            <ul>
              <li>Balances are read from each chain for this address: the coin and the common tokens (USDC, USDT, DAI, WETH, WBTC and more) on every chain listed, and every token on OysBio Chain.</li>
              <li>Prices come from {{ prices.source }} and are refreshed every minute; other currencies use its exchange rates.</li>
              <li>The 24-hour and 7-day changes are worked out at today's balances: what your coins are worth now against what the same coins were worth then. Buying, selling and transfers in between are not counted.</li>
            </ul>
          </div>
          <div>
            <h3>Good to know</h3>
            <ul>
              <li>OYS has no market price yet: it gets one when an OysBio DeFi pool pairs it with a stablecoin.<template v-if="oysRef"> The {{ oysRef }} on the explorer is a reference, not a market price, so the total leaves OYS out.</template></li>
              <li>Tokens outside the list, NFTs and positions inside apps (pools, stakes, loans) are not shown.</li>
              <li>Prices are for information only, not an offer to buy or sell.</li>
            </ul>
          </div>
          <p class="pg-foot">API <code>GET /api/portfolio?address=&lt;address&gt;</code>, <code>GET /api/prices</code></p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pf-top.pg-deal { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); }
.pf-who { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 16px; border-bottom: 1px solid var(--hair); color: var(--t3); font-size: var(--fs-small); }
.pf-who select { max-width: 150px; height: 36px; padding: 0 10px; border-radius: 12px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 500 var(--fs-body) var(--font); }
.pf-total { display: grid; gap: 4px; min-width: 0; }
.pf-total > span { font-size: var(--fs-small); color: var(--t2); }
.pf-total > b { font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pg-rows dd.up, .up { color: var(--ok) !important; }
.pg-rows dd.down, .down { color: var(--bad) !important; }
.pf-chains { flex: 1; display: grid; grid-auto-rows: 1fr; margin: 0; padding: 0; list-style: none; }
.pf-chain { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .8fr) auto; align-items: center; gap: 4px 18px; min-height: 56px; padding: 8px 26px; border-top: 1px solid var(--hair); }
.pf-chain:first-child { border-top: 0; }
.pf-chain span { font: 500 var(--fs-body) var(--font); letter-spacing: var(--ls-body); }
.pf-chain small { font-size: var(--fs-small); color: var(--t3); }
.pf-chain b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; text-align: right; }
.pf-chain.off b { color: var(--warn); font-size: var(--fs-small); letter-spacing: 0; }
.pf-chain.nil :is(span, b) { color: var(--t3); }
.pf-bar { display: flex; gap: 3px; height: 30px; margin: 24px 26px 20px; border-radius: 9px; overflow: hidden; }
.pf-bar i { display: block; height: 100%; border-radius: 4px; }
.pf-legend { list-style: none; margin: 0; padding: 0 26px 26px; display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px 34px; }
.pf-legend li { display: grid; grid-template-columns: 9px minmax(0, 1fr) auto auto; gap: 10px; align-items: center; font-size: var(--fs-small); }
.pf-legend i { width: 9px; height: 9px; border-radius: 3px; }
.pf-legend b { font-weight: 500; }
.pf-legend span { color: var(--t2); font-variant-numeric: tabular-nums; }
.pf-table { display: grid; }
.pf-row { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, .7fr) minmax(0, .7fr); gap: 12px; align-items: center; min-height: 62px; padding: 10px 26px; border-top: 1px solid var(--hair); font-size: var(--fs-small); }
.pf-head { min-height: 0; padding-block: 14px 12px; border-top: 0; font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.pf-row .num { text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pf-head span:not(:first-child) { text-align: right; }
.pf-asset b { display: block; font-weight: 500; font-size: var(--fs-body); }
.pf-asset small, .pf-np { display: block; margin-top: 2px; color: var(--t3); font-size: var(--fs-small); }
.pf-val { font-weight: 500; }
@media (max-width: 1020px) { .pf-top.pg-deal { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 720px) {
  .pf-chain { grid-template-columns: minmax(0, 1fr) auto; min-height: 60px; padding: 10px 18px; }
  .pf-chain small { grid-row: 2; }
  .pf-chain b { grid-row: 1 / span 2; grid-column: 2; }
  .pf-bar { margin: 18px 18px 16px; }
  .pf-legend { padding: 0 18px 20px; }
  .pf-head { display: none; }
  .pf-row { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; padding: 14px 18px; }
  .pf-row:nth-child(2) { border-top: 0; }
  .pf-row > :nth-child(2) { grid-column: 1; text-align: left; color: var(--t2); }
  .pf-row > :nth-child(3) { display: none; }
  .pf-row > :nth-child(4) { grid-column: 2; grid-row: 1; }
  .pf-row > :nth-child(5) { grid-column: 2; grid-row: 2; }
  .pf-row > :nth-child(6) { display: none; }
}
</style>
