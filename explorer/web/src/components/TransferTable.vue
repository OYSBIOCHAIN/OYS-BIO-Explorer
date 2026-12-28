<script setup>
import Icon from './Icon.vue';
import Addr from './Addr.vue';
import Ago from './Ago.vue';
import TokenLink from './TokenLink.vue';
import { TxLink } from './Links.js';
import { EmptyState } from './Ui.js';
import { group, short, units } from '../lib/format.js';
import { nameOfToken } from '../lib/name-token.js';
import { isNamesContract, loadNamesContract } from '../lib/oys-names.js';

defineProps({ rows: { type: Array, required: true }, me: { type: String, default: null } });
// a transfer of an OysBio name (the official names collection of this network) shows the name: its token ID is the name
loadNamesContract().catch(() => {});
const nameOf = (x) => (x.tokenId != null && x.kind !== 'ERC-1155' && isNamesContract(x.token) ? nameOfToken(x.tokenId) : '');
const dir = (x, me) => (x.from === me && x.to === me ? 'self' : x.from === me ? 'out' : 'in');
</script>

<template>
  <div v-if="rows.length" class="table-wrap rows two trt" :class="{ mine: me }">
    <table>
      <thead>
        <tr><th>Txn hash</th><th>Age</th><th>From</th><th></th><th>To</th><th class="r">Amount</th><th>Token</th></tr>
      </thead>
      <tbody>
        <tr v-for="x in rows" :key="x.tx + ':' + x.logIndex">
          <td class="c-l t-h"><TxLink :hash="x.tx" /></td>
          <td class="c-r t-a muted"><Ago :ts="x.timestamp" /></td>
          <td class="c-l t-f" data-l="From"><Addr :address="x.from" /></td>
          <td class="c-l t-d">
            <span v-if="me" class="dir" :class="dir(x, me)">{{ dir(x, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td class="c-l t-t" data-l="To"><Addr :address="x.to" /></td>
          <td class="r c-w t-v" data-l="Amount">
            <template v-if="x.kind === 'ERC-1155'">{{ group(x.value) }} × ID <span class="mono">{{ short(x.tokenId, 12, 6) }}</span></template>
            <template v-else-if="nameOf(x)">Name <RouterLink class="mono" :to="{ path: '/names', query: { name: nameOf(x) } }" :title="`Token ID ${x.tokenId}`" data-test="transfer-name">{{ nameOf(x) }}</RouterLink></template>
            <template v-else-if="x.tokenId != null">Token ID <span class="mono">{{ short(x.tokenId, 12, 6) }}</span></template>
            <template v-else>{{ x.decimals != null ? units(x.value, x.decimals) : group(x.value) }}</template>
          </td>
          <td class="c-r t-k"><TokenLink :token="x" /></td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No token transfers" sub="ERC-20, ERC-721 and ERC-1155 transfers show up here." />
</template>

<style scoped>
@media (min-width: 721px) and (max-width: 900px) {
  /* two lines: transaction, sender, amount; age, receiver, token */
  .trt tbody tr { grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) minmax(0, 1fr); grid-template-areas: "h f v" "a t k"; }
  .trt.mine tbody tr { grid-template-columns: 44px minmax(0, 1fr) minmax(0, 1.2fr) minmax(0, 1fr); grid-template-areas: "d h f v" "d a t k"; }
  .t-h { grid-area: h; } .t-f { grid-area: f; } .t-v { grid-area: v; } .t-a { grid-area: a; } .t-t { grid-area: t; }
  .t-k { grid-area: k; justify-content: flex-end; } .t-d { grid-area: d; }
  .trt:not(.mine) .t-d { display: none !important; }
  .trt td:is(.t-f, .t-t)::before { width: 34px; }
  .t-v::before { display: none; }
}
@media (max-width: 720px) {
  /* four lines: the transaction and its age, from, to, and what moved */
  .t-d { order: 1; flex: none !important; }
  .t-h { order: 2; }
  .t-a { order: 3; }
  .t-f { order: 4; flex: 1 1 100% !important; }
  .t-t { order: 5; flex: 1 1 100% !important; }
  .t-v { order: 6; flex: 1 1 52% !important; overflow-wrap: anywhere; }
  .t-k { order: 7; }
  .trt.mine .t-h { flex-basis: 40% !important; }
  .trt td:is(.t-f, .t-t, .t-v)::before { width: 52px; }
  .trt:not(.mine) .t-d { display: none !important; }
}
</style>
