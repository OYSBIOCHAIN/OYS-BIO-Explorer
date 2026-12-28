<script setup>
import { computed } from 'vue';
import Addr from '../components/Addr.vue';
import CopyBtn from '../components/CopyBtn.vue';
import TokenLink from '../components/TokenLink.vue';
import TransferTable from '../components/TransferTable.vue';
import NftViewer from '../components/NftViewer.vue';
import { BlockLink, TxLink } from '../components/Links.js';
import { Tabs, Pager, Meter, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { group, units } from '../lib/format.js';

const tabOf = (route) => (route.query.tab === 'holders' ? 'holders' : 'transfers');
const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: t, error } = useLoad((route) =>
  api(`/token/${encodeURIComponent(route.params.addr)}?tab=${tabOf(route)}&page=${page(route)}`)
);
const nft = computed(() => t.value && (t.value.kind === 'ERC-721' || t.value.kind === 'ERC-1155'));
const amount = (v) => (nft.value ? group(v) : units(v, t.value.decimals ?? 0, 4));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!t" />
  <div v-else>
    <div class="wrap page-head">
      <div class="crumbs"><RouterLink to="/">Home</RouterLink><span aria-hidden="true">/</span><RouterLink to="/tokens">Tokens</RouterLink><span aria-hidden="true">/</span>{{ t.symbol || 'Token' }}</div>
      <div class="id-head">
        <TokenLink :token="t" large />
        <div>
          <h1>{{ t.name || 'Unnamed token' }} <span v-if="t.symbol" class="n">({{ t.symbol }})</span> <span class="badge b-neutral">{{ t.kind }}</span></h1>
          <div class="idline"><span class="mono">{{ t.address }}</span><CopyBtn :text="t.address" label="Copy contract address" /></div>
        </div>
      </div>
    </div>
    <div class="wrap desk">
      <div class="ov">
        <section class="card"><div class="card-b"><h3>Overview</h3>
          <div class="row"><span>{{ t.kind === 'ERC-1155' ? 'Units in circulation (all IDs)' : 'Max total supply' }}</span><div class="big">{{ amount(t.totalSupply) }} <small>{{ t.symbol || '' }}</small></div></div>
          <div class="row"><span>Holders</span><div>{{ group(t.holderCount) }}</div></div>
        </div></section>
        <section class="card"><div class="card-b"><h3>Activity</h3>
          <div class="row"><span>Total transfers</span><div class="big">{{ group(t.transferCount) }}</div></div>
          <div class="row"><span>First transfer</span><div v-if="t.firstBlock != null">Block <BlockLink :n="t.firstBlock" /></div><div v-else>None yet</div></div>
        </div></section>
        <section class="card"><div class="card-b"><h3>Profile</h3>
          <div class="row"><span>Contract</span><div><Addr :address="t.address" no-label /> · <RouterLink :to="{ path: `/address/${t.address}`, query: { tab: 'contract' } }">source code</RouterLink></div></div>
          <div v-if="t.decimals != null" class="row"><span>Decimals</span><div>{{ t.decimals }}</div></div>
          <div v-if="t.studio" class="row" data-test="token-studio"><span>Made with</span><div><span class="badge b-neutral">OysBio Studio</span> <span class="faint" style="font-size:var(--fs-label)">The creator below is the issuer. OysBio does not review or endorse tokens made with Studio; check the contract address before you trust the name.</span></div></div>
          <div class="row"><span>{{ t.studio ? 'Creator (issuer)' : 'Creator' }}</span>
            <div v-if="t.creator" style="display:grid;gap:4px"><Addr :address="t.creator.address" /><span class="faint" style="font-size:var(--fs-label)">in txn <TxLink :hash="t.creator.tx" /></span></div>
            <div v-else>—</div>
          </div>
        </div></section>
      </div>
      <NftViewer v-if="nft" :token="t.address" />
      <section class="card">
        <Tabs :items="[{ key: 'transfers', label: 'Transfers', count: t.transferCount }, { key: 'holders', label: 'Holders', count: t.holderCount }]" :active="tabOf($route)" />
        <template v-if="tabOf($route) === 'holders'">
          <div v-if="t.holders.length" class="table-wrap rows hold">
            <table>
              <thead><tr><th>Rank</th><th>Address</th><th class="r">Quantity</th><th class="r">Percentage</th></tr></thead>
              <tbody>
                <tr v-for="h in t.holders" :key="h.address">
                  <td class="faint c-l h-n">{{ h.rank }}</td>
                  <td class="c-l h-a"><Addr :address="h.address" show-hex /> <span v-if="h.label" class="lbl">{{ h.label }}</span></td>
                  <td class="r c-w h-q" data-l="Quantity">{{ amount(h.balance) }}</td>
                  <td class="r c-r h-s"><Meter :value="h.share" width="80px" style="margin-right:8px" />{{ h.share < 0.0001 && h.balance !== '0' ? '< 0.0001%' : `${h.share.toFixed(4)}%` }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <EmptyState v-else title="No holders yet" />
          <Pager :page="page($route)" :total="t.holderCount" :size="t.pageSize" />
        </template>
        <template v-else>
          <TransferTable :rows="t.transfers" />
          <Pager :page="page($route)" :total="t.transferCount" :size="t.pageSize" />
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
@media (max-width: 720px) {
  .h-n { order: 1; flex: 0 0 24px !important; }
  .h-a { order: 2; flex-basis: 45% !important; flex-wrap: wrap; }
  .h-s { order: 3; }
  .h-q { order: 4; }
  .h-s :deep(.meter) { display: none; }
}
@media (max-width: 370px) {
  /* a small phone: the address has the first line for itself, so it is not cut a second time */
  .h-a { flex: 1 1 60% !important; }
  .h-q { order: 3; flex: 1 1 45% !important; }
  .h-s { order: 4; }
}
</style>
