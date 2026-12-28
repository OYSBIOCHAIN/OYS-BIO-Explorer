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
  <div v-if="txs.length" class="table-wrap rows two-l txt" :class="{ mine: me }">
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
  .txt :is(th, td) { padding-inline: 6px !important; }
  .txt :is(th, td):first-child { padding-left: 24px !important; }
  .txt :is(th, td):last-child { padding-right: 24px !important; }
  .txt .t-m :deep(.badge) { display: inline-block; max-width: 132px; line-height: 23px; padding-block: 0; vertical-align: middle; }
}
.txt :deep(.as-label) { display: inline-block; max-width: 19ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
@media (min-width: 721px) and (max-width: 1100px) {
  /* two lines: hash, method, sender, amount; block, age, receiver, fee */
  .txt tbody tr { grid-template-columns: minmax(0, 1.3fr) minmax(0, .95fr) minmax(0, 1.55fr) minmax(0, 1fr); grid-template-areas: "h m f v" "b a t p"; }
  .txt.mine tbody tr { grid-template-columns: 44px minmax(0, 1.2fr) minmax(0, .9fr) minmax(0, 1.95fr) minmax(0, .95fr); grid-template-areas: "d h m f v" "d b a t p"; }
  .txt.mine :deep(.mono:not(.badge)) { font-size: 12px; letter-spacing: -.02em; }
  .t-h { grid-area: h; } .t-m { grid-area: m; } .t-f { grid-area: f; } .t-v { grid-area: v; }
  .t-b { grid-area: b; } .t-a { grid-area: a; } .t-t { grid-area: t; } .t-p { grid-area: p; }
  .t-d { grid-area: d; }
  .txt:not(.mine) .t-d { display: none !important; }
  .txt td:is(.t-f, .t-t)::before { width: 34px; }
  .txt .t-m :deep(.badge) { display: block; max-width: 100%; }
}
@media (max-width: 720px) {
  /* four lines: the hash and what moved, who sent it and what it did, where it went and when, then the block and the fee */
  html.night .txt tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "h v" "f m" "t a" "b p"; column-gap: 8px; }
  html.night .txt.mine tbody tr { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "d h v" "f f m" "t t a" "b b p"; }
  .t-h { grid-area: h; } .t-v { grid-area: v; } .t-f { grid-area: f; } .t-m { grid-area: m; } .t-t { grid-area: t; }
  .t-a { grid-area: a; } .t-b { grid-area: b; } .t-p { grid-area: p; } .t-d { grid-area: d; }
  .txt:not(.mine) .t-d { display: none !important; }
  .txt td:is(.t-f, .t-t)::before { width: 34px; }
  .txt :deep(.addr) { gap: 6px; }
  .txt .t-m :deep(.badge) { display: block; max-width: 126px; padding: 0 8px; font-size: var(--fs-label); line-height: 23px; }
  .txt :deep(.as-label), .txt :deep(.as-ens) { max-width: none; }
}
@media (max-width: 370px) {
  /* a small phone: the method and the time have a line of their own, so the hash and both addresses are whole */
  html.night .txt tbody tr { grid-template-areas: "m a" "h v" "f f" "t t" "b p"; }
  html.night .txt.mine tbody tr { grid-template-areas: "d m a" "h h v" "f f f" "t t t" "b b p"; }
  html.night .txt tbody td.t-m { justify-content: flex-start; margin-left: 0; }
  .txt .t-h :deep(.mono) { font-size: 12px; letter-spacing: -.02em; }
}
</style>
