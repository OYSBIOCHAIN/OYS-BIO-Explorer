<script setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import TxTable from '../components/TxTable.vue';
import { PageHead, Pager, Loading, ErrorState, EmptyState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { chainName } from '../lib/store.js';
import { isVaultTx } from '../lib/sigs.js';
import { useLoad } from '../lib/useLoad.js';
import { group } from '../lib/format.js';

const route = useRoute();
const page = (r) => Math.max(1, Number(r.query.page) || 1);
const { data: d, error } = useLoad((r) => api('/txs?limit=25&page=' + page(r)));
// Payments and calls between accounts (decided 17 December 2026). The operations of service contracts (the private vault) are left out, and the
// line under the list says so; the full list is one click away.
const all = computed(() => route.query.show === 'all');
const rows = computed(() => (d.value ? (all.value ? d.value.txs : d.value.txs.filter((t) => !isVaultTx(t))) : []));
const to = (show) => ({ path: '/txs', query: { ...(show ? { show } : {}), ...(route.query.page ? { page: route.query.page } : {}) } });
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
        <TxTable v-if="rows.length" :txs="rows" />
        <EmptyState v-else title="Nothing to list on this page" sub="The next page goes on with earlier transactions." />
        <Pager :page="page($route)" :total="d.total" :size="d.pageSize" />
        <p class="tx-note">{{ all ? 'Every transaction is listed.' : 'Operations of service contracts are left out of this list.' }} <RouterLink :to="to(all ? '' : 'all')" replace data-test="txs-all">{{ all ? 'Leave out the operations of service contracts' : 'List every transaction' }}</RouterLink></p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tx-note { margin: 0; padding: 14px 24px 18px; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.tx-note a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
@media (max-width: 720px) { .tx-note { padding-inline: 18px; } }
</style>
