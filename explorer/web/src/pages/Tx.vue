<script setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import CopyBtn from '../components/CopyBtn.vue';
import TokenLink from '../components/TokenLink.vue';
import CoinMark from '../components/CoinMark.vue';
import InternalTable from '../components/InternalTable.vue';
import InputData from '../components/InputData.vue';
import { BlockLink } from '../components/Links.js';
import { StatusBadge, FinalityBadge } from '../components/Badges.js';
import { PageHead, Kv, KvGap, Tabs, Meter, EmptyState, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { onTop, untilSafe } from '../lib/until-safe.js';
import { group, gwei, pct, plain, short, units, utc } from '../lib/format.js';
import { sym, feeVaultAt } from '../lib/store.js';
import { txTypeName } from '../lib/pq-core.js';
import { pqTxNote } from '../lib/pq-core.js';
import { movesCoins } from '../lib/internal-calls.js';

const route = useRoute();
const hash = computed(() => route.params.hash);
const page = useLoad(() => api('/tx/' + encodeURIComponent(hash.value)));
const { data: t, error } = page;
untilSafe(page, (x) => x.block == null || (!!x.finality && !x.finality.safe)); // also until it is in a block
const tab = computed(() => (['logs', 'internal'].includes(route.query.tab) ? route.query.tab : 'overview'));
// type 0x50 (80) is a hybrid account transaction: ECDSA + ML-DSA-44 (web/src/lib/pq-core.js)
const typeName = computed(() => (!t.value ? '' : txTypeName(t.value.type)));
// and whether it registered or changed the sender's ML-DSA-44 key (the API's `hybrid` field)
const pqNote = computed(() => (!t.value ? null : pqTxNote(t.value.type, t.value.hybrid)));
// coins that really moved: a call that was rolled back (or inside one, or in a failed transaction) moved nothing
const valueMoves = computed(() => (t.value && t.value.status !== 0 ? t.value.internals.filter((c) => BigInt(c.value) > 0n && !c.error && movesCoins(c)) : []));
// what "Failed" means for the sender; all of the gas limit used is the mark of a call that ran out of gas
const failNote = computed(() => {
  if (!t.value || t.value.status !== 0) return '';
  const out = t.value.gasUsed != null && BigInt(t.value.gasUsed) >= BigInt(t.value.gasLimit);
  return `Everything this transaction did was undone, only the fee was paid.${out ? ' It used its whole gas limit, so it most likely ran out of gas.' : ''}`;
});
const amount = (x) => (x.kind === 'ERC-1155' ? `${group(x.value)} × ID ${short(x.tokenId, 12, 6)}` : x.tokenId != null ? `Token ID ${short(x.tokenId, 12, 6)}` : x.decimals != null ? units(x.value, x.decimals) : group(x.value));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!t" />
  <div v-else>
    <PageHead :crumbs="[{ to: '/txs', label: 'Transactions' }, short(t.hash, 8, 6)]">
      <h1>Transaction details <StatusBadge :status="t.status" /></h1>
    </PageHead>
    <div class="wrap desk">
      <section class="card">
        <Tabs :items="[{ key: 'overview', label: 'Overview' }, { key: 'logs', label: 'Logs', count: t.logsTotal ?? t.logs.length }, { key: 'internal', label: 'Internal txns', count: t.internals.length }]" :active="tab" />

        <template v-if="tab === 'logs'">
          <p v-if="t.logsTotal > t.logs.length" class="faint">The first {{ group(t.logs.length) }} of {{ group(t.logsTotal) }} logs. The RPC has all of them.</p>
          <div v-if="t.logs.length" class="logs">
            <div v-for="l in t.logs" :key="l.index" class="log">
              <div class="idx">{{ l.index }}</div>
              <dl>
                <dt>Address</dt><dd><Addr :address="l.address" full /></dd>
                <template v-if="l.decoded">
                  <dt>Name</dt>
                  <dd>
                    <span class="ev lg-sig">{{ l.decoded.name }} <span>({{ Object.entries(l.decoded.args).map(([k, v]) => `${v.type} ${k}`).join(', ') }})</span></span>
                    <span v-if="l.decoded.verified" class="badge b-ok lg-abi">from verified ABI</span>
                  </dd>
                </template>
                <dt>Topics</dt>
                <dd><div v-for="(tp, i) in l.topics" :key="i" class="topic"><b>{{ i }}</b><span>{{ tp }}</span></div></dd>
                <template v-if="l.decoded && Object.keys(l.decoded.args).length">
                  <dt>Decoded</dt>
                  <dd>
                    <div class="inner-table rows">
                      <table><tbody>
                        <tr v-for="(v, k) in l.decoded.args" :key="k">
                          <td class="c-l" style="width:120px">{{ k }}</td>
                          <td class="mono c-w">
                            <RouterLink v-if="v.type === 'address'" :to="`/address/${String(v.value).toLowerCase()}`">{{ v.value }}</RouterLink>
                            <template v-else>{{ plain(v.value) }}</template>
                          </td>
                        </tr>
                      </tbody></table>
                    </div>
                  </dd>
                </template>
                <dt>Data</dt><dd><pre class="code">{{ l.data }}</pre><span v-if="l.dataCut" class="faint">The first 1,024 of {{ group(l.dataSize) }} bytes.</span></dd>
              </dl>
            </div>
          </div>
          <EmptyState v-else title="No event logs" sub="This transaction did not emit any events." />
        </template>

        <template v-else-if="tab === 'internal'">
          <template v-if="t.tracing || t.internals.length">
            <div class="card-h"><span class="sub">Calls made by contracts during this transaction that moved {{ sym() }} or created contracts.</span></div>
            <InternalTable :rows="t.internals" :show-parent="false" />
          </template>
          <EmptyState v-else title="Tracing is off" sub="Start the explorer on the same machine as the RPC node to trace internal transactions." />
        </template>

        <dl v-else class="kv">
          <Kv icon="hash" label="Transaction hash"><span class="mono">{{ t.hash }}</span><CopyBtn :text="t.hash" /></Kv>
          <Kv icon="shield" label="Status"><StatusBadge :status="t.status" /><span v-if="t.status === 0" class="faint" data-test="tx-failed">{{ failNote }}</span></Kv>
          <Kv icon="cube" label="Block">
            <template v-if="t.block != null">
              <BlockLink :n="t.block" />
              <span class="badge b-neutral">{{ group(onTop(t.block, t.confirmations)) }} block confirmations</span>
              <FinalityBadge :f="t.finality" />
            </template>
            <span v-else class="faint">Not sealed yet</span>
          </Kv>
          <Kv icon="clock" label="Timestamp"><template v-if="t.timestamp"><Ago :ts="t.timestamp" /> <span class="faint">({{ utc(t.timestamp) }})</span></template><template v-else>—</template></Kv>
          <KvGap />
          <Kv icon="user" label="From"><Addr :address="t.from" full copy /></Kv>
          <Kv v-if="t.to" :icon="t.toIsContract ? 'file' : 'user'" :label="t.toIsContract ? 'Interacted with (to)' : 'To'">
            <span v-if="t.toIsContract" class="badge b-neutral">Contract</span>
            <span v-if="t.toVerified" class="badge b-ok" title="Source code verified on this explorer"><Icon name="badgeCheck" />Verified</span>
            <Addr :address="t.to" full copy />
          </Kv>
          <Kv v-else icon="file" label="To"><span class="badge b-brand">Contract created</span> <Addr :address="t.contract" full copy /></Kv>
          <Kv v-if="valueMoves.length" icon="layers" label="Internal transfers">
            <div class="mv">
              <div v-for="(c, i) in valueMoves.slice(0, 6)" :key="i">
                <b>{{ units(c.value) }} {{ sym() }}</b><span><i>From</i><Addr :address="c.from" /></span><span><i>To</i><Addr :address="c.to" /></span>
              </div>
              <RouterLink v-if="valueMoves.length > 6" :to="{ query: { tab: 'internal' } }">View all {{ valueMoves.length }}</RouterLink>
            </div>
          </Kv>
          <Kv v-if="t.transfers.length" icon="coins" :label="`Tokens transferred (${t.transfersTotal ?? t.transfers.length})`">
            <p v-if="t.transfersTotal > t.transfers.length" class="faint">The first {{ group(t.transfers.length) }} of {{ group(t.transfersTotal) }}.</p>
            <div class="mv">
              <div v-for="(x, i) in t.transfers" :key="i">
                <span><b>{{ amount(x) }}</b> <TokenLink :token="x" /></span><span><i>From</i><Addr :address="x.from" /></span><span><i>To</i><Addr :address="x.to" /></span>
              </div>
            </div>
          </Kv>
          <KvGap />
          <Kv icon="coins" label="Value"><CoinMark /> <b>{{ units(t.value, 18, 18) }}</b> {{ sym() }}<span v-if="t.status === 0 && t.value !== '0'" class="faint">(not moved, the transaction failed)</span></Kv>
          <Kv icon="coins" label="Transaction fee">{{ t.fee != null ? `${units(t.fee, 18, 18)} ${sym()}` : '—' }}</Kv>
          <Kv icon="fuel" label="Gas price">{{ gwei(t.gasPrice) }}</Kv>
          <KvGap />
          <Kv icon="fuel" label="Gas limit and usage">
            <template v-if="t.gasUsed != null">
              {{ group(t.gasLimit) }} <span class="faint">|</span> {{ group(t.gasUsed) }} <span class="faint">({{ pct(t.gasUsed, t.gasLimit) }})</span>
              <Meter :value="(Number(t.gasUsed) / Number(t.gasLimit)) * 100" />
            </template>
            <template v-else>{{ group(t.gasLimit) }}</template>
          </Kv>
          <Kv v-if="t.maxFeePerGas" icon="coins" label="Gas fees">
            <span class="gfs"><span class="gf"><span class="faint">Base</span> {{ gwei(t.baseFee) }}</span><span class="gf"><span class="faint">Max</span> {{ gwei(t.maxFeePerGas) }}</span><span class="gf"><span class="faint">Max priority</span> {{ gwei(t.maxPriorityFeePerGas) }}</span></span>
          </Kv>
          <Kv v-if="t.toFeeVault != null" icon="wallet" label="To the fee vault">{{ units(t.toFeeVault, 18, 18) }} {{ sym() }} <Addr v-if="feeVaultAt(t.block)" :address="feeVaultAt(t.block).address" /></Kv>
          <Kv v-else-if="t.burned != null" icon="flame" label="Burnt fees">{{ units(t.burned, 18, 18) }} {{ sym() }}</Kv>
          <KvGap />
          <Kv icon="info" label="Other attributes">
            <span class="badge b-neutral">Txn type: {{ typeName }}</span>
            <span v-if="pqNote" class="badge b-neutral" :title="pqNote.title" data-test="tx-pq-note">{{ pqNote.text }}</span>
            <span class="badge b-neutral">Nonce: {{ t.nonce }}</span>
            <span v-if="t.index != null" class="badge b-neutral">Position in block: {{ t.index }}</span>
          </Kv>
          <Kv icon="code" label="Input data"><InputData :input="t.input" :decoded="t.decodedInput" /></Kv>
        </dl>
      </section>
    </div>
  </div>
</template>

<style scoped>
.mv { display: grid; gap: 8px; min-width: 0; }
.mv > div { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px; }
.mv span { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.mv i { font-style: normal; color: var(--text-3); }
.mv b + .addr :deep(a) { white-space: nowrap; }
.gf { white-space: nowrap; }
.lg-sig { margin-right: 8px; word-break: normal; overflow-wrap: anywhere; }
.gfs { display: inline-flex; flex-wrap: wrap; gap: 2px 12px; }
@media (max-width: 720px) {
  .mv { gap: 14px; width: 100%; }
  .mv > div { display: grid; gap: 4px; }
  .mv > div > span:first-child { flex-wrap: wrap; overflow-wrap: anywhere; }
  .mv i { width: 36px; }
}
</style>
