<script setup>
import { onBeforeUnmount } from 'vue';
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
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="[{ to: '/txs', label: 'Transactions' }, 'Pending']" title="Pending transactions" sub="Transactions waiting in the transaction pool of the public RPC node. Most leave this list within one block." />
    <div class="wrap desk">
      <section class="card">
        <div v-if="d.txs.length" class="table-wrap">
          <table>
            <thead><tr><th>Txn hash</th><th>State</th><th>Method</th><th class="r">Nonce</th><th>From</th><th></th><th>To</th><th class="r">Amount</th><th class="r">Gas limit</th><th class="r">Max fee</th></tr></thead>
            <tbody>
              <tr v-for="t in d.txs" :key="t.hash">
                <td><TxLink :hash="t.hash" /></td>
                <td><span v-if="t.state === 'pending'" class="badge b-warn">Pending</span><span v-else class="badge b-neutral">Queued</span></td>
                <td><MethodBadge :tx="t" /></td>
                <td class="r">{{ t.nonce }}</td>
                <td><Addr :address="t.from" /></td>
                <td><Icon name="arrowRight" class="arrow" /></td>
                <td><Addr :address="t.to" /></td>
                <td class="r">{{ units(t.value) }} <span class="faint">{{ sym() }}</span></td>
                <td class="r">{{ group(t.gasLimit) }}</td>
                <td class="r">{{ gwei(t.maxFeePerGas) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else title="The pool is empty" sub="Every submitted transaction has already been sealed." />
      </section>
    </div>
  </div>
</template>
