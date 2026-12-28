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
        <div class="table-wrap rows acc">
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
@media (max-width: 720px) {
  .a-n { order: 1; flex: 0 0 24px !important; }
  .a-a { order: 2; flex-basis: 45% !important; }
  .a-s { order: 3; }
  .a-b { order: 4; }
  .a-t { order: 5; }
  .a-l { order: 6; }
  .a-s :deep(.meter) { display: none; }
}
</style>
