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
  <div v-if="rows.length" class="table-wrap">
    <table>
      <thead>
        <tr><th>Txn hash</th><th>Age</th><th>From</th><th></th><th>To</th><th class="r">Amount</th><th>Token</th></tr>
      </thead>
      <tbody>
        <tr v-for="x in rows" :key="x.tx + ':' + x.logIndex">
          <td><TxLink :hash="x.tx" /></td>
          <td class="muted"><Ago :ts="x.timestamp" /></td>
          <td><Addr :address="x.from" /></td>
          <td>
            <span v-if="me" class="dir" :class="dir(x, me)">{{ dir(x, me).toUpperCase() }}</span>
            <Icon v-else name="arrowRight" class="arrow" />
          </td>
          <td><Addr :address="x.to" /></td>
          <td class="r">
            <template v-if="x.kind === 'ERC-1155'">{{ group(x.value) }} × ID <span class="mono">{{ short(x.tokenId, 12, 6) }}</span></template>
            <template v-else-if="nameOf(x)">Name <RouterLink class="mono" :to="{ path: '/names', query: { name: nameOf(x) } }" :title="`Token ID ${x.tokenId}`" data-test="transfer-name">{{ nameOf(x) }}</RouterLink></template>
            <template v-else-if="x.tokenId != null">Token ID <span class="mono">{{ short(x.tokenId, 12, 6) }}</span></template>
            <template v-else>{{ x.decimals != null ? units(x.value, x.decimals) : group(x.value) }}</template>
          </td>
          <td><TokenLink :token="x" /></td>
        </tr>
      </tbody>
    </table>
  </div>
  <EmptyState v-else title="No token transfers" sub="ERC-20, ERC-721 and ERC-1155 transfers show up here." />
</template>
