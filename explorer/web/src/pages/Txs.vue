<script setup>
import TxTable from '../components/TxTable.vue';
import { PageHead, Pager, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { chainName } from '../lib/store.js';
import { useLoad } from '../lib/useLoad.js';
import { group } from '../lib/format.js';

const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: d, error } = useLoad((route) => api('/txs?limit=25&page=' + page(route)));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Transactions']" title="Transactions">
      <template #after>
        <p>{{ group(d.total) }} transactions found on {{ chainName() }}. <RouterLink to="/pending">See pending transactions</RouterLink>.</p>
      </template>
    </PageHead>
    <div class="wrap desk">
      <section class="card">
        <TxTable :txs="d.txs" />
        <Pager :page="page($route)" :total="d.total" :size="d.pageSize" />
      </section>
    </div>
  </div>
</template>
