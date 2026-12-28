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
  <div v-if="txs.length" class="table-wrap rows txt" :class="{ mine: me }">
    <table>
      <thead>
        <tr>
          <th>Txn hash</th><th>Method</th><th>Block</th><th>Age</th><th>From</th><th></th><th>To</th>
          <th class="r">Amount</th><th class="r">Txn fee</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in txs" :key="t.hash">
          <td class="c-l t-h">
            <span class="addr">
              <span v-if="t.status === 0" title="Failed" class="fail-mark"><Icon name="x" /></span>
              <TxLink :hash="t.hash" />
            </span>
          </td>
          <td class="c-r t-m"><MethodBadge :tx="t" /></td>
          <td class="c-l t-b" data-l="Block"><BlockLink :n="t.block" /></td>
          <td class="c-r t-a muted"><Ago :ts="t.timestamp" /></td>
          <td class="c-l t-f" data-l="From"><Addr :address="t.from" /></td>
          <td class="c-l t-d">
            <span v-if="me" class="dir" :class="dir(t, me)">{{ dir(t, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td class="c-l t-t" data-l="To">
            <Addr v-if="t.to" :address="t.to" />
            <span v-else-if="t.contract" class="addr" title="Contract creation"><Icon name="file" /><Addr :address="t.contract" /></span>
            <span v-else class="faint">—</span>
          </td>
          <td class="r c-r t-v" :title="units(t.value, 18, 18)">{{ units(t.value, 18, 4) }} <span class="faint">{{ sym() }}</span></td>
          <td class="r faint c-r t-p" data-l="Fee" :title="units(t.fee, 18, 18)">{{ units(t.fee, 18, 6) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No transactions yet" sub="Transactions appear here as soon as they are sealed in a block." />
</template>

<style scoped>
/* Nine columns in the width of the page: less air between them, and a long name of a contract is cut (it is whole in the title). */
@media (min-width: 721px) {
  .txt :is(th, td) { padding-inline: 9px !important; }
  .txt :is(th, td):first-child { padding-left: 24px !important; }
  .txt :is(th, td):last-child { padding-right: 24px !important; }
}
.txt :deep(.as-label) { display: inline-block; max-width: 21ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
@media (max-width: 720px) {
  /* four lines: the hash and what moved, who sent it and what it did, where it went, then the age, the block and the fee */
  .txt tbody tr { column-gap: 8px !important; }
  .t-d { order: 1; flex: none !important; }
  .t-h { order: 2; }
  .t-v { order: 3; }
  .t-f { order: 4; }
  .t-m { order: 5; }
  .t-t { order: 6; flex: 1 1 100% !important; }
  .t-a { order: 7; margin-left: 0 !important; }
  .t-b { order: 8; flex: 0 0 auto !important; }
  .t-p { order: 9; }
  .txt.mine .t-h { flex-basis: 40% !important; }
  .txt:not(.mine) .t-d { display: none !important; }
  .txt td:is(.t-f, .t-t)::before { width: 34px; }
  .txt :deep(.addr) { gap: 6px; }
  .txt .t-m :deep(.badge) { display: block; max-width: 126px; padding: 0 8px; font-size: var(--fs-label); line-height: 23px; }
  .txt :deep(.as-label), .txt :deep(.as-ens) { max-width: none; }
}
@media (max-width: 370px) { .txt .t-m :deep(.badge) { max-width: 96px; } }
</style>
