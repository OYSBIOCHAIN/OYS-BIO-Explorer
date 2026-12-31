<script setup>
// Chain statistics: the network right now, its totals, and a row per day
// over a chosen window, in sections (blocks and transactions, fees, gas, addresses, contracts, tokens) with the top lists of the
// window. Every figure comes from this explorer's index: GET /api/chainstats?days=7|30|90|365|all.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import { Loading, NO_ANSWER } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { net } from '../lib/net.js';
import { sym, chainName, isTestnet, feeVault, labelOf } from '../lib/store.js';
import { areaChart, stackChart } from '../lib/charts.js';
import { dayLabel, group } from '../lib/format.js';

const route = useRoute();
const router = useRouter();
const WINDOWS = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All time']];
const win = computed(() => (WINDOWS.some(([k]) => k === route.query.days) ? String(route.query.days) : '30'));
const s = ref(null);
const error = ref('');
const failed = ref(false);
const loading = ref(false);
const els = {};
const host = (k) => (el) => { if (el) els[k] = el; };

async function load() {
  const w = win.value; // a late answer for another window is dropped
  loading.value = true;
  error.value = '';
  failed.value = false;
  try {
    const d = await api(`/chainstats?days=${w}`);
    if (win.value === w) s.value = d;
  } catch (e) {
    if (win.value !== w) return;
    error.value = NO_ANSWER.test(e.message) ? '' : e.message;
    failed.value = true;
  } finally {
    if (win.value === w) loading.value = false;
  }
}
watch(win, load);
let timer;
onMounted(() => { load(); timer = everySeen(load, 5 * 60 * 1000); });
onBeforeUnmount(() => clearSeen(timer));
const setWin = (k) => router.replace({ query: { ...route.query, days: k } });

// numbers
// plain decimals, never 1e-9 notation: three significant digits below 1, and at most 18 decimals (one wei)
const sig = (v, d = 4) => (!v ? '0' : Math.abs(v) >= 1 ? v.toLocaleString('en-US', { maximumFractionDigits: d }) : Math.abs(v) < 1e-18 ? '0' : v.toLocaleString('en-US', { maximumSignificantDigits: 3, maximumFractionDigits: 18 }));
// coin amounts: below a millionth of a coin only "< 0.000001" (the exact figure is in the chart's tooltip and the API)
const coin = (v) => (v > 0 && v < 1e-6 ? `<\u00a00.000001 ${sym()}` : `${sig(v)} ${sym()}`);
// gas prices: in gwei, or in wei when they are below a thousandth of a gwei (the Testnet base fee is a few wei)
const gw = (v) => (v == null ? '—' : v > 0 && v < 0.001 ? `${group(Math.round(v * 1e9))} wei` : `${sig(v, 3)} gwei`);
const big = (v) => (v >= 1e12 ? `${(v / 1e12).toFixed(2)}T` : v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : group(Math.round(v)));
const chg = (k) => (s.value && s.value.change ? s.value.change[k] : null);
// from ten times on, the change is a factor: 17 times is read faster than 1,643%
const chgText = (v) => (v == null ? '' : v >= 900 ? `▲ ${group(Math.round(v / 100 + 1))}×` : `${v > 0 ? '▲' : v < 0 ? '▼' : ''} ${Math.abs(v).toFixed(1)}%`);
const tone = (v, inverse = false) => (v == null || v === 0 ? '' : (v > 0) !== inverse ? 'up' : 'down');
// the window the figures on the page belong to: the one chosen, or the one before until its answer is here
const has = computed(() => (s.value && WINDOWS.some(([k]) => k === String(s.value.window)) ? String(s.value.window) : win.value));
const winText = computed(() => (has.value === 'all' ? 'since the first block' : `last ${WINDOWS.find(([k]) => k === has.value)[1]}`));
const blockTimeText = computed(() => (s.value && s.value.now.blockTime != null ? `${sig(s.value.now.blockTime, 2)} s` : '—'));
const testnetPath = computed(() => {
  const t = net.list.find((n) => n.key === 'testnet');
  return t ? `${t.path || ''}/stats` : '';
});
const quiet = computed(() => s.value && !s.value.network.testnet && s.value.sums.txs < s.value.days);

