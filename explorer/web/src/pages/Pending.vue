<script setup>
import { onBeforeUnmount, computed } from 'vue';
import { useRoute } from 'vue-router';
import { isVaultTx } from '../lib/sigs.js';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import { TxLink } from '../components/Links.js';
import { MethodBadge } from '../components/Badges.js';
import { PageHead, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { onBlock, sym } from '../lib/store.js';
import { group, gwei, units } from '../lib/format.js';

const { data: d, error, reload } = useLoad(() => api('/pending'));
onBeforeUnmount(onBlock(() => reload()));
// operations of the service contract (the private vault) are left out, as on /txs; "List every transaction" shows them
const route = useRoute();
const all = computed(() => route.query.show === 'all');
const left = computed(() => (d.value?.txs || []).filter((t) => isVaultTx(t)).length);
const rows = computed(() => (d.value ? (all.value ? d.value.txs : d.value.txs.filter((t) => !isVaultTx(t))) : []));
const to = (show) => ({ path: route.path, query: show ? { show } : {} });
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="[{ to: '/txs', label: 'Transactions' }, 'Pending']" title="Pending transactions" sub="Transactions waiting in the transaction pool of the public RPC node. Most leave this list within one block." />
    <div class="wrap desk">
      <section class="card">
        <div v-if="rows.length" class="table-wrap rows two-l pnd">
          <table>
            <thead><tr><th>Txn hash</th><th>State</th><th>Method</th><th class="r">Nonce</th><th>From</th><th></th><th>To</th><th class="r">Amount</th><th class="r">Gas limit</th><th class="r">Max fee</th></tr></thead>
            <tbody>
              <tr v-for="t in rows" :key="t.hash">
                <td class="c-l"><TxLink :hash="t.hash" /></td>
                <td class="c-r"><span v-if="t.state === 'pending'" class="badge b-warn">Pending</span><span v-else class="badge b-neutral">Queued</span></td>
                <td class="c-l"><MethodBadge :tx="t" /></td>
                <td class="r c-r" data-l="Nonce">{{ t.nonce }}</td>
                <td class="c-w" data-l="From"><Addr :address="t.from" /></td>
                <td class="c-x"><Icon name="arrowRight" class="arrow" /></td>
                <td class="c-w" data-l="To"><Addr :address="t.to" /></td>
                <td class="r c-w" data-l="Amount">{{ units(t.value) }} <span class="faint">{{ sym() }}</span></td>
                <td class="r c-l" data-l="Gas limit">{{ group(t.gasLimit) }}</td>
                <td class="r c-r" data-l="Max fee">{{ gwei(t.maxFeePerGas) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else title="The pool is empty" sub="Every submitted transaction has already been sealed." />
        <p v-if="left || all" class="tx-note" data-test="pending-vault">{{ all ? 'Every transaction is listed.' : (left === 1 ? '1 operation' : left + ' operations') + ' of service contracts left out of this list.' }} <RouterLink :to="to(all ? '' : 'all')" replace>{{ all ? 'Leave out the operations of service contracts' : 'List every transaction' }}</RouterLink></p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tx-note { margin: 0; padding: 14px 24px 18px; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.tx-note a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
@media (min-width: 721px) and (max-width: 1100px) {
  .pnd tbody tr { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.4fr) minmax(0, 1fr); grid-auto-flow: row; }
  .pnd td:nth-child(1) { grid-area: 1 / 1; } .pnd td:nth-child(5) { grid-area: 1 / 2; } .pnd td:nth-child(8) { grid-area: 1 / 3; }
  .pnd td:nth-child(3) { grid-area: 2 / 1; } .pnd td:nth-child(7) { grid-area: 2 / 2; } .pnd td:nth-child(10) { grid-area: 2 / 3; }
  .pnd td:nth-child(2) { grid-area: 3 / 1; } .pnd td:nth-child(4) { grid-area: 3 / 2; justify-content: flex-start; } .pnd td:nth-child(9) { grid-area: 3 / 3; }
  .pnd td:nth-child(6) { display: none; }
  .pnd td:is(:nth-child(5), :nth-child(7))::before { width: 34px; }
}
@media (max-width: 720px) { .tx-note { padding-inline: 18px; } }
</style>
