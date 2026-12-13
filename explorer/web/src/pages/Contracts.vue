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
        <div v-if="d.contracts.length" class="table-wrap">
          <table>
            <thead><tr><th>Contract</th><th>Name</th><th>Compiler</th><th>Match</th><th>License</th><th>Verified by</th><th>Verified</th></tr></thead>
            <tbody>
              <tr v-for="c in d.contracts" :key="c.address">
                <td><Addr :address="c.address" no-label /></td>
                <td><RouterLink :to="{ path: `/address/${c.address}`, query: { tab: 'contract' } }"><b>{{ c.name }}</b></RouterLink></td>
                <td class="mono">{{ c.compiler.split('+')[0] }}</td>
                <td><MatchBadge :match="c.match" /></td>
                <td>{{ c.license || '—' }}</td>
                <td><Addr :address="c.verifiedBy" /></td>
                <td class="muted"><Ago :ts="c.verifiedAt" /></td>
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
