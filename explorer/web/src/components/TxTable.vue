<script setup>
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import Ago from './Ago.vue';
import { BlockLink, TxLink } from './Links.js';
import { MethodBadge } from './Badges.js';
import { EmptyState } from './Ui.js';
import { units } from '../lib/format.js';
import { sym } from '../lib/store.js';

defineProps({ txs: { type: Array, required: true }, me: { type: String, default: null } });
const dir = (t, me) => (t.from === me && t.to === me ? 'self' : t.from === me ? 'out' : 'in');
</script>

<template>
  <div v-if="txs.length" class="table-wrap txt">
    <table>
      <thead>
        <tr>
          <th>Txn hash</th><th>Method</th><th>Block</th><th>Age</th><th>From</th><th></th><th>To</th>
          <th class="r">Amount</th><th class="r">Txn fee</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in txs" :key="t.hash">
          <td>
            <span class="addr">
              <span v-if="t.status === 0" title="Failed" class="fail-mark"><Icon name="x" /></span>
              <TxLink :hash="t.hash" />
            </span>
          </td>
          <td><MethodBadge :tx="t" /></td>
          <td><BlockLink :n="t.block" /></td>
          <td class="muted"><Ago :ts="t.timestamp" /></td>
          <td><Addr :address="t.from" /></td>
          <td>
            <span v-if="me" class="dir" :class="dir(t, me)">{{ dir(t, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td>
            <Addr v-if="t.to" :address="t.to" />
            <span v-else-if="t.contract" class="addr" title="Contract creation"><Icon name="file" /><Addr :address="t.contract" /></span>
            <span v-else class="faint">—</span>
          </td>
          <td class="r" :title="units(t.value, 18, 18)">{{ units(t.value, 18, 4) }} <span class="faint">{{ sym() }}</span></td>
          <td class="r faint" :title="units(t.fee, 18, 18)">{{ units(t.fee, 18, 6) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No transactions yet" sub="Transactions appear here as soon as they are sealed in a block." />
</template>

<style scoped>
/* Nine columns in the width of the page: less air between them, and a long name of a contract is cut (it is whole in the title). */
.txt :is(th, td) { padding-inline: 9px !important; }
.txt :is(th, td):first-child { padding-left: 24px !important; }
.txt :is(th, td):last-child { padding-right: 24px !important; }
.txt :deep(.as-label) { display: inline-block; max-width: 21ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
@media (max-width: 720px) { .txt :is(th, td):first-child { padding-left: 18px !important; } .txt :is(th, td):last-child { padding-right: 18px !important; } }
</style>
