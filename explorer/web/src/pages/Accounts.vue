<script setup>
import { computed, ref } from 'vue';
import Addr from '../components/Addr.vue';
import { PageHead, Pager, Share, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, units } from '../lib/format.js';
import { store, sym } from '../lib/store.js';

// whole coins and the part after the point stand apart, so that the whole coins line up in every row
const parts = (wei) => { const [int, frac] = units(wei, 18, 2).split('.'); return { int, frac: frac ? `.${frac.padEnd(2, '0')}` : '' }; };
const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: d, error } = useLoad((route) => api('/accounts?page=' + page(route)));
// an allocation can stand at more than one address: each of them says what it is a part of, and in which rows the rest is
const whole = ref({});
const rankOf = computed(() => Object.fromEntries(((d.value && d.value.accounts) || []).map((a) => [a.address, a.rank])));
const partText = (w) => {
  const rows = w.others.map((x) => rankOf.value[x]).filter(Boolean);
  return `part of ${w.amount}${rows.length ? `, with row ${rows.join(' and ')}` : ''}`;
};
api('/supply').then((s) => {
  const out = {};
  for (const a of s.allocations || []) for (const x of a.holders) if (x.balance !== '0' && x.balance !== a.amount) {
    out[x.address.toLowerCase()] = { amount: units(a.amount, 18, 0), others: a.holders.filter((y) => y !== x && y.balance !== '0').map((y) => y.address.toLowerCase()) };
  }
  whole.value = out;
}).catch(() => {});
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Top accounts']" title="Top accounts" :quiet="`by ${sym()} balance.`"
      :sub="`${group(d.total)} accounts hold ${sym()}. Shares are of the fixed ${group(store.stats ? store.stats.network.totalSupply : 1e9)} ${sym()} supply.`" />
    <div class="wrap desk">
      <section class="card">
        <div class="table-wrap rows snug acc">
          <table>
            <thead><tr><th>Rank</th><th>Address</th><th>Name tag</th><th class="r">Balance ({{ sym() }})</th><th class="r">Percentage</th><th class="r">Txn count</th></tr></thead>
            <tbody>
              <tr v-for="a in d.accounts" :key="a.address">
                <td class="faint c-l a-n">{{ a.rank }}</td>
                <td class="c-l a-a"><Addr :address="a.address" show-hex /></td>
                <td class="c-w a-l"><span v-if="a.label" class="lbl">{{ a.label }}</span><small v-if="whole[a.address]" class="a-of">{{ partText(whole[a.address]) }}</small></td>
                <td class="r c-l a-b"><span class="a-v"><b :title="`${units(a.balance, 18, 18)} ${sym()}`">{{ parts(a.balance).int }}</b><span class="a-f faint">{{ parts(a.balance).frac }}</span><span class="a-u faint">&nbsp;{{ sym() }}</span></span></td>
                <td class="r c-r a-s"><Share :value="a.share" :none="a.balance === '0'" /></td>
                <td class="r c-r a-t" data-l="Txns">{{ group(a.txCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="page($route)" :total="d.total" :size="d.pageSize" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.a-f { display: inline-block; width: 3ch; text-align: left; }
.a-v { white-space: nowrap; }
.a-of { margin-left: 10px; color: var(--text-3); font-size: var(--fs-small); white-space: nowrap; }
@media (min-width: 721px) { .a-u { display: none; } }
@media (max-width: 900px) { .a-s :deep(.meter) { display: none; } }
@media (min-width: 721px) and (max-width: 900px) {
  /* the name tag stands under its address, so that the last columns stay in view */
  .acc :is(table, thead, tbody) { display: block; }
  .acc tr { display: grid; grid-template-columns: 60px minmax(0, 1fr) 190px 96px 92px; align-items: center; border-bottom: 1px solid var(--hair); }
  .acc tbody tr:last-child { border-bottom: 0; }
  html.night .acc :is(th, td) { border: 0; }
  html.night .acc td { padding-block: 0; }
  .acc tbody tr { min-height: 50px; padding-block: 9px; }
  .a-n, .a-b, .a-s, .a-t { grid-row: 1 / span 2; }
  .a-a { grid-column: 2; grid-row: 1; }
  .a-l { grid-column: 2; grid-row: 2; padding-top: 5px !important; }
  .a-l:empty { display: none; }
  .a-of { display: block; margin: 4px 0 0 2px; }
  .acc th:nth-child(3) { display: none; }
}
@media (max-width: 720px) {
  .a-f { width: auto; }
  .a-of { margin-left: 0; }
  .a-n { order: 1; flex: 0 0 24px !important; }
  .a-a { order: 2; flex-basis: 45% !important; }
  .a-s { order: 3; }
  .a-b { order: 4; }
  .a-t { order: 5; }
  .a-l { order: 6; }
}
@media (max-width: 370px) {
  /* a small phone: the address has the first line for itself, so it is not cut a second time */
  .a-a { flex: 1 1 60% !important; }
  .a-b { order: 3; }
  .a-s { order: 4; }
  .a-t { margin-left: 0 !important; justify-content: flex-start; }
}
</style>
