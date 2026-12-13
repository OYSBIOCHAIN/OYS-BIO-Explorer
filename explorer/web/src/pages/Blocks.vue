<script setup>
import { computed } from 'vue';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import { BlockLink } from '../components/Links.js';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, gwei, pct, units } from '../lib/format.js';
import { store, sym, feeVaultAt } from '../lib/store.js';

const { data: d, error } = useLoad((route) =>
  api('/blocks?limit=25' + (route.query.before ? '&before=' + Number(route.query.before) : ''))
);
const first = computed(() => d.value && d.value.blocks[0]);
const last = computed(() => d.value && d.value.blocks[d.value.blocks.length - 1]);
const burnt = (b) => (feeVaultAt(b.number) ? '0' : (BigInt(b.baseFee || 0) * BigInt(b.gasUsed)).toString());
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Blocks']" title="Blocks" :sub="`Block ${group(d.head)} is the latest. Each block is sealed by a validator about every ${store.stats ? store.stats.network.blockPeriod : 3} seconds.`" />
    <div class="wrap desk">
      <section class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Block</th><th>Age</th><th class="r">Txn</th><th>Sealed by</th><th class="r">Gas used</th><th class="r">Gas limit</th><th class="r">Base fee</th><th class="r">Burnt fees</th></tr>
            </thead>
            <tbody>
              <tr v-for="b in d.blocks" :key="b.hash">
                <td><BlockLink :n="b.number" /></td>
                <td class="muted"><Ago :ts="b.timestamp" /></td>
                <td class="r">{{ b.txCount }}</td>
                <td><Addr :address="b.signer" /> <span v-if="!b.inturn" class="badge b-neutral" title="Sealed by a validator out of its turn">out of turn</span></td>
                <td class="r">{{ group(b.gasUsed) }} <span class="faint">({{ pct(b.gasUsed, b.gasLimit, 2) }})</span></td>
                <td class="r">{{ group(b.gasLimit) }}</td>
                <td class="r">{{ gwei(b.baseFee) }}</td>
                <td class="r faint">{{ units(burnt(b), 18, 10) }} {{ sym() }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="pager">
          <span class="pages">Showing blocks {{ last ? group(last.number) : 0 }} to {{ first ? group(first.number) : 0 }}</span>
          <div class="nav-btns">
            <RouterLink v-if="$route.query.before" class="btn sm" to="/blocks">Latest</RouterLink>
            <RouterLink v-if="first && first.number < d.head" class="btn sm" :to="{ path: '/blocks', query: { before: Math.min(d.head + 1, first.number + 26) } }"><Icon name="chevL" />Newer</RouterLink>
            <RouterLink v-if="last && last.number > 0" class="btn sm" :to="{ path: '/blocks', query: { before: last.number } }">Older<Icon name="chevR" /></RouterLink>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
