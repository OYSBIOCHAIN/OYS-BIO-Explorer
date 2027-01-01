<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Addr from '../components/Addr.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { chainName, isTestnet, sym } from '../lib/store.js';
import { group, units } from '../lib/format.js';
import { areaChart } from '../lib/charts.js';

const d = ref(null);
const error = ref(null);
const chartEl = ref(null);
let timer = null;
async function load() {
  try {
    d.value = await api('/supply');
    error.value = null;
  } catch (e) {
    if (!d.value) error.value = e.message;
  }
}
onMounted(() => {
  load();
  timer = setInterval(() => document.visibilityState === 'visible' && load(), 15000);
});
onBeforeUnmount(() => clearInterval(timer));

const total = computed(() => (d.value ? BigInt(d.value.totalSupply) : 1n));
const oysNum = (wei) => Number(BigInt(wei) / 10n ** 12n) / 1e6;
const share = (wei) => Number((BigInt(wei) * 10n ** 10n) / total.value) / 1e8;
const trim = (x) => String(x).replace(/\.?0+$/, '');
function amountText(wei) {
  const n = oysNum(wei);
  if (n >= 1e9) return `${trim((Math.floor(n / 1e7) / 100).toFixed(2))}B`;
  if (n >= 1e6) return `${trim((Math.floor(n / 1e4) / 100).toFixed(2))}M`;
  if (n >= 1e3) return group(Math.floor(n));
  return trim(n.toFixed(n >= 1 ? 2 : 6)) || '0';
}
const pctText = (p) => (p >= 10 ? p.toFixed(1) : p >= 0.01 ? p.toFixed(2) : p > 0 ? '< 0.01' : '0') + '%';
const buckets = computed(() => {
  if (!d.value) return [];
  const b = d.value.buckets;
  return [
    { key: 'circulating', name: 'Circulating', note: 'Free in wallets and contracts outside the allocations', wei: b.circulating },
    { key: 'locked', name: 'Locked', note: 'In vesting and claim contracts, not yet released or claimed', wei: b.locked },
    { key: 'company', name: 'Held by the company', note: 'In the allocation Safes and timelocks, and in the reward contracts until it is earned', wei: b.company },
    { key: 'burned', name: 'Burned', note: 'Base fees burned before the fee vault started', wei: b.burned },
  ].map((x) => ({ ...x, pct: share(x.wei) }));
});
const curve = computed(() => (d.value && d.value.schedule ? d.value.schedule.curve : null));
// Tokenomics v3: the release plan that replaces the dates of the genesis contracts before the listing
const notice = computed(() => (d.value && d.value.schedule && d.value.schedule.notice) || null);
const byPrice = computed(() => (d.value ? d.value.allocations.filter((a) => a.schedule && a.schedule.rule).reduce((s, a) => s + a.percent * (1 - (a.schedule.atLaunchPercent || 0) / 100), 0) : 0));
// test coins have no release plan: the wallets of the Testnet genesis are listed with their balances only
const testOnly = computed(() => isTestnet());
const firstAt = (p) => (curve.value ? (curve.value.find((c) => c.percent >= p - 1e-9) || {}).month : null);
const summary = computed(() => {
  if (!curve.value) return '';
  const atLaunch = curve.value[0].percent;
  const half = firstAt(50);
  const all = firstAt(100 - byPrice.value);
  const last = all == null ? '' : byPrice.value ? `, ${pctText(100 - byPrice.value)} by month ${all}; the other ${pctText(byPrice.value)} only at $0.80 or more` : `, all of it by month ${all}`;
  return `${pctText(atLaunch)} ${notice.value ? 'released at the listing' : 'free at launch'}${half != null ? `, half by month ${half}` : ''}${last}.`;
});
function drawChart() {
  if (!chartEl.value || !curve.value) return;
  areaChart(chartEl.value, curve.value.map((c) => ({
    label: c.month === 0 ? 'Launch' : `M${c.month}`, value: Math.round(c.percent * 100) / 100,
    tipLabel: c.month === 0 ? 'At launch' : `Month ${c.month}`, tipValue: `${pctText(c.percent)} of the supply unlocked`,
  })), { label: 'Share of the supply unlocked, by month after Network Launch', xLabelEvery: 6 });
}
watch(curve, () => nextTick(drawChart));

