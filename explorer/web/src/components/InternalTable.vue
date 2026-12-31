<script setup>
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import Ago from './Ago.vue';
import { BlockLink, TxLink } from './Links.js';
import { EmptyState } from './Ui.js';
import { units } from '../lib/format.js';
import { sym } from '../lib/store.js';
import { movesCoins } from '../lib/internal-calls.js';

defineProps({
  rows: { type: Array, required: true },
  me: { type: String, default: null },
  showParent: { type: Boolean, default: true },
});
const dir = (x, me) => (x.from === me && x.to === me ? 'self' : x.from === me ? 'out' : 'in');
</script>

<template>
  <div v-if="rows.length" class="table-wrap rows two int" :class="{ mine: me, tx: !showParent }">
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
            <td class="c-l t-h"><TxLink :hash="c.tx" /></td>
            <td class="c-l t-b" data-l="Block"><BlockLink :n="c.block" /></td>
            <td class="c-r t-a muted"><Ago :ts="c.timestamp" /></td>
          </template>
          <td v-else class="tree c-l t-h">{{ '  '.repeat(Math.max(0, c.depth - 1)) }}└ {{ c.depth }}</td>
          <td class="c-r t-m">
            <span class="badge b-neutral">{{ c.type.toLowerCase() }}</span>
            <span v-if="c.error" class="badge b-bad" style="margin-left:4px">reverted</span>
          </td>
          <td class="c-l t-f" data-l="From"><Addr :address="c.from" /></td>
          <td class="c-l t-d">
            <span v-if="me" class="dir" :class="dir(c, me)">{{ dir(c, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td class="c-l t-t" data-l="To"><Addr :address="c.to" /></td>
          <td class="r c-r t-v" data-l="Value"><template v-if="movesCoins(c)">{{ units(c.value) }} <span class="faint">{{ sym() }}</span></template><span v-else class="faint" title="This call only runs the code of the other contract. No coins go there.">none moved</span></td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No internal transactions" sub="Value moved by contracts during a transaction is listed here." />
</template>

<style scoped>
@media (min-width: 721px) and (max-width: 900px) {
  /* two lines: transaction, type, sender, value; block, age, receiver */
  .int tbody tr { grid-template-columns: minmax(0, 1.3fr) minmax(0, .9fr) minmax(0, 1.5fr) minmax(0, 1fr); grid-template-areas: "h m f v" "b a t ."; }
  .int.mine tbody tr { grid-template-columns: 44px minmax(0, 1.3fr) minmax(0, .75fr) minmax(0, 1.65fr) minmax(0, 1.05fr); grid-template-areas: "d h m f v" "d b a t ."; }
  .int.mine :deep(.mono) { font-size: 12px; letter-spacing: -.02em; }
  .int.tx tbody tr { grid-template-columns: 72px minmax(0, 1fr) minmax(0, 1.5fr) minmax(0, 1fr); grid-template-areas: "h m f v" ". . t ."; }
  .t-h { grid-area: h; } .t-m { grid-area: m; } .t-f { grid-area: f; } .t-v { grid-area: v; } .t-b { grid-area: b; } .t-a { grid-area: a; } .t-t { grid-area: t; } .t-d { grid-area: d; }
  .int:not(.mine) .t-d { display: none !important; }
  .int td:is(.t-f, .t-t)::before { width: 34px; }
  .t-v::before { display: none !important; }
}
@media (max-width: 720px) {
  .t-d { order: 1; flex: none !important; }
  .t-h { order: 2; flex-basis: 40% !important; }
  .t-a { order: 3; }
  .t-f { order: 4; }
  .t-m { order: 5; }
  .t-t { order: 6; flex: 1 1 100% !important; }
  .t-b { order: 7; }
  .t-v { order: 8; }
  .int td:is(.t-f, .t-t, .t-b)::before { width: 40px; }
  .int:not(.tx) .t-v::before { display: none; }
  .int.tx .t-m { order: 3; }
  .int.tx .t-v { flex: 1 1 100% !important; justify-content: flex-start !important; }
  .int.tx .t-v::before { width: 40px; }
  .int:not(.mine) .t-d { display: none !important; }
}
</style>
