<script setup>
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import Ago from './Ago.vue';
import { BlockLink, TxLink } from './Links.js';
import { EmptyState } from './Ui.js';
import { units } from '../lib/format.js';
import { sym } from '../lib/store.js';

defineProps({
  rows: { type: Array, required: true },
  me: { type: String, default: null },
  showParent: { type: Boolean, default: true },
});
const dir = (x, me) => (x.from === me && x.to === me ? 'self' : x.from === me ? 'out' : 'in');
</script>

<template>
  <div v-if="rows.length" class="table-wrap">
    <table>
      <thead>
        <tr>
          <template v-if="showParent"><th>Parent txn</th><th>Block</th><th>Age</th></template>
          <th v-else>Depth</th>
          <th>Type</th><th>From</th><th></th><th>To</th><th class="r">Value</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in rows" :key="c.tx + ':' + c.index">
          <template v-if="showParent">
            <td><TxLink :hash="c.tx" /></td>
            <td><BlockLink :n="c.block" /></td>
            <td class="muted"><Ago :ts="c.timestamp" /></td>
          </template>
          <td v-else class="tree">{{ '  '.repeat(Math.max(0, c.depth - 1)) }}└ {{ c.depth }}</td>
          <td>
            <span class="badge b-neutral">{{ c.type.toLowerCase() }}</span>
            <span v-if="c.error" class="badge b-bad" style="margin-left:4px">reverted</span>
          </td>
          <td><Addr :address="c.from" /></td>
          <td>
            <span v-if="me" class="dir" :class="dir(c, me)">{{ dir(c, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td><Addr :address="c.to" /></td>
          <td class="r">{{ units(c.value) }} <span class="faint">{{ sym() }}</span></td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No internal transactions" sub="Value moved by contracts during a transaction is listed here." />
</template>