const kindName = { claim: 'Claim contract', vesting: 'Vesting contract', timelock: '48-hour timelock', safe: 'Safe multisig', address: 'Allocation address' };
function scheduleText(s) {
  if (!s) return 'Not scheduled';
  if (s.payments) return `${group(s.payments[0][1])} at the listing, the rest on ${s.payments.length - 1} fixed days up to month ${s.months[1]}`;
  if (s.back) return `${group(s.back.oys)} paid out in November 2026 go back in before the listing, then daily over one year from month ${s.back.startDay / 30 + 1}; the rest daily in months ${s.months[0]} to ${s.months[1]}`;
  if (s.paidOut) return `${group(s.paidOut)} already paid out, the rest daily in months ${s.months[0]} to ${s.months[1]}`;
  if (s.rule) return `${s.atLaunchPercent}% at the listing, ${s.rule}`;
  if (s.daily) {
    const [from, to] = s.months;
    if (s.dailyPercent) return `${s.atLaunchPercent}% at the listing, then ${s.dailyPercent}% a day in months ${from} to ${to}`;
    return s.atLaunchPercent ? `${s.atLaunchPercent}% at the listing, then daily in months ${from} to ${to}` : `Nothing before month ${from}, then daily to month ${to}`;
  }
  if (!s.months) return (s.atLaunchPercent || 0) >= 100 ? 'All free at launch' : `${s.atLaunchPercent || 0}% at launch`;
  const [first, last] = s.months;
  const n = last - first + 1;
  const parts = [];
  if (s.atLaunchPercent) parts.push(`${s.atLaunchPercent}% at launch`);
  if (first > 1) parts.push(`${first - 1}-month cliff`);
  parts.push(`${n} monthly releases (months ${first} to ${last})`);
  return parts.join(', ');
}
const startText = (s) => (!s ? '—' : s.back ? `Month ${s.back.startDay / 30 + 1}` : (s.atLaunchPercent && !s.paidOut) || (s.months && s.months[0] === 1) ? 'At the listing' : s.months ? `Month ${s.months[0]}` : '—');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
</script>

