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
        <div v-if="d.contracts.length" class="table-wrap rows two-l ctr">
          <table>
            <thead><tr><th>Contract</th><th>Name</th><th>Compiler</th><th>Match</th><th>License</th><th>Verified by</th><th>Verified</th></tr></thead>
            <tbody>
              <tr v-for="c in d.contracts" :key="c.address">
                <td class="c-l c-2 k-a"><Addr :address="c.address" no-label /></td>
                <td class="c-l c-1 k-n"><RouterLink :to="{ path: `/address/${c.address}`, query: { tab: 'contract' } }"><b>{{ c.name }}</b></RouterLink></td>
                <td class="mono c-r c-2 k-c">{{ c.compiler.split('+')[0] }}</td>
                <td class="c-l c-3 k-m"><MatchBadge :match="c.match" /></td>
                <td class="c-r c-3 k-l">{{ c.license || '—' }}</td>
                <td class="c-w c-4 k-b" data-l="Verified by"><Addr v-if="/^0x[0-9a-f]{40}$/i.test(c.verifiedBy || '')" :address="c.verifiedBy" /><span v-else class="faint">{{ c.verifiedBy === 'sourcify-api' ? 'Sourcify API' : c.verifiedBy || '—' }}</span></td>
                <td class="muted c-r c-1 k-t"><Ago :ts="c.verifiedAt" /></td>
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
@media (min-width: 721px) and (max-width: 1100px) {
  /* two lines: name, match, compiler, age; address, verifier, license */
  .ctr tbody tr { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.35fr) 74px 92px; grid-template-areas: "n m c t" "a b l ."; }
  .k-n { grid-area: n; } .k-m { grid-area: m; } .k-c { grid-area: c; } .k-t { grid-area: t; justify-content: flex-end; } .k-a { grid-area: a; } .k-b { grid-area: b; } .k-l { grid-area: l; }
  .k-n a { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
}
@media (max-width: 720px) {
  /* the name and when, the address and the compiler, the match and the licence, then who verified it */
  html.night .ctr tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "n t" "a c" "m l" "b b"; column-gap: 6px; }
  .k-n { grid-area: n; } .k-t { grid-area: t; } .k-a { grid-area: a; } .k-c { grid-area: c; } .k-m { grid-area: m; } .k-l { grid-area: l; } .k-b { grid-area: b; }
  .k-n a { min-width: 0; overflow-wrap: anywhere; }
}
</style>
