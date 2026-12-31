<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import { BlockLink } from '../components/Links.js';
import { PageHead, Loading, ErrorState, EmptyState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { chainName } from '../lib/store.js';
import { group, short } from '../lib/format.js';

const s = ref(null);
const everyReorg = ref(false); // the table opens with the newest eight
const reorgRows = computed(() => (s.value ? (everyReorg.value ? s.value.reorgs.recent : s.value.reorgs.recent.slice(0, 8)) : []));
const error = ref(null);
const updated = ref(null);
const asked = ref(0); // readings since the last answer
const late = computed(() => !!s.value && asked.value >= 4);
let timer = null;
async function load() {
  asked.value += 1;
  try {
    s.value = await api('/status');
    asked.value = 0;
    updated.value = Date.now();
    error.value = null;
  } catch (e) {
    if (!s.value) error.value = e.message;
  }
}
onMounted(() => {
  load();
  timer = setInterval(() => document.visibilityState === 'visible' && load(), 5000);
});
onBeforeUnmount(() => clearInterval(timer));

const ms = (x) => (x == null ? '—' : x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(2)} s`);
const secs = (x, d = 1) => (x == null ? '—' : `${Number(x).toFixed(d)} s`);
const tps = (x) => (x == null ? '—' : x >= 10 ? x.toFixed(1) : x >= 0.01 ? x.toFixed(3) : x >= 0.0001 ? x.toFixed(4) : x > 0 ? '< 0.0001' : '0');
function dur(sec) {
  if (sec == null) return '—';
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${(sec / 3600).toFixed(1)} h`;
  return `${(sec / 86400).toFixed(1)} days`;
}
const ago = (ts) => (ts ? `${dur(Math.max(0, (s.value ? s.value.generatedAt : Date.now() / 1000) - ts))} ago` : '—');
const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }) : '—');
const avail = (w) => (w && w.availability != null ? `${(w.availability * 100).toFixed(w.availability === 1 ? 0 : 2)}%` : '—');
const stateBadge = { up: ['b-ok', 'check', 'Up'], lagging: ['b-warn', 'clock', 'Lagging'], down: ['b-bad', 'x', 'Down'], unknown: ['', 'info', 'Not checked yet'] };
const headTone = computed(() => {
  if (!s.value || late.value) return '';
  const a = s.value.head.secondsAgo;
  const p = s.value.network.blockPeriod || 3;
  return a <= p * 3 ? 'b-ok' : a <= p * 10 ? 'b-warn' : 'b-bad';
});
const v = computed(() => (s.value ? s.value.validators : null));
// without the list of validators nothing is known about them
const sealers = computed(() => (!v.value || !v.value.total ? ['', 'not reported by the node'] : late.value ? ['', 'not read just now'] : v.value.active >= v.value.total ? ['b-ok', 'all validators active'] : ['b-warn', 'a validator is offline']));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!s" />
  <div v-else>
    <PageHead :crumbs="['Network status']" title="Network status" :sub="`${chainName()}, measured live by this explorer. Every value below comes from the node, the explorer's index or its own probes; nothing is estimated.`">
      <template #after>
        <p class="faint st-upd" aria-live="polite"><span class="dot" />Updated {{ updated ? new Date(updated).toLocaleTimeString() : '—' }} · refreshes every 5 seconds · measurements since {{ when(s.measuredSince) }}</p>
      </template>
    </PageHead>
    <div class="wrap st-wrap desk">
      <div v-if="late" class="notice err" role="alert" data-test="status-late"><b>No answer since {{ new Date(updated).toLocaleTimeString() }}.</b> The values below are from then and may no longer be true. The page keeps asking.</div>

      <div class="st-tiles">
        <section class="card st-tile">
          <span class="st-k">Block height</span>
          <b class="st-v"><BlockLink :n="s.head.number" /></b>
          <span :class="['badge', headTone]">{{ late ? 'not read just now' : `last block ${ago(s.head.timestamp)}` }}</span>
        </section>
        <section class="card st-tile">
          <span class="st-k">Safe block height</span>
          <b class="st-v"><BlockLink v-if="s.safe" :n="s.safe.number" /><template v-else>—</template></b>
          <span class="faint">{{ s.safe ? `${s.safe.behindBlocks} ${s.safe.behindBlocks === 1 ? 'block' : 'blocks'} (${dur(s.safe.behindSeconds)}) behind the head` : 'not reported by the node' }}</span>
        </section>
        <section class="card st-tile">
          <span class="st-k">Average block time</span>
          <b class="st-v">{{ s.blockTime.last100 ? secs(s.blockTime.last100.avgBlockTime, 2) : '—' }}</b>
          <span class="faint">last {{ s.blockTime.last100 ? s.blockTime.last100.blocks : 100 }} blocks, target&nbsp;{{ s.blockTime.target }}&nbsp;s</span>
        </section>
        <section class="card st-tile">
          <span class="st-k">Transactions per second</span>
          <b class="st-v">{{ s.blockTime.last100 ? tps(s.blockTime.last100.tps) : '—' }}</b>
          <span class="faint">{{ s.blockTime.last100 ? `${group(s.blockTime.last100.txs)} transactions in the last ${s.blockTime.last100.blocks} blocks` : 'not enough indexed blocks' }}</span>
        </section>
        <section class="card st-tile">
          <span class="st-k">Block sealing</span>
          <b class="st-v">{{ v.mode === 'normal' ? 'Normal' : v.mode === 'fallback' ? 'Slower' : '—' }}</b>
          <span :class="['badge', sealers[0]]">{{ sealers[1] }}</span>
        </section>
        <section class="card st-tile">
          <span class="st-k">Peer count</span>
          <b class="st-v">{{ s.peers.count ?? '—' }}</b>
          <span class="faint">peers of {{ s.peers.of }}</span>
        </section>
      </div>

      <section class="card">
        <div class="card-h"><h2><Icon name="clock" />Block time and throughput</h2><span class="sub">From the explorer's index</span></div>
        <div class="table-wrap rows snug">
          <table>
            <thead><tr><th>Window</th><th class="r">Blocks</th><th class="r">Average block time</th><th class="r">Transactions</th><th class="r">TPS</th></tr></thead>
            <tbody>
              <tr>
                <td class="c-w">Last {{ s.blockTime.last100 ? s.blockTime.last100.blocks : 100 }} blocks <span v-if="s.blockTime.last100" class="faint st-rng">(#{{ group(s.blockTime.last100.fromBlock) }} to #{{ group(s.blockTime.last100.toBlock) }}, {{ dur(s.blockTime.last100.seconds) }})</span></td>
                <td class="r c-l" data-l="Blocks">{{ s.blockTime.last100 ? group(s.blockTime.last100.blocks) : '—' }}</td>
                <td class="r c-r" data-l="Average">{{ s.blockTime.last100 ? secs(s.blockTime.last100.avgBlockTime, 2) : '—' }}</td>
                <td class="r c-l" data-l="Transactions">{{ s.blockTime.last100 ? group(s.blockTime.last100.txs) : '—' }}</td>
                <td class="r c-r" data-l="TPS">{{ s.blockTime.last100 ? tps(s.blockTime.last100.tps) : '—' }}</td>
              </tr>
              <tr>
                <td class="c-w">Last 24 hours <span v-if="s.blockTime.last24h && s.blockTime.last24h.seconds < 86000" class="faint">(index covers {{ dur(s.blockTime.last24h.seconds) }})</span></td>
                <td class="r c-l" data-l="Blocks">{{ s.blockTime.last24h ? group(s.blockTime.last24h.blocks) : '—' }}</td>
                <td class="r c-r" data-l="Average">{{ s.blockTime.last24h ? secs(s.blockTime.last24h.avgBlockTime, 2) : '—' }}</td>
                <td class="r c-l" data-l="Transactions">{{ s.blockTime.last24h ? group(s.blockTime.last24h.txs) : '—' }}</td>
                <td class="r c-r" data-l="TPS">{{ s.blockTime.last24h ? tps(s.blockTime.last24h.tps) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="st-note faint">{{ s.notes.tps }} Index {{ s.head.indexLag ? `${s.head.indexLag} ${s.head.indexLag === 1 ? 'block' : 'blocks'} behind the node` : 'up to date with the node' }}.</p>
      </section>

      <section class="card">
        <div class="card-h"><h2><Icon name="activity" />Network latency</h2><span class="sub">Timed by this explorer</span></div>
        <dl class="kv">
          <dt><Icon name="zap" />Explorer to its node (JSON-RPC)</dt><dd>{{ ms(s.latency.nodeRpcMs) }} <span class="faint">for this status request</span></dd>
          <dt><Icon name="layers" />New block arrival</dt>
          <dd v-if="s.latency.blockArrival">median {{ ms(s.latency.blockArrival.medianMs) }}, 90% within {{ ms(s.latency.blockArrival.p90Ms) }}, slowest {{ ms(s.latency.blockArrival.maxMs) }} <span class="faint">over the last {{ s.latency.blockArrival.blocks }} blocks seen live</span></dd>
          <dd v-else class="faint">Not measured yet: no block seen live since the explorer started.</dd>
          <template v-for="r in s.latency.publicRpc" :key="r.url">
            <dt><Icon name="globe" />Public RPC</dt>
            <dd>{{ r.ms != null ? ms(r.ms) : 'no answer' }} <span class="faint">{{ r.at ? `round trip, checked ${ago(r.at)}` : 'not checked yet' }}</span> <span class="mono st-url">{{ r.url }}</span></dd>
          </template>
        </dl>
        <p class="st-note faint">{{ s.notes.blockArrival }}</p>
      </section>

      <section class="card">
        <div class="card-h"><h2><Icon name="shield" />Safe block</h2><span class="sub">The newest block the validators confirmed; nodes never reorganise below it</span></div>
        <dl v-if="s.safe" class="kv">
          <dt><Icon name="layers" />Safe block</dt><dd><BlockLink :n="s.safe.number" /> <span v-if="s.safe.hash" class="mono faint">{{ short(s.safe.hash, 12, 8) }}</span></dd>
          <dt><Icon name="clock" />Behind the head</dt><dd>{{ s.safe.behindBlocks }} {{ s.safe.behindBlocks === 1 ? 'block' : 'blocks' }}, {{ dur(s.safe.behindSeconds) }}</dd>
          <dt><Icon name="users" />Rule</dt><dd>a quorum of the validators sealed it or a later block, twice <span class="faint">(source: {{ s.safe.source === 'node' ? 'the node\'s "safe" tag' : 'the explorer\'s index' }})</span></dd>
        </dl>
        <EmptyState v-else title="Safe block not reported" sub="The node did not return a safe block." />
      </section>

      <section class="card">
        <div class="card-h"><h2><Icon name="gitBranch" />Reorganisation history</h2><span class="sub">Recorded by this explorer since {{ when(s.measuredSince) }}</span></div>
        <div class="st-sum">
          <div><span>Last 24 hours</span><b>{{ s.reorgs.last24h.count }}</b><small v-if="s.reorgs.last24h.count">deepest {{ s.reorgs.last24h.deepest }} {{ s.reorgs.last24h.deepest === 1 ? 'block' : 'blocks' }}</small></div>
          <div><span>Last 7 days</span><b>{{ s.reorgs.last7d.count }}</b><small v-if="s.reorgs.last7d.count">deepest {{ s.reorgs.last7d.deepest }} {{ s.reorgs.last7d.deepest === 1 ? 'block' : 'blocks' }}</small></div>
          <div><span>Safe blocks undone</span><b :class="s.reorgs.all.safeReverted ? 't-bad' : 't-ok'">{{ s.reorgs.all.safeReverted }}</b><small>since {{ when(s.measuredSince) }}</small></div>
        </div>
        <div v-if="s.reorgs.recent.length" class="table-wrap rows two-l lab st-re">
          <table>
            <thead><tr><th>When</th><th class="r">Blocks replaced</th><th>Old head</th><th>Common block</th><th>New branch starts</th><th>Safe block undone</th></tr></thead>
            <tbody>
              <tr v-for="r in reorgRows" :key="r.at + ':' + r.old_head">
                <td class="c-l">{{ when(r.at) }}</td>
                <td class="r c-r" data-l="Blocks replaced">{{ r.depth }}</td>
                <td class="c-w" data-l="Old head">#{{ group(r.old_head) }} <span class="mono faint">{{ short(r.old_hash, 10, 6) }}</span></td>
                <td class="c-w" data-l="Common block"><BlockLink :n="r.ancestor" /></td>
                <td class="c-w" data-l="New branch starts"><span class="mono">{{ r.new_hash ? short(r.new_hash, 10, 6) : '—' }}</span></td>
                <td class="c-w" data-l="Safe block undone"><span :class="['badge', r.safe_reverted ? 'b-bad' : 'b-ok']">{{ r.safe_reverted ? 'Yes' : 'No' }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <EmptyState v-else title="No reorganisations recorded" :sub="`None since ${when(s.measuredSince)}.`" />
        <button v-if="s.reorgs.recent.length > 8" class="st-more" type="button" :aria-expanded="everyReorg" @click="everyReorg = !everyReorg">{{ everyReorg ? 'Show the newest 8' : `Show all ${s.reorgs.recent.length}` }}</button>
        <p class="st-note faint">{{ s.notes.reorgs }}</p>
      </section>

      <section class="card">
        <div class="card-h"><h2><Icon name="globe" />RPC availability</h2><span class="sub">Public endpoints, probed every 60 seconds</span></div>
        <div class="table-wrap rows two-l lab st-rpc">
          <table>
            <thead><tr><th>Endpoint</th><th>Now</th><th class="r">Latency</th><th class="r">Block</th><th class="r">Last 24 hours</th><th class="r">Last 7 days</th><th>Last failure</th></tr></thead>
            <tbody>
              <tr v-for="r in s.rpc" :key="r.url">
                <td class="mono st-url c-l">{{ r.url }}</td>
                <td class="c-r"><span :class="['badge', stateBadge[r.state][0]]"><Icon :name="stateBadge[r.state][1]" />{{ stateBadge[r.state][2] }}</span><div v-if="r.error" class="faint st-err">{{ r.error }}</div></td>
                <td class="r c-w" data-l="Latency">{{ ms(r.latencyMs) }}</td>
                <td class="r c-w" data-l="Block">{{ r.head != null ? `#${group(r.head)}` : '—' }}<div v-if="r.behind" class="faint">{{ r.behind }} behind at that check</div></td>
                <td class="r c-w" data-l="Last 24 hours">{{ avail(r.day) }} <div class="faint">{{ group(r.day.ok) }} of {{ group(r.day.checks) }} checks</div></td>
                <td class="r c-w" data-l="Last 7 days">{{ avail(r.week) }} <div class="faint">{{ group(r.week.ok) }} of {{ group(r.week.checks) }} checks</div></td>
                <td class="c-w" data-l="Last failure">{{ r.lastFailure ? when(r.lastFailure.at) : 'none recorded' }}<div v-if="r.lastFailure" class="faint st-err">{{ r.lastFailure.error }}</div></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="st-note faint">{{ s.notes.rpc }} Availability counts only the checks shown; it starts when this explorer started probing.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.st-wrap { display: grid; gap: 20px; }
.st-upd { margin: 0; display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); }
.st-upd .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.st-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; }
.st-tile { padding: 16px 18px; display: grid; gap: 6px; align-content: start; min-width: 0; }
.st-k { color: var(--text-2); font-size: var(--fs-small); }
.st-v { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.st-v small { font-size: var(--fs-small); color: var(--text-3); font-weight: 500; }
.st-tile .badge, .st-tile .faint { justify-self: start; font-size: var(--fs-label); }
.st-note { margin: 0; padding: 12px 20px 16px; font-size: var(--fs-small); line-height: var(--lh-small); }
.st-url { word-break: break-all; }
.st-err { font-size: var(--fs-small); margin-top: 3px; }
.st-sum { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 1px; background: var(--border); border-bottom: 1px solid var(--border); }
.st-sum > div { background: var(--surface); padding: 14px 20px; display: grid; align-content: start; gap: 2px; }
.st-more { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 50px; border: 0; border-top: 1px solid var(--border); background: none; color: var(--text-2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s; }
.st-more:hover { color: var(--text); }
@media (min-width: 721px) and (max-width: 1100px) {
  .st-re tbody tr { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .st-rpc tbody tr { grid-template-columns: repeat(5, minmax(0, auto)); justify-content: space-between; }
  .st-rpc td:nth-child(1) { grid-column: 1 / 5; } .st-rpc td:nth-child(2) { align-items: flex-end !important; }
}
@media (max-width: 900px) { .st-rng { display: block; } }
@media (max-width: 720px) {
  .st-sum { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .st-sum > div:last-child { grid-column: 1 / -1; }
}
.st-sum span { color: var(--text-2); font-size: var(--fs-small); }
.st-sum b { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); font-variant-numeric: tabular-nums; }
.st-sum small { color: var(--text-3); font-size: var(--fs-small); }
</style>