<template>
  <div v-if="error || !d">
    <PageHead art="supply" :crumbs="['Supply & unlocks']" title="Supply &amp; unlocks," quiet="read from the chain." />
    <div class="wrap desk">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else />
    </div>
  </div>
  <div v-else>
    <PageHead art="supply" :crumbs="['Supply & unlocks']" title="Supply &amp; unlocks," quiet="read from the chain."
      :sub="`${chainName()} has a fixed supply of ${group(units(d.totalSupply, 18, 0))} ${sym()}, all created in the genesis block. Every balance below is live.`" />
    <div class="wrap sp-wrap desk">
      <div class="sp-tiles">
        <section class="card sp-tile">
          <span class="sp-k">Total supply</span>
          <b class="sp-v">{{ amountText(d.totalSupply) }} <small>{{ sym() }}</small></b>
          <span class="faint">Fixed in genesis, no minting</span>
        </section>
        <section v-for="b in buckets" :key="b.key" class="card sp-tile">
          <span class="sp-k"><i class="sw" :class="`sw-${b.key}`" aria-hidden="true" />{{ b.name }}</span>
          <b class="sp-v">{{ b.key === 'burned' ? units(b.wei, 18, 6) : amountText(b.wei) }} <small>{{ sym() }}</small></b>
          <span class="faint">{{ pctText(b.pct) }} · {{ b.note }}</span>
        </section>
      </div>

      <section class="card">
        <div class="card-h"><h2>Where the supply is now</h2><span class="sub">Live balances</span></div>
        <div class="card-b">
          <div class="sp-bar" role="img" :aria-label="buckets.map((b) => `${b.name} ${pctText(b.pct)}`).join(', ')">
            <span v-for="b in buckets" :key="b.key" :class="`sw-${b.key}`" :style="{ width: `${Math.max(b.pct, b.pct > 0 ? 0.4 : 0)}%` }" :title="`${b.name}: ${pctText(b.pct)}`" />
          </div>
          <ul class="sp-legend">
            <li v-for="b in buckets" :key="b.key"><i class="sw" :class="`sw-${b.key}`" aria-hidden="true" /><b>{{ b.name }}</b> {{ pctText(b.pct) }}</li>
          </ul>
        </div>
      </section>

      <section v-if="curve" class="card">
        <div class="card-h">
          <h2>Release schedule</h2>
          <span class="sub">{{ d.schedule.source === 'chain' ? 'Release dates read from the vesting and claim contracts' : notice ? 'Release plan' : 'Planned: written on chain at the official genesis' }}</span>
        </div>
        <div class="chart-meta"><div><b>{{ summary }}</b>Share of the supply unlocked, by month after Network Launch</div></div>
        <div ref="chartEl" class="chart" />
        <p v-if="notice" class="sp-note faint" data-test="plan-notice">{{ notice }} The share at the listing is 8,500,000 for the first pool and both sales, 120,000 for the mining pool, and 300,000 for the first part of the airdrop.</p>
      </section>

      <section class="card">
        <div class="card-h">
          <h2>Allocations</h2>
          <span class="sub">{{ testOnly ? `${d.allocations.length} test wallets` : `${d.allocations.length} allocations` }}</span>
        </div>
        <div class="table-wrap">
          <table class="sp-table">
            <thead><tr><th>Allocation</th><th v-if="!testOnly" class="r">Amount</th><th v-if="!testOnly">Schedule</th><th>Held by</th><th class="r">Balance now</th><th v-if="!testOnly">{{ notice ? 'Starts' : 'Releases' }}</th></tr></thead>
            <tbody>
              <tr v-for="a in d.allocations" :key="a.key">
                <td><b>{{ a.label }}</b></td>
                <td v-if="!testOnly" class="r" data-l="Amount">{{ group(units(a.amount, 18, 0)) }}<span class="faint">{{ a.percent }}% of the supply</span></td>
                <td v-if="!testOnly" class="sp-sched" data-l="Schedule">{{ scheduleText(a.schedule) }}</td>
                <td data-l="Held by">
                  <div v-if="a.holders.length" class="sp-holders">
                    <div v-for="h in a.holders" :key="h.address"><span>{{ kindName[h.kind] }}</span><Addr :address="h.address" no-label /></div>
                  </div>
                  <span v-else class="faint">Published at Network Launch</span>
                </td>
                <td class="r" data-l="Balance now">{{ a.holders.length ? group(units(a.holders.reduce((s, h) => (BigInt(s) + BigInt(h.balance)).toString(), '0'), 18, 0)) : '—' }}</td>
                <td v-if="!testOnly" :data-l="notice ? 'Starts' : 'Releases'">
                  <template v-if="notice">{{ startText(a.schedule) }}</template>
                  <template v-else-if="a.releases">{{ a.releases.done }} of {{ a.releases.total }}<span class="faint">{{ a.releases.next ? `next ${day(a.releases.next)}` : 'complete' }}</span></template>
                  <span v-else class="faint">{{ a.schedule && a.schedule.months ? 'Not on chain yet' : '—' }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="testOnly" class="sp-note faint">Test coins have no value and no release plan. The plan for $OYS is on <a href="https://oys.bio/tokenomics" target="_blank" rel="noopener">oys.bio/tokenomics</a>.</p>
        <p v-else-if="notice" class="sp-note faint">Shares are of the total supply. The balances are read live from the genesis contracts that hold each allocation today.</p>
        <p v-else-if="d.allocations.some((a) => a.releases)" class="sp-note faint">Shares are of the total supply. Release dates and balances are read from the contracts on chain.</p>
        <p v-else class="sp-note faint">Shares are of the total supply. This network has no release schedule; balances are read live from the chain.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.sp-wrap { display: grid; gap: 20px; }
.sp-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px; }
.sp-tile { padding: 18px 20px; display: grid; gap: 6px; align-content: start; min-width: 0; }
.sp-k { display: flex; align-items: center; gap: 8px; color: var(--text-2); font-weight: 600; font-size: var(--fs-small); }
.sp-v { font-size: var(--fs-h3); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sp-v small { font-size: var(--fs-small); color: var(--text-3); font-weight: 500; }
.sp-tile .faint { font-size: var(--fs-small); line-height: var(--lh-small); }
.sw { display: inline-block; width: 10px; height: 10px; border-radius: 3px; flex: none; }
.sw-circulating { background: var(--teal, #2bb39a); }
.sw-locked { background: var(--text-2); }
.sw-company { background: var(--leaf, #65ae0e); }
.sw-burned { background: var(--warn); }
.sp-bar { display: flex; gap: 2px; height: 22px; border-radius: 999px; overflow: hidden; background: var(--surface-2); }
.sp-bar span { display: block; height: 100%; }
.sp-legend { display: flex; flex-wrap: wrap; gap: 8px 20px; list-style: none; margin: 14px 0 0; padding: 0; font-size: var(--fs-small); color: var(--text-2); }
.sp-legend li { display: inline-flex; align-items: center; gap: 7px; }
.sp-legend b { color: var(--text); font-weight: 600; }
.sp-table td { vertical-align: top; }
.sp-table td .faint { display: block; margin-top: 2px; font-size: var(--fs-small); white-space: nowrap; }
.sp-sched { white-space: normal; min-width: 150px; color: var(--text-2); }
.sp-holders { display: grid; gap: 5px; min-width: 262px; }
.sp-holders > div { display: grid; grid-template-columns: 126px auto; align-items: center; gap: 12px; }
.sp-holders > div > span:first-child { color: var(--text-3); font-size: var(--fs-small); }
.sp-holders :deep(.av) { display: none; }
@media (max-width: 1100px) {
  /* each allocation as a block: its name, then one row per fact */
  .sp-table :is(tbody, tr, td) { display: block; }
  .sp-table thead { display: none; }
  .sp-table tr { padding: 18px 24px 14px; border-top: 1px solid var(--border); }
  .sp-table tr:first-child { border-top: 0; }
  .sp-table td { padding: 0 !important; border: 0; text-align: left; white-space: normal; }
  .sp-table td b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
  .sp-table td[data-l] { display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 2px 14px; margin-top: 10px; font-size: var(--fs-small); }
  .sp-table td[data-l]::before { content: attr(data-l); grid-row: 1 / span 2; color: var(--text-3); font-size: var(--fs-small); }
  .sp-table td .faint { grid-column: 2; margin: 0; white-space: normal; }
}
@media (min-width: 721px) and (max-width: 1100px) {
  /* the facts on the left, who holds the coins beside them */
  .sp-table tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 40px; align-content: start; }
  .sp-table td:first-child { grid-column: 1 / -1; }
  .sp-table td[data-l] { grid-column: 1; align-content: start; text-wrap: balance; }
  .sp-table td[data-l="Held by"] { grid-column: 2; grid-row: 2 / span 4; grid-template-columns: minmax(0, 1fr); }
  .sp-table td[data-l="Held by"]::before { grid-row: 1; }
  .sp-holders { min-width: 0; }
}
@media (max-width: 720px) {
  /* on a phone: the label left, the value right, one line each */
  .sp-table td { text-wrap: balance; }
  .sp-table tr { padding: 17px 18px 15px; }
  .sp-table td[data-l] { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 0 12px; margin-top: 7px; font-size: var(--fs-small); text-align: right; }
  .sp-table td[data-l]::before { margin-right: auto; }
  .sp-table td .faint { display: inline; }
  .sp-sched { min-width: 0; flex-wrap: nowrap !important; }
  .sp-table td[data-l="Held by"] { display: block; }
  .sp-table td[data-l="Held by"]::before { display: none; }
  .sp-holders { min-width: 0; gap: 7px; }
  .sp-holders > div { display: flex; justify-content: space-between; }
}
.sp-note { margin: 0; padding: 12px 20px 16px; font-size: var(--fs-small); }
</style>
