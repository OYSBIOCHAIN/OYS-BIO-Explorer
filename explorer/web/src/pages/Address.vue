<script setup>
import { computed, ref, watch, watchEffect } from 'vue';
import { apiBase } from '../lib/net.js';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import CopyBtn from '../components/CopyBtn.vue';
import TokenLink from '../components/TokenLink.vue';
import CoinMark from '../components/CoinMark.vue';
import TxTable from '../components/TxTable.vue';
import TransferTable from '../components/TransferTable.vue';
import InternalTable from '../components/InternalTable.vue';
import ContractPanel from '../components/ContractPanel.vue';
import AddressMessages from '../components/AddressMessages.vue';
import AddressNetworks from '../components/AddressNetworks.vue';
import { TxLink } from '../components/Links.js';
import { MatchBadge } from '../components/Badges.js';
import { Tabs, Pager, Meter, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { avatarStyle, group, units, utc } from '../lib/format.js';
import { sym, isTestnet, siteName } from '../lib/store.js';
import { ensNames, wantEns } from '../lib/ens.js';
import { oysNames, oysGrace, wantName } from '../lib/oys-names.js';
import { pqFromApi, pqBadge } from '../lib/pq-core.js';

const TABS = ['txs', 'internal', 'transfers', 'holdings', 'networks', 'messages', 'contract'];
const tabOf = (route) => (TABS.includes(route.query.tab) ? route.query.tab : 'txs');
const page = (route) => Math.max(1, Number(route.query.page) || 1);
const { data: a, error } = useLoad((route) => {
  // the Messages tab reads its own list (AddressMessages.vue); the page itself loads as for transactions
  const tab = tabOf(route) === 'contract' ? 'code' : ['messages', 'networks'].includes(tabOf(route)) ? 'txs' : tabOf(route);
  return api(`/address/${encodeURIComponent(route.params.addr)}?tab=${tab}&page=${page(route)}&plain=1`);
});
const NOTE = 'Operations of service contracts are not listed here. They stay public on the chain, and each one can be opened by its hash. The CSV file leaves them out too.';
// the OysBio name of the address, when it has no OysBio label; the name is then the page title
const oysName = computed(() => {
  if (!a.value || a.value.label || a.value.isContract) return null;
  wantName(a.value.address);
  return oysNames[String(a.value.address).toLowerCase()] || null;
});
// past its expiry, in the grace period: shown, but marked (it does not resolve)
const oysGraceOn = computed(() => !!oysName.value && !!oysGrace[String(a.value.address).toLowerCase()]);
// every OysBio name the address holds (names are NFTs since contract 1.3.0; the primary one is the name above)
const held = ref(null);
let heldFor = '';
watch(() => (a.value && !a.value.isContract ? String(a.value.address).toLowerCase() : ''), async (addr) => {
  heldFor = addr;
  held.value = null;
  if (!addr) return;
  const r = await api(`/names/held?address=${addr}`).catch(() => null);
  if (heldFor === addr && r && Array.isArray(r.names)) held.value = r.names;
}, { immediate: true });
watchEffect(() => { if (oysName.value) document.title = `${oysName.value} · ${siteName()}`; });
// the primary ENS name of the address (chosen by its owner on Ethereum), when it has no OysBio label or name
const ensName = computed(() => {
  if (!a.value || a.value.label || oysName.value) return null;
  wantEns(a.value.address);
  return ensNames[String(a.value.address).toLowerCase()] || null;
});
// Hybrid signatures (ECDSA + ML-DSA-44, transaction type 0x50), on either network: asked of the explorer's own
// /api/pq-account/<address> (it reads oys_pqAccount from its node). Shown only when the fork is active and the address
// is enrolled; a node without the method, an error or a slow answer shows nothing; a late answer for an address left
// behind is dropped.
const pq = ref(null);
let pqFor = '';
watch(() => (a.value && !a.value.isContract ? String(a.value.address).toLowerCase() : ''), async (addr) => {
  pqFor = addr;
  pq.value = null;
  if (!addr) return;
  const got = pqBadge(pqFromApi(await api(`/pq-account/${encodeURIComponent(addr)}`).catch(() => null), addr));
  if (pqFor === addr) pq.value = got;
}, { immediate: true });
const kind = computed(() => (!a.value ? '' : a.value.isContract ? (a.value.token ? 'Token contract' : 'Contract') : 'Address'));
const tabItems = computed(() => {
  if (!a.value) return [];
  const items = [
    { key: 'txs', label: 'Transactions', count: a.value.counts.txs },
    { key: 'internal', label: 'Internal txns', count: a.value.counts.internal },
    { key: 'transfers', label: 'Token transfers', count: a.value.counts.transfers },
    { key: 'holdings', label: 'Token holdings', count: a.value.counts.holdings },
  ];
  if (!a.value.isContract && !isTestnet()) items.push({ key: 'networks', label: 'Other networks' });
  if (!a.value.isContract) items.push({ key: 'messages', label: 'Messages' });
  if (a.value.isContract) items.push({ key: 'contract', label: a.value.verified ? 'Contract ✓' : 'Contract' });
  return items;
});
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!a" />
  <div v-else>
    <div class="wrap page-head">
      <div class="crumbs"><RouterLink to="/">Home</RouterLink><span aria-hidden="true">/</span>{{ kind }}</div>
      <div class="id-head">
        <span class="av lg" aria-hidden="true" :style="avatarStyle(a.address)" />
        <div style="min-width:0">
          <h1>
            <template v-if="oysName"><span class="oys-title" data-test="oys-name">{{ oysName }}</span> <span class="lbl" style="font-size:var(--fs-label)" title="A name chosen by the holder of this address, held on this chain">OysBio name</span> <span v-if="oysGraceOn" class="badge b-warn" data-test="oys-grace" title="This name ran out. The wallet that registered it can still renew it for a few weeks if it still holds it; until then it no longer works for sending, and afterwards anyone may take it.">Ran out · grace period</span></template>
            <template v-else>{{ kind }}</template>
            <span v-if="a.label" class="lbl" style="font-size:var(--fs-label)">{{ a.label }}</span>
            <span v-else-if="ensName" class="lbl" style="font-size:var(--fs-label)" data-test="ens-name" title="ENS name chosen by the owner of this address on Ethereum">{{ ensName }}</span>
            <span v-if="a.isValidator" class="badge b-ok">Validator</span>
            <span v-if="pq" class="badge b-brand" data-test="pq-badge" :title="pq.title">{{ pq.text }}</span>
            <MatchBadge v-if="a.verified" :match="a.verified.match" />
          </h1>
          <div class="idline"><span class="mono">{{ a.address }}</span><CopyBtn :text="a.address" label="Copy address" />
            <RouterLink v-if="!a.isContract" class="btn sm ad-chat" :to="{ query: { tab: 'messages' } }" title="Write a public message to this address here, or a locked one in OysBio Chat" data-test="addr-chat"><Icon name="chat" /> Send message</RouterLink>
          </div>
        </div>
      </div>
    </div>
    <div class="wrap desk">
      <div class="ov">
        <section class="card"><div class="card-b">
          <h3>Overview</h3>
          <div class="row"><span><i class="sy">{{ sym() }}</i> balance</span><div class="big"><CoinMark :size="22" /> {{ units(a.balance, 18, 6) }} <small>{{ sym() }}</small></div></div>
          <div class="row"><span>Share of total supply</span><div>{{ a.balance === '0' ? '0%' : a.shareOfSupply < 0.0001 ? '< 0.0001%' : `${a.shareOfSupply.toFixed(4)}%` }} <Meter :value="a.shareOfSupply" style="margin-left:8px" /></div></div>
        </div></section>
        <section class="card"><div class="card-b">
          <h3>More info</h3>
          <div class="row"><span>Transactions sent</span><div><template v-if="a.isContract">—</template><template v-else>{{ group(a.nonce) }} <span class="faint">(nonce)</span></template></div></div>
          <div class="row"><span>First seen</span><div><template v-if="a.firstSeen"><Ago :ts="a.firstSeen" /> <span class="faint">{{ utc(a.firstSeen) }}</span></template><template v-else>{{ a.label && !a.service && (a.isContract || !a.nonce) ? 'Funded at genesis' : '—' }}</template></div></div>
          <div class="row"><span>Last active</span><div><Ago v-if="a.lastSeen" :ts="a.lastSeen" /><template v-else>—</template></div></div>
        </div></section>
        <section class="card"><div class="card-b">
          <h3>{{ a.isContract ? 'Contract' : 'Tokens' }}</h3>
          <template v-if="a.isContract">
            <div class="row"><span>Creator</span>
              <div v-if="a.creator" style="display:grid;gap:4px"><Addr :address="a.creator.address" /><span class="faint" style="font-size:var(--fs-label)">in txn <TxLink :hash="a.creator.tx" /></span></div>
              <div v-else class="faint">Created at genesis or before indexing</div>
            </div>
            <div class="row"><span>Source code</span>
              <div>
                <RouterLink v-if="a.verified" :to="{ query: { tab: 'contract' } }"><b>{{ a.verified.name }}</b> (verified)</RouterLink>
                <RouterLink v-else :to="{ path: '/verify', query: { address: a.address } }">Not verified · verify now</RouterLink>
              </div>
            </div>
            <div v-if="a.token" class="row"><span>Token tracker</span><div><TokenLink :token="a.token" /> <span class="badge b-neutral">{{ a.token.kind }}</span></div></div>
          </template>
          <template v-else>
            <div v-if="held" class="row" data-test="names-held-row"><span>Names held</span><div><template v-if="held.length"><span v-for="(n, i) in held" :key="n.name"><template v-if="i">, </template><RouterLink class="mono" :to="{ path: '/names', query: { name: n.name } }" data-test="names-held">{{ n.name }}</RouterLink><span v-if="n.primary" class="faint"> (primary)</span><span v-if="n.permanent" class="faint" data-test="names-held-forever"> (bought, never expires)</span><span v-else-if="n.grace" class="faint"> (grace period)</span></span></template><span v-else class="faint">None</span></div></div>
            <div class="row"><span>Token holdings</span><div><RouterLink v-if="a.holdings.length" :to="{ query: { tab: 'holdings' } }">{{ a.holdings.length }} token{{ a.holdings.length === 1 ? '' : 's' }}</RouterLink><span v-else class="faint">None</span></div></div>
            <div class="row"><span>Token transfers</span><div>{{ group(a.counts.transfers) }}</div></div>
            <div class="row"><span>Token approvals</span><div><RouterLink :to="{ path: '/revoke', query: { address: a.address } }" data-test="approvals-link">Check and revoke</RouterLink></div></div>
          </template>
        </div></section>
      </div>

      <section class="card">
        <Tabs :items="tabItems" :active="tabOf($route)" />
        <EmptyState v-if="a.service && ['txs', 'internal'].includes(tabOf($route))" title="Not listed here" :sub="NOTE" data-test="addr-service" />

        <template v-else-if="tabOf($route) === 'internal'">
          <template v-if="a.tracing || a.counts.internal">
            <InternalTable :rows="a.internals" :me="a.address" />
            <Pager :page="page($route)" :total="a.counts.internal" :size="a.pageSize" />
          </template>
          <EmptyState v-else title="Tracing is off" sub="Internal transactions need the explorer to reach the RPC node over IPC." />
        </template>

        <template v-else-if="tabOf($route) === 'transfers'">
          <TransferTable :rows="a.transfers" :me="a.address" />
          <Pager :page="page($route)" :total="a.counts.transfers" :size="a.pageSize" />
        </template>

        <template v-else-if="tabOf($route) === 'holdings'">
          <div v-if="a.holdings.length || (a.balance && a.balance !== '0')" class="table-wrap rows snug held">
            <table>
              <thead><tr><th>Token</th><th>Standard</th><th>Contract</th><th class="r">Balance</th></tr></thead>
              <tbody>
                <tr data-test="native-row">
                  <td class="c-l"><span class="addr"><CoinMark :size="22" /><b>{{ sym() }}</b></span> <span class="faint">Native coin</span></td>
                  <td class="c-r"><span class="badge b-brand">Native</span></td>
                  <td class="faint c-x">—</td>
                  <td class="r c-w" data-l="Balance"><b>{{ units(a.balance, 18, 6) }}</b> {{ sym() }}</td>
                </tr>
                <tr v-for="h in a.holdings" :key="h.token">
                  <td class="c-l"><TokenLink :token="h" /> <span class="faint">{{ h.name || '' }}</span></td>
                  <td class="c-r"><span class="badge b-neutral">{{ h.kind || '' }}</span></td>
                  <td class="c-w" data-l="Contract"><Addr :address="h.token" no-label /></td>
                  <td class="r c-w" data-l="Balance"><b>{{ h.kind === 'ERC-721' ? group(h.balance) + ' NFT' : h.kind === 'ERC-1155' ? group(h.balance) + ' units, all IDs' : units(h.balance, h.decimals ?? 0) }}</b> {{ h.symbol || '' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <EmptyState v-else title="No tokens held" sub="ERC-20, ERC-721 and ERC-1155 balances appear here." />
        </template>

        <AddressMessages v-else-if="tabOf($route) === 'messages' && !a.isContract" :address="a.address" />

        <AddressNetworks v-else-if="tabOf($route) === 'networks' && !a.isContract && !isTestnet()" :address="a.address" />

        <ContractPanel v-else-if="tabOf($route) === 'contract' && a.isContract" :address="a.address" :code="a.code || ''" :code-size="a.codeSize" :verified="a.verified" />

        <template v-else>
          <div v-if="a.counts.txs" class="card-h">
            <span class="sub">Latest {{ Math.min(a.counts.txs, a.pageSize) }} of {{ group(a.counts.txs) }} transactions</span>
            <a class="btn sm" :href="`${apiBase()}/address/${a.address}/export.csv${a.plain ? '?plain=1' : ''}`"><Icon name="download" />Download CSV</a>
          </div>
          <TxTable :txs="a.txs" :me="a.address" />
          <Pager :page="page($route)" :total="a.counts.txs" :size="a.pageSize" />
        </template>
        <p v-if="a.plain && !a.service && ['txs', 'internal'].includes(tabOf($route))" class="ad-note" data-test="addr-plain">{{ NOTE }}</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.oys-title { font-weight: 600; letter-spacing: -0.01em; }
.ad-chat { text-decoration: none; }
/* the symbol of a token is whole, its long name goes on below */
@media (max-width: 720px) { .held td.c-l > .addr { flex: 0 0 auto; max-width: 64%; } }
/* on a phone the address keeps its two even halves, the button stands under it */
@media (max-width: 700px) {
  .idline:has(.ad-chat) { flex-wrap: wrap !important; gap: 8px; max-width: 262px; padding: 10px 10px 10px 16px !important; }
  .idline .ad-chat { flex: 1 1 100%; justify-content: center; height: 40px; margin-left: -6px; }
}
.ad-chat :deep(.icon) { width: 14px; height: 14px; }
.ad-note { margin: 0; padding: 14px 24px 18px; border-top: 1px solid var(--hair, var(--line)); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3, var(--muted)); }
</style>
