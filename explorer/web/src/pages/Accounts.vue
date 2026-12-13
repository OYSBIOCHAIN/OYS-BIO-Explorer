<script setup>
import Addr from '../components/Addr.vue';
import { PageHead, Pager, Meter, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, units } from '../lib/format.js';
import { store, sym } from '../lib/store.js';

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
        <div class="table-wrap">
          <table>
            <thead><tr><th>Rank</th><th>Address</th><th>Name tag</th><th class="r">Balance</th><th class="r">Percentage</th><th class="r">Txn count</th></tr></thead>
            <tbody>
              <tr v-for="a in d.accounts" :key="a.address">
                <td class="faint">{{ a.rank }}</td>
                <td><Addr :address="a.address" show-hex /></td>
                <td><span v-if="a.label" class="lbl">{{ a.label }}</span></td>
                <td class="r"><b>{{ units(a.balance, 18, 4) }}</b> <span class="faint">{{ sym() }}</span></td>
                <td class="r"><Meter :value="a.share" width="80px" style="margin-right:8px" />{{ a.share.toFixed(4) }}%</td>
                <td class="r">{{ group(a.txCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="page($route)" :total="d.total" :size="d.pageSize" />
      </section>
    </div>
  </div>
</template>