const tiles = computed(() => (s.value ? [
  ['Transactions', group(s.value.totals.txs), 'since block 0'],
  ['Per second now', sig(s.value.now.tps5m, 3), `${group(s.value.now.txs5m)} in the last 5 minutes`],
  ['Block time', blockTimeText.value, 'last 200 blocks'],
  ['Addresses', group(s.value.totals.addresses), 'seen on the chain'],
  ['Contracts', group(s.value.totals.contracts), `${group(s.value.totals.verified)} verified`],
  ['Fees burned', coin(s.value.totals.burned).replace(` ${sym()}`, ''), feeVault() ? `${sym()} in base fees before block ${group(feeVault().block)}` : `${sym()} in base fees since block 0`],
] : []));

// charts
const COL = { calls: 'var(--chart)', coin: 'var(--chart-2, #7fb63c)', deploys: 'var(--chart-3, #c97b22)' };
function draw() {
  const d = s.value;
  if (!d) return;
  const every = Math.max(1, Math.round(d.daily.length / 7));
  const pts = (k, fmt = (v) => group(Math.round(v))) => d.daily.map((r) => ({ label: dayLabel(r.day), value: r[k], tipLabel: dayLabel(r.day, true), tipValue: fmt(r[k]) }));
  const area = (key, k, label, fmt, fmtY) => { if (els[key]) areaChart(els[key], pts(k, fmt), { label, xLabelEvery: every, ...(fmtY ? { fmtY, floor: 1e-18 } : {}) }); };
  area('blocks', 'blocks', 'Blocks per day');
  if (els.txs) {
    stackChart(els.txs, d.daily.map((r) => ({ label: dayLabel(r.day), tipLabel: dayLabel(r.day, true), values: { calls: r.calls, coin: r.coin, deploys: r.deploys } })), {
      label: 'Transactions per day by kind', xLabelEvery: every,
      series: [{ key: 'calls', label: 'contract calls', color: COL.calls }, { key: 'coin', label: `${sym()} transfers`, color: COL.coin }, { key: 'deploys', label: 'deployments', color: COL.deploys }],
    });
  }
  const small = (v) => (v > 0 && v < 1e-6 ? `${sig(v * 1e9, 3)} gwei` : sig(v, 6)); // 1 gwei = 0.000000001: a label with nine zeros runs out of the card
  area('fees', 'fees', `Fees per day in ${sym()}`, coin, small);
  area('burned', 'burned', `Base fee burned per day in ${sym()}`, coin, small);
  if (els.avgfee) areaChart(els.avgfee, d.daily.map((r) => ({ label: dayLabel(r.day), value: r.txs ? r.fees / r.txs : 0, tipLabel: dayLabel(r.day, true), tipValue: coin(r.txs ? r.fees / r.txs : 0) })), { label: 'Average transaction fee', xLabelEvery: every, fmtY: small, floor: 1e-18 });
  area('gasprice', 'avgGasPrice', 'Average gas price per day', gw, (v) => sig(v, 3));
  area('gas', 'gas', 'Gas used per day', (v) => `${big(v)} gas`, big);
  if (els.gasblock) areaChart(els.gasblock, d.daily.map((r) => ({ label: dayLabel(r.day), value: r.blocks ? r.gas / r.blocks : 0, tipLabel: dayLabel(r.day, true), tipValue: `${group(Math.round(r.blocks ? r.gas / r.blocks : 0))} gas` })), { label: 'Average gas per block', xLabelEvery: every, fmtY: big });
  area('active', 'active', 'Active addresses per day');
  area('newacc', 'newAccounts', 'New addresses per day');
  area('newcon', 'newContracts', 'New contracts per day');
  area('verified', 'verified', 'Contracts verified per day');
  area('transfers', 'tokenTransfers', 'Token transfers per day');
  area('newtok', 'newTokens', 'New tokens per day');
}
watch(s, () => nextTick(draw));
// an address like /stats#st-gas opens at that section, once the figures are there
watch(s, () => nextTick(() => { if (/^#st-\w+$/.test(route.hash)) document.getElementById(route.hash.slice(1))?.scrollIntoView(); }), { once: true });
const sections = [['overview', 'Overview'], ['blocks', 'Blocks and transactions'], ['fees', 'Fees'], ['gas', 'Gas'], ['accounts', 'Addresses'], ['contracts', 'Contracts'], ['tokens', 'Tokens']];
// the second line only when it says more than the label the address already shows
const named = (r) => r.label && r.label !== labelOf(r.address);
const jump = (id) => document.getElementById(`st-${id}`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
</script>

<template>
  <div class="st">
    <div class="wrap page-head st-head">
      <div class="crumbs"><RouterLink to="/">Home</RouterLink><span aria-hidden="true">/</span>Stats</div>
      <h1>Chain statistics</h1>
      <p class="st-sub">{{ chainName() }}, from this explorer's index of every block. Figures per UTC day.</p>
    </div>
    <nav class="st-nav" aria-label="Sections">
      <div class="wrap st-nav-in">
        <div class="st-tabs"><button v-for="[id, t] in sections" :key="id" type="button" @click="jump(id)">{{ t }}</button></div>
        <label class="st-win"><span>Window</span>
          <select :value="win" data-test="st-window" aria-label="Window" @change="setWin($event.target.value)">
            <option v-for="[k, t] in WINDOWS" :key="k" :value="k">{{ t }}</option>
          </select>
        </label>
      </div>
    </nav>

    <div class="wrap st-body">
      <div v-if="failed && !s" class="notice err" role="alert" data-test="page-error"><b>Could not read the statistics just now.</b> {{ error }} <button class="btn sm st-again" type="button" :disabled="loading" @click="load">Try again</button></div>
      <Loading v-else-if="!s" />
      <template v-else>
        <div v-if="failed && has !== win" class="notice err" role="alert" data-test="st-other-window"><b>Could not read the window you chose just now.</b> The figures below are {{ has === 'all' ? 'from all time' : `of the ${winText}` }}. <button class="btn sm st-again" type="button" :disabled="loading" @click="load">Try again</button></div>
        <div v-if="quiet" class="notice st-quiet" data-test="st-quiet">
          Few transactions on {{ chainName() }} so far: until Network Launch most activity is on the Testnet.
          <a v-if="testnetPath && !isTestnet()" :href="testnetPath">See the Testnet statistics</a>
        </div>

        <section id="st-overview" class="st-tiles" data-test="st-tiles">
          <div v-for="[k, v, n] in tiles" :key="k" class="st-tile"><span>{{ k }}</span><b :class="{ long: String(v).length > 8 }">{{ v }}</b><small>{{ n }}</small></div>
        </section>

        <h2 id="st-blocks" class="st-h">Blocks and transactions <small>{{ winText }}</small></h2>
        <div class="st-grid two">
          <section class="card st-card">
            <div class="st-ch"><div><h3>Blocks</h3><p>{{ blockTimeText }} apart now · head #{{ group(s.now.head || 0) }}</p></div><div class="st-num"><b>{{ group(s.sums.blocks) }}</b><em :class="tone(chg('blocks'))">{{ chgText(chg('blocks')) }}</em></div></div>
            <div :ref="host('blocks')" class="st-chart"></div>
            <RouterLink class="st-more" to="/blocks">All blocks</RouterLink>
          </section>
          <section class="card st-card">
            <div class="st-ch"><div><h3>Transactions</h3><p>{{ sig(s.now.tps5m, 3) }} a second now</p></div><div class="st-num"><b data-test="st-txs">{{ group(s.sums.txs) }}</b><em :class="tone(chg('txs'))">{{ chgText(chg('txs')) }}</em></div></div>
            <div :ref="host('txs')" class="st-chart"></div>
            <ul class="st-legend"><li><i :style="{ background: COL.calls }"></i>Contract calls</li><li><i :style="{ background: COL.coin }"></i>{{ sym() }} transfers</li><li><i :style="{ background: COL.deploys }"></i>Deployments</li></ul>
            <RouterLink class="st-more" to="/txs">All transactions</RouterLink>
          </section>
        </div>

        <h2 id="st-fees" class="st-h">Fees <small>{{ winText }}</small></h2>
        <div class="st-grid three">
          <section class="card st-card">
            <div class="st-ch"><h3>Transaction fees</h3><div class="st-num"><b>{{ coin(s.sums.fees) }}</b><em :class="tone(chg('fees'))">{{ chgText(chg('fees')) }}</em></div></div>
            <div :ref="host('fees')" class="st-chart"></div>
          </section>
          <section class="card st-card">
            <div class="st-ch"><h3>Average fee</h3><div class="st-num"><b>{{ coin(s.sums.avgFee) }}</b><em :class="tone(chg('avgFee'), true)">{{ chgText(chg('avgFee')) }}</em></div></div>
            <div :ref="host('avgfee')" class="st-chart"></div>
          </section>
          <section class="card st-card">
            <div class="st-ch"><h3>Base fee burned</h3><div class="st-num"><b>{{ coin(s.sums.burned) }}</b><em :class="tone(chg('burned'))">{{ chgText(chg('burned')) }}</em></div></div>
            <div :ref="host('burned')" class="st-chart"></div>
          </section>
        </div>
        <p class="st-note">A plain {{ sym() }} transfer cost {{ s.sums.transferCost ? coin(s.sums.transferCost) : '—' }} on average over the window. <template v-if="feeVault()">Before block {{ group(feeVault().block) }} the base fee of every block was burned; since that block every gas fee, base fee and tip, goes to the <RouterLink :to="`/address/${feeVault().address}`">fee vault</RouterLink> and nothing is burned.</template><template v-else>The base fee of every block is burned: it leaves the supply.</template></p>

        <h2 id="st-gas" class="st-h">Gas <small>{{ winText }}</small></h2>
        <div class="st-gas">
          <div class="st-tiers" data-test="st-gas-now">
            <div><span><i class="slow"></i>Slow</span><b>{{ gw(s.now.gas && s.now.gas.slow) }}</b></div>
            <div><span><i class="avg"></i>Average</span><b>{{ gw(s.now.gas && s.now.gas.average) }}</b></div>
            <div><span><i class="fast"></i>Fast</span><b>{{ gw(s.now.gas && s.now.gas.fast) }}</b></div>
            <small>Now, from the transactions in the last 20 blocks; without any, the price the network suggests. A transfer is 21,000 gas.</small>
          </div>
          <div class="st-grid three st-gas-charts">
            <section class="card st-card">
              <div class="st-ch"><h3>Average gas price</h3><div class="st-num"><b>{{ gw(s.sums.avgGasPrice) }}</b></div></div>
              <div :ref="host('gasprice')" class="st-chart"></div>
            </section>
            <section class="card st-card">
              <div class="st-ch"><h3>Gas per block</h3><div class="st-num"><b>{{ group(Math.round(s.sums.gasPerBlock)) }}</b></div></div>
              <div :ref="host('gasblock')" class="st-chart"></div>
            </section>
            <section class="card st-card">
              <div class="st-ch"><h3>Gas used</h3><div class="st-num"><b>{{ big(s.sums.gas) }}</b><em :class="tone(chg('gas'))">{{ chgText(chg('gas')) }}</em></div></div>
              <div :ref="host('gas')" class="st-chart"></div>
            </section>
          </div>
        </div>
        <div class="st-grid two">
          <section class="card st-card st-list">
            <h3>Top gas spenders</h3>
            <p v-if="!s.topSpenders.length" class="st-empty">No transactions in this window.</p>
            <div v-else class="rows"><table class="st-table"><thead><tr><th>#</th><th>Address</th><th class="r">Fees paid</th><th class="r">Txns</th></tr></thead>
              <tbody><tr v-for="(r, i) in s.topSpenders" :key="r.address"><td class="c-x">{{ i + 1 }}</td><td class="c-w"><Addr :address="r.address" /><small v-if="named(r)" class="st-name">{{ r.label }}</small></td><td class="r c-l" data-l="Fees paid">{{ coin(r.fees) }}</td><td class="r c-r" data-l="Txns">{{ group(r.txs) }}</td></tr></tbody>
            </table></div>
          </section>
          <section class="card st-card st-list">
            <h3>Gas-heavy contracts</h3>
            <p v-if="!s.gasHeavy.length" class="st-empty">No contract calls in this window.</p>
            <div v-else class="rows"><table class="st-table"><thead><tr><th>#</th><th>Contract</th><th class="r">Gas used</th><th class="r">Fees</th></tr></thead>
              <tbody><tr v-for="(r, i) in s.gasHeavy" :key="r.address"><td class="c-x">{{ i + 1 }}</td><td class="c-w"><Addr :address="r.address" /><span v-if="r.verified" class="st-ok">verified</span><small v-if="named(r)" class="st-name">{{ r.label }}</small></td><td class="r c-l" data-l="Gas used">{{ group(r.gas) }}</td><td class="r c-r" data-l="Fees">{{ coin(r.fees) }}</td></tr></tbody>
            </table></div>
          </section>
        </div>
        <p class="st-note">Fees paid count every transaction an address sent, failed ones included. Gas-heavy contracts count the gas of transactions sent straight to them.</p>

        <h2 id="st-accounts" class="st-h">Addresses <small>{{ winText }}</small></h2>
        <div class="st-grid two">
          <section class="card st-card">
            <div class="st-ch"><h3>Active addresses</h3><div class="st-num"><b>{{ group(s.sums.active) }}</b><em :class="tone(chg('active'))">{{ chgText(chg('active')) }}</em></div></div>
            <div :ref="host('active')" class="st-chart"></div>
          </section>
          <section class="card st-card">
            <div class="st-ch"><h3>New addresses</h3><div class="st-num"><b>{{ group(s.sums.newAccounts) }}</b><em :class="tone(chg('newAccounts'))">{{ chgText(chg('newAccounts')) }}</em></div></div>
            <div :ref="host('newacc')" class="st-chart"></div>
          </section>
        </div>
        <p class="st-note">Active: addresses that sent a transaction that day; the window figure counts each address once. New: addresses seen for the first time, as sender or receiver of a transaction or a token.</p>

        <h2 id="st-contracts" class="st-h">Contracts <small>{{ winText }}</small></h2>
        <div class="st-grid two">
          <section class="card st-card">
            <div class="st-ch"><h3>New contracts</h3><div class="st-num"><b>{{ group(s.sums.newContracts) }}</b><em :class="tone(chg('newContracts'))">{{ chgText(chg('newContracts')) }}</em></div></div>
            <div :ref="host('newcon')" class="st-chart"></div>
          </section>
          <section class="card st-card">
            <div class="st-ch"><h3>Verified</h3><div class="st-num"><b>{{ group(s.sums.verified) }}</b><em :class="tone(chg('verified'))">{{ chgText(chg('verified')) }}</em></div></div>
            <div :ref="host('verified')" class="st-chart"></div>
            <RouterLink class="st-more" to="/verify">Verify a contract</RouterLink>
          </section>
        </div>
        <section class="card st-card st-list">
          <h3>Busiest contracts</h3>
          <p v-if="!s.busiest.length" class="st-empty">No contract calls in this window.</p>
          <div v-else class="rows"><table class="st-table" data-test="st-busiest"><thead><tr><th>#</th><th>Contract</th><th class="r">Transactions</th><th class="r">Callers</th></tr></thead>
            <tbody><tr v-for="(r, i) in s.busiest" :key="r.address"><td class="c-x">{{ i + 1 }}</td><td class="c-w"><Addr :address="r.address" /><span v-if="r.verified" class="st-ok">verified</span><small v-if="named(r)" class="st-name">{{ r.label }}</small></td><td class="r c-l" data-l="Transactions">{{ group(r.txs) }}</td><td class="r c-r" data-l="Callers">{{ group(r.callers) }}</td></tr></tbody>
          </table></div>
        </section>
        <p class="st-note">Successful transactions sent straight to a contract; callers are the distinct addresses that sent them. New contracts include those made by other contracts (factories).</p>

        <h2 id="st-tokens" class="st-h">Tokens <small>{{ winText }}</small></h2>
        <div class="st-grid two">
          <section class="card st-card">
            <div class="st-ch"><h3>Token transfers</h3><div class="st-num"><b>{{ group(s.sums.tokenTransfers) }}</b><em :class="tone(chg('tokenTransfers'))">{{ chgText(chg('tokenTransfers')) }}</em></div></div>
            <div :ref="host('transfers')" class="st-chart"></div>
          </section>
          <section class="card st-card">
            <div class="st-ch"><h3>New tokens</h3><div class="st-num"><b>{{ group(s.sums.newTokens) }}</b><em :class="tone(chg('newTokens'))">{{ chgText(chg('newTokens')) }}</em></div></div>
            <div :ref="host('newtok')" class="st-chart"></div>
            <RouterLink class="st-more" to="/tokens">All tokens</RouterLink>
          </section>
        </div>
        <section class="card st-card st-list">
          <h3>Most moved tokens</h3>
          <p v-if="!s.topTokens.length" class="st-empty">No token transfers in this window.</p>
          <div v-else class="rows"><table class="st-table"><thead><tr><th>#</th><th>Token</th><th class="r">Transfers</th><th class="r">Senders</th><th class="r">Holders</th></tr></thead>
            <tbody><tr v-for="(r, i) in s.topTokens" :key="r.address"><td class="c-x">{{ i + 1 }}</td><td class="c-w"><RouterLink :to="`/token/${r.address}`"><b>{{ r.symbol || 'Token' }}</b></RouterLink> <small class="faint">{{ r.name }}<template v-if="r.kind"> · {{ r.kind }}</template></small></td><td class="r c-n" data-l="Transfers">{{ group(r.transfers) }}</td><td class="r c-n" data-l="Senders">{{ group(r.senders) }}</td><td class="r c-r" data-l="Holders">{{ group(r.holders) }}</td></tr></tbody>
          </table></div>
        </section>

        <p class="st-foot">Updated every five minutes{{ loading ? ' · reading…' : '' }} · {{ group(s.totals.tokens) }} tokens · {{ group(s.totals.tokenTransfers) }} token transfers in all · API <code>GET /api/chainstats?days=30</code></p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.st-head h1 { margin: 6px 0 4px; }
.st-sub { margin: 0; color: var(--text-2); }
.st-nav { position: sticky; top: 0; z-index: 5; background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(10px); border-bottom: 1px solid var(--border); }
.st-nav-in { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.st-tabs { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.st-tabs button { min-height: 44px; padding: 0 12px; border: 0; background: none; color: var(--text-2); font: 600 var(--fs-small) var(--font); white-space: nowrap; cursor: pointer; border-radius: 10px; }
.st-tabs button:hover { color: var(--text); background: var(--surface-2); }
.st-win { display: flex; align-items: center; gap: 8px; color: var(--text-3); font: 600 var(--fs-small) var(--font); }
.st-win select { min-height: 36px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--border-strong); background: var(--surface); color: var(--text); font: 600 var(--fs-body) var(--font); }
.st-body { display: grid; gap: 16px; padding-top: 22px; padding-bottom: 40px; }
.st-quiet a { margin-left: 6px; font-weight: 600; }
.st-tiles { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 0; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); overflow: hidden; scroll-margin-top: 70px; }
.st-tile { display: grid; align-content: start; gap: 4px; padding: 18px 20px; border-left: 1px solid var(--border); min-width: 0; }
.st-tile:first-child { border-left: 0; }
.st-tile span { color: var(--text-3); font: 600 var(--fs-small) var(--font); }
.st-tile b { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.st-tile small { color: var(--text-3); font-size: var(--fs-small); }
.st-tile b.long { font-size: var(--fs-h3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-h { display: flex; align-items: baseline; gap: 10px; margin: 18px 0 0; font: 600 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); scroll-margin-top: 70px; }
.st-h small { color: var(--text-3); font: 500 var(--fs-small) var(--font); letter-spacing: 0; }
.st-grid { display: grid; gap: 16px; }
.st-grid.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.st-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.st-card { display: grid; align-content: start; gap: 6px; padding: 20px 8px 14px; min-width: 0; }
.st-ch { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 0 14px; }
.st-ch h3 { margin: 0; font: 600 var(--fs-body) var(--font); }
.st-ch p { margin: 4px 0 0; color: var(--text-3); font-size: var(--fs-small); }
.st-num { display: grid; justify-items: end; gap: 2px; text-align: right; }
.st-num b { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.st-num em { font: 600 var(--fs-small) var(--font); font-style: normal; color: var(--text-3); font-variant-numeric: tabular-nums; }
.st-num em.up { color: var(--ok); }
.st-num em.down { color: var(--bad); }
.st-chart { min-height: 120px; }
.st-more { justify-self: end; padding: 0 14px; font: 600 var(--fs-small) var(--font); }
.st-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; list-style: none; margin: 0; padding: 0 14px; color: var(--text-2); font-size: var(--fs-small); }
.st-legend li { display: inline-flex; align-items: center; gap: 6px; }
.st-legend i { width: 10px; height: 10px; border-radius: 3px; }
.st-note { margin: -4px 0 0; color: var(--text-3); font-size: var(--fs-small); max-width: 90ch; }
.st-gas { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 16px; }
.st-tiers { display: grid; gap: 10px; align-content: start; }
.st-tiers > div { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); }
.st-tiers span { display: inline-flex; align-items: center; gap: 8px; color: var(--text-2); font-size: var(--fs-small); }
.st-tiers b { font: 600 var(--fs-body) var(--font); font-variant-numeric: tabular-nums; }
.st-tiers i { width: 8px; height: 8px; border-radius: 50%; }
.st-tiers i.slow { background: #c94c4c; }
.st-tiers i.avg { background: #c97b22; }
.st-tiers i.fast { background: #3f9d58; }
.st-tiers small { color: var(--text-3); font-size: var(--fs-small); }
.st-list { padding: 20px 22px 14px; }
.st-list h3 { margin: 0 0 6px; font: 600 var(--fs-body) var(--font); }
.st-empty { margin: 4px 0 8px; color: var(--text-3); font-size: var(--fs-small); }
.st-table { width: 100%; border-collapse: collapse; font-size: var(--fs-small); }
.st-table th { text-align: left; color: var(--text-3); font: 600 var(--fs-label) var(--font); padding: 8px 6px; border-bottom: 1px solid var(--border); }
.st-table td { padding: 10px 6px; border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; vertical-align: middle; }
.st-table tr:last-child td { border-bottom: 0; }
.st-table .r { text-align: right; }
.st-name { display: block; margin: 2px 0 0 26px; color: var(--text-3); font-size: var(--fs-small); }
.st-ok { margin-left: 6px; padding: 1px 7px; border-radius: 999px; background: var(--ok-soft); color: var(--ok); font: 600 var(--fs-label) var(--font); }
.st-foot { color: var(--text-3); font-size: var(--fs-small); }
@media (max-width: 1100px) {
  .st-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .st-tile:nth-child(4) { border-left: 0; }
  .st-tile:nth-child(n + 4) { border-top: 1px solid var(--border); }
  .st-grid.three { grid-template-columns: minmax(0, 1fr); }
  .st-grid.two:has(> .st-list) { grid-template-columns: minmax(0, 1fr); }
  .st-gas { grid-template-columns: 1fr; }
  .st-tiers { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .st-tiers small { grid-column: 1 / -1; }
}
@media (max-width: 760px) {
  .st-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .st-tile:nth-child(odd) { border-left: 0; }
  .st-tile:nth-child(4) { border-left: 1px solid var(--border); }
  .st-tile:nth-child(n + 3) { border-top: 1px solid var(--border); }
  .st-grid.two { grid-template-columns: minmax(0, 1fr); }
  .st-tiers { grid-template-columns: 1fr; }
  .st-win span { display: none; }
}
</style>
