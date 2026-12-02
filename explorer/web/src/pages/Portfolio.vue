<script setup>
// Portfolio (2 December 2026): what the connected address holds on OysBio Chain and on Ethereum, Base, Arbitrum,
// OP Mainnet, BNB Chain and Robinhood Chain, valued at market prices in the visitor's currency, with how the total
// moved in 24 hours and 7 days at today's balances. Balances: GET /api/portfolio (read live from each chain), prices:
// CoinGecko through the explorer (GET /api/prices is part of the same answer). Nothing is signed here.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import { PageHead, Loading } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, walletError } from '../lib/wallet.js';
import { isTestnet } from '../lib/store.js';
import { short } from '../lib/format.js';
import ASSETS from '../lib/market-assets.json';
import { toAmount, summarize, valueOf, money, moneyChange, pct, fiatOf } from '../lib/portfolio-core.js';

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

const rows = computed(() => (data.value ? data.value.chains.flatMap((c) => c.assets.map((a) => ({ ...a, chain: c.name, chainKey: c.key, amount: toAmount(a.balance, a.decimals) }))) : []));
const sum = computed(() => summarize(rows.value, prices.value, code.value));
const valued = computed(() => rows.value
  .map((r) => ({ ...r, v: valueOf(r.amount, r.price, prices.value, code.value) }))
  .sort((a, b) => (b.v ? b.v.value : -1) - (a.v ? a.v.value : -1) || b.amount - a.amount));
const COLORS = ['#0c5f5a', '#7fb63c', '#c97b22', '#4466b4', '#b8434d', '#1f9bb5', '#9a74c8'];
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
  timer = setInterval(() => load(true), 60000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => wallet.account, () => { data.value = null; error.value = ''; load(); });
</script>

