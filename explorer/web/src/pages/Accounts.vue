<script setup>
import Addr from '../components/Addr.vue';
import { PageHead, Pager, Meter, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, units } from '../lib/format.js';
import { store, sym } from '../lib/store.js';

// a holder is never shown with 0%: below the last decimal it says so
const share = (a) => (a.share < 0.0001 && a.balance !== '0' ? '< 0.0001%' : `${a.share.toFixed(4)}%`);
const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: d, error } = useLoad((route) => api('/accounts?page=' + page(route)));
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
            <thead><tr><th>Rank</th><th>Address</th><th>Name tag</th><th class="r">Balance</th><th class="r">Percentage</th><th class="r">Txn count</th></tr></thead>
            <tbody>
              <tr v-for="a in d.accounts" :key="a.address">
                <td class="faint c-l a-n">{{ a.rank }}</td>
                <td class="c-l a-a"><Addr :address="a.address" show-hex /></td>
                <td class="c-w a-l"><span v-if="a.label" class="lbl">{{ a.label }}</span></td>
                <td class="r c-l a-b"><b>{{ units(a.balance, 18, 4) }}</b> <span class="faint">{{ sym() }}</span></td>
                <td class="r c-r a-s"><Meter :value="a.share" width="80px" style="margin-right:8px" />{{ share(a) }}</td>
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
  .acc th:nth-child(3) { display: none; }
}
@media (max-width: 720px) {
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
