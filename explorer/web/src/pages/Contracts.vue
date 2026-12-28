<script setup>
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import { MatchBadge } from '../components/Badges.js';
import { PageHead, Pager, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group } from '../lib/format.js';

const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: d, error } = useLoad((route) => api('/contracts?page=' + page(route)));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Verified contracts']" title="Verified contracts">
      <template #after>
        <p>{{ group(d.total) }} contract{{ d.total === 1 ? '' : 's' }} with published source code. Anyone can read their code and call them from this explorer.</p>
        <div class="head-actions"><RouterLink class="btn primary" to="/verify"><Icon name="badgeCheck" />Verify and publish source code</RouterLink></div>
      </template>
    </PageHead>
    <div class="wrap desk">
      <section class="card">
        <div v-if="d.contracts.length" class="table-wrap rows">
          <table>
            <thead><tr><th>Contract</th><th>Name</th><th>Compiler</th><th>Match</th><th>License</th><th>Verified by</th><th>Verified</th></tr></thead>
            <tbody>
              <tr v-for="c in d.contracts" :key="c.address">
                <td class="c-l c-2"><Addr :address="c.address" no-label /></td>
                <td class="c-l c-1"><RouterLink :to="{ path: `/address/${c.address}`, query: { tab: 'contract' } }"><b>{{ c.name }}</b></RouterLink></td>
                <td class="mono c-r c-2">{{ c.compiler.split('+')[0] }}</td>
                <td class="c-l c-3"><MatchBadge :match="c.match" /></td>
                <td class="c-r c-3">{{ c.license || '—' }}</td>
                <td class="c-w c-4" data-l="Verified by"><Addr v-if="/^0x[0-9a-f]{40}$/i.test(c.verifiedBy || '')" :address="c.verifiedBy" /><span v-else class="faint">{{ c.verifiedBy === 'sourcify-api' ? 'Sourcify API' : c.verifiedBy || '—' }}</span></td>
                <td class="muted c-r c-1"><Ago :ts="c.verifiedAt" /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else title="No verified contracts yet" sub="Publish the source code of a contract you deployed and it appears here." />
        <Pager :page="page($route)" :total="d.total" :size="d.pageSize" />
      </section>
    </div>
  </div>
</template>

<style scoped>
@media (max-width: 720px) {
  .c-1 { order: 1; }
  .c-2 { order: 2; }
  .c-3 { order: 3; }
  .c-4 { order: 4; }
}
</style>