<template>
  <div>
    <PageHead :crumbs="['Portfolio']" title="Portfolio" sub="What your address holds on OysBio Chain, Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain and Robinhood Chain, valued at market prices in your currency, and how the total moved." />
    <div class="wrap pg-wrap">
      <section v-if="isTestnet()" class="card pg-na" data-test="pf-testnet">
        <Icon name="coins" />
        <div><h3>The portfolio values Mainnet assets</h3><p>Testnet coins have no value. Open the portfolio on Mainnet to see your assets in money.</p><a class="btn primary" href="/portfolio">Open the Mainnet portfolio</a></div>
      </section>

      <section v-else-if="!wallet.account" class="card pg-na">
        <Icon name="wallet" />
        <div>
          <h3>Connect your wallet</h3>
          <p>Your portfolio is read from the chains for the address you connect. Nothing is signed and no fee is paid.</p>
          <button class="btn primary" type="button" :disabled="!hasWallet()" @click="onConnect"><Icon name="wallet" />Connect wallet</button>
          <p v-if="msg" class="pg-msg">{{ msg }}</p>
        </div>
      </section>

      <Loading v-else-if="!data && !error" />
      <div v-else-if="error && !data" class="notice err" role="alert" data-test="page-error"><b>Could not read this just now.</b> {{ error }} Try again in a moment.</div>

      <template v-else>
        <section class="card pf-hero" data-test="pf-hero">
          <div class="pf-total">
            <span>Total value</span>
            <b data-test="pf-total">{{ noRate ? '—' : money(sum.total, fiat) }}</b>
            <div class="pf-moves">
              <span class="pf-move" :class="tone(sum.change24h && sum.change24h.value)" data-test="pf-24h">
                <em>24 hours</em>{{ sum.change24h ? `${moneyChange(sum.change24h.value, fiat)} (${pct(sum.change24h.pct)})` : '—' }}
              </span>
              <span class="pf-move" :class="tone(sum.change7d && sum.change7d.value)" data-test="pf-7d">
                <em>7 days</em>{{ sum.change7d ? `${moneyChange(sum.change7d.value, fiat)} (${pct(sum.change7d.pct)})` : '—' }}
              </span>
            </div>
          </div>
          <div class="pf-side">
            <label class="pf-cur"><span>Currency</span>
              <select v-model="code" data-test="pf-currency" aria-label="Currency">
                <option v-for="f in ASSETS.fiats" :key="f.code" :value="f.code">{{ f.code.toUpperCase() }} · {{ f.name }}</option>
              </select>
            </label>
            <div class="pf-who">
              <span class="mono">{{ short(data.address, 8, 6) }}</span>
              <button class="btn sm" type="button" :disabled="busy" data-test="pf-refresh" @click="load()"><Icon name="activity" />{{ busy ? 'Reading…' : 'Refresh' }}</button>
            </div>
            <small>Read at {{ updated }} · prices by {{ prices.source }}<template v-if="prices.stale"> · prices may be out of date</template></small>
          </div>
        </section>

        <div v-if="noRate" class="notice warn">No exchange rate for {{ fiat.name }} right now. Choose another currency, or try again in a minute.</div>
        <div v-if="unreadable.length" class="notice warn" data-test="pf-unreadable"><b>Not read just now:</b> {{ unreadable.map((c) => c.name).join(', ') }}. The total leaves them out; refresh in a moment.</div>

        <section v-if="byAsset.length" class="card pf-mix">
          <div class="pg-h"><h2><Icon name="coins" />Where your value is</h2></div>
          <div class="pf-bar" role="img" :aria-label="byAsset.map((a) => `${a.label} ${Math.round(a.share * 100)}%`).join(', ')">
            <i v-for="a in byAsset" :key="a.label" :style="{ width: `${Math.max(a.share * 100, 0.8)}%`, background: a.color }"></i>
          </div>
          <ul class="pf-legend">
            <li v-for="a in byAsset" :key="a.label"><i :style="{ background: a.color }"></i><b>{{ a.label }}</b><span>{{ (a.share * 100).toFixed(1) }}%</span><span>{{ money(a.value, fiat) }}</span></li>
          </ul>
        </section>

        <section class="card">
          <div class="pg-h"><h2><Icon name="wallet" />Assets</h2><span class="sub">{{ valued.length }} held</span></div>
          <p v-if="!valued.length" class="pf-empty">Nothing held on these chains yet.</p>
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

        <section class="card">
          <div class="pg-h"><h2><Icon name="layers" />By chain</h2></div>
          <div class="pf-chains">
            <div v-for="c in byChain" :key="c.key" class="pf-chain" :class="{ off: !c.ok, empty: c.ok && !c.count }" :data-chain="c.key">
              <span>{{ c.name }}</span>
              <b>{{ c.ok ? money(c.total, fiat) : 'Not read' }}</b>
              <small>{{ c.ok ? (c.count ? `${c.count} asset${c.count === 1 ? '' : 's'}` : 'Nothing held') : 'Refresh in a moment' }}</small>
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
              <li>OYS has no market price yet: it gets one when an OysBio DeFi pool pairs it with a stablecoin.</li>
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
.pf-hero { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 24px 32px; padding: 30px; align-items: end; }
.pf-total { display: grid; gap: 8px; min-width: 0; }
.pf-total > span { color: var(--text-2); font: 600 13px var(--font); }
.pf-total > b { font: 600 clamp(40px, 6vw, 60px)/1.02 var(--display); letter-spacing: -0.055em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pf-moves { display: flex; flex-wrap: wrap; gap: 8px 10px; margin-top: 6px; }
.pf-move { display: inline-flex; align-items: center; gap: 8px; min-height: 34px; padding: 6px 14px; border-radius: 999px; background: var(--surface-2); font: 600 14px var(--font); font-variant-numeric: tabular-nums; color: var(--text-2); }
.pf-move em { font-style: normal; font-weight: 500; color: var(--text-3); }
.pf-move.up { background: var(--ok-soft); color: var(--ok); }
.pf-move.down { background: var(--bad-soft); color: var(--bad); }
.pf-side { display: grid; gap: 12px; justify-items: end; text-align: right; min-width: 0; }
.pf-side small { color: var(--text-3); font-size: 12.5px; }
.pf-cur { display: grid; gap: 6px; justify-items: end; }
.pf-cur span { color: var(--text-3); font: 600 12.5px var(--font); }
.pf-cur select { min-height: 40px; padding: 0 12px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 600 14px var(--font); max-width: 100%; }
.pf-who { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; color: var(--text-2); font-size: 13.5px; }
.pf-mix { display: grid; gap: 18px; padding-bottom: 24px; }
.pf-mix .pg-h { padding-bottom: 0; }
.pf-bar { display: flex; gap: 2px; height: 14px; margin: 0 26px; border-radius: 8px; overflow: hidden; }
.pf-bar i { display: block; height: 100%; }
.pf-legend { list-style: none; margin: 0; padding: 0 26px; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px 24px; }
.pf-legend li { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto auto; gap: 10px; align-items: center; font-size: 14px; }
.pf-legend i { width: 10px; height: 10px; border-radius: 3px; }
.pf-legend span { color: var(--text-2); font-variant-numeric: tabular-nums; }
.pf-empty { margin: 0; padding: 4px 26px 26px; color: var(--text-3); font-size: 14px; }
.pf-table { display: grid; }
.pf-row { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, .7fr) minmax(0, .7fr); gap: 12px; align-items: center; padding: 14px 26px; border-top: 1px solid var(--border); font-size: 14px; }
.pf-head { color: var(--text-3); font: 600 12px var(--font); letter-spacing: .04em; text-transform: uppercase; border-top: 0; padding-top: 4px; padding-bottom: 10px; }
.pf-row .num { text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pf-head span:not(:first-child) { text-align: right; }
.pf-asset b { display: block; font-weight: 600; }
.pf-asset small, .pf-np { display: block; color: var(--text-3); font-size: 12.5px; }
.pf-val { font-weight: 600; }
.up { color: var(--ok); }
.down { color: var(--bad); }
.pf-chains { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; padding: 0 26px 26px; }
.pf-chain { display: grid; gap: 4px; padding: 16px 18px; border-radius: 18px; background: var(--surface-2); min-width: 0; }
.pf-chain span { color: var(--text-2); font: 600 13px var(--font); }
.pf-chain b { font: 600 20px/1.15 var(--display); letter-spacing: -0.03em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pf-chain small { color: var(--text-3); font-size: 12.5px; }
.pf-chain.off b { color: var(--warn); font-size: 16px; }
.pf-chain.empty { background: transparent; box-shadow: inset 0 0 0 1px var(--border); }
.pf-chain.empty b { color: var(--text-3); }
@media (max-width: 900px) {
  .pf-hero { grid-template-columns: minmax(0, 1fr); }
  .pf-side { justify-items: start; text-align: left; }
  .pf-cur { justify-items: start; }
  .pf-who { justify-content: flex-start; }
}
@media (max-width: 720px) {
  .pf-hero { padding: 22px 18px; }
  .pf-bar { margin: 0 18px; }
  .pf-legend { padding: 0 18px; }
  .pf-empty { padding: 0 18px 20px; }
  .pf-head { display: none; }
  .pf-row { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; padding: 14px 18px; }
  .pf-row > :nth-child(2) { grid-column: 1; text-align: left; color: var(--text-2); }
  .pf-row > :nth-child(3) { display: none; }
  .pf-row > :nth-child(4) { grid-column: 2; grid-row: 1; }
  .pf-row > :nth-child(5) { grid-column: 2; grid-row: 2; }
  .pf-row > :nth-child(6) { display: none; }
  .pf-chains { padding: 0 18px 20px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
