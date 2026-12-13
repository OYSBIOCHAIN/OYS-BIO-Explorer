<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import CopyBtn from '../components/CopyBtn.vue';
import { BlockLink } from '../components/Links.js';
import { PageHead, EmptyState, Loading, ErrorState, Tabs, Pager, Meter } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { onBlock, chainName } from '../lib/store.js';
import { avatarStyle, group, units, short } from '../lib/format.js';

const route = useRoute();
const router = useRouter();
const TABS = ['overview', 'uptime', 'voting', 'lifecycle'];
const tab = computed(() => (TABS.includes(route.query.tab) ? route.query.tab : 'overview'));
const WINDOWS = [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']];
const win = computed(() => (WINDOWS.some(([k]) => k === route.query.w) ? route.query.w : '24h'));
const setWin = (w) => router.replace({ query: { ...route.query, w } });

const { data: d, error, reload } = useLoad(() => api('/validators'));
const perf = ref(null);
const votes = ref(null);
async function loadPerf() {
  try {
    perf.value = await api(`/validators/performance?window=${win.value}`);
  } catch {
    perf.value = null;
  }
}
async function loadVotes() {
  try {
    votes.value = await api(`/validators/votes?page=${Math.max(1, Number(route.query.page) || 1)}`);
  } catch {
    votes.value = null;
  }
}
watch(win, loadPerf, { immediate: true });
watch(() => [tab.value, route.query.page], () => tab.value === 'voting' && loadVotes(), { immediate: true });
let last = 0;
onBeforeUnmount(onBlock(() => {
  if (Date.now() - last < 15000) return;
  last = Date.now();
  reload();
  loadPerf();
  if (tab.value === 'voting') loadVotes();
}));

const c = computed(() => (d.value && d.value.consensus) || {});
const fb = computed(() => (c.value.fallbackDelay ? c.value.period + c.value.fallbackDelay : null));
const tabItems = computed(() => [
  { key: 'overview', label: 'Performance' },
  { key: 'uptime', label: 'Uptime history' },
  { key: 'voting', label: 'Voting', count: d.value ? d.value.pending.length : null },
  { key: 'lifecycle', label: 'Onboarding & removal', count: d.value && d.value.pipeline ? d.value.pipeline.length : null },
]);
const perfOf = (a) => (perf.value ? perf.value.validators.find((v) => v.address === a) : null);
const nameOf = (a) => {
  const v = d.value && d.value.validators.find((x) => x.address === a);
  if (v && v.label) return v.label;
  const p = d.value && [...(d.value.pipeline || []), ...(d.value.former || [])].find((x) => x.address === a);
  return (p && p.name) || null;
};
const percent = (x, digits = 1) => (x == null ? '—' : (x * 100).toFixed(digits) + '%');
function dur(s) {
  if (s == null) return '—';
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} days`;
}
const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const uptimeTone = (u) => (u == null ? '' : u >= 0.999 ? 'b-ok' : u >= 0.95 ? 'b-warn' : 'b-bad');
const textTone = (u) => (u == null ? '' : u >= 0.999 ? 't-ok' : u >= 0.95 ? 't-warn' : 't-bad');

function cellClass(v) {
  if (v == null) return 'c-nodata';
  if (v === -2) return 'c-none';
  if (v < 0) return 'c-halt';
  if (v >= 0.999) return 'c-up';
  if (v > 0) return 'c-part';
  return 'c-down';
}
function cellTitle(i, v) {
  const p = perf.value;
  const a = p.start + i * p.cellSeconds;
  const b = Math.min(p.end, a + p.cellSeconds);
  const what = v == null ? 'no data' : v === -2 ? 'not a validator' : v < 0 ? 'chain produced no blocks' : `online ${(v * 100).toFixed(1)}%`;
  return `${when(a)} – ${when(b)}: ${what}`;
}
const axis = computed(() => {
  const p = perf.value;
  if (!p) return [];
  return [p.start, p.start + (p.end - p.start) / 2, p.end].map(when);
});
const offlineRows = computed(() => {
  if (!perf.value) return [];
  return perf.value.validators
    .flatMap((v) => v.offline.map((o) => ({ ...o, address: v.address })))
    .sort((a, b) => b.from - a.from)
    .slice(0, 50);
});
// the cards in the order of their names (Validator 1, 2, 3), not of their addresses
const cards = computed(() => (d.value ? [...d.value.validators].sort((a, b) => String(a.label || '~').localeCompare(String(b.label || '~'), undefined, { numeric: true })) : []));
const notVoted = (p) => (d.value ? d.value.validators.map((v) => v.address).filter((a) => !p.voters.includes(a)) : []);
const statusLabel = { candidate: 'Candidate', removing: 'Being removed', removed: 'Removed', active: 'Active', replaced: 'Key replaced', withdrawn: 'Withdrawn' };
const isoDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Validators']" title="Validators" :sub="`${chainName()} uses Proof of Authority (Clique). Only the validators below can seal blocks; adding or removing one needs votes from more than half of them.`" />
    <div class="wrap desk">
      <div v-if="c.mode === 'fallback'" class="notice warn">
        <b>Fallback mode: {{ c.active }} of {{ c.validators }} validators online.</b>
        <p style="margin:6px 0 0">Normal sealing needs {{ c.required }}. The chain keeps running because a validator that sealed recently may seal again once no block has arrived for {{ fb ?? '?' }} seconds, so blocks are slower. Blocks sealed now stay <b>not safe</b> until {{ c.safeQuorum ?? c.required }} validators are back.</p>
      </div>
      <div v-else class="callout">
        <Icon name="info" />
        <div>
          <b>{{ c.active ?? d.validators.length }} of {{ d.validators.length }} validator{{ d.validators.length === 1 ? '' : 's' }} online.</b>
          Each validator may seal one block in every {{ c.required ?? 1 }} in a row, so {{ c.required ?? 1 }} must be online for the normal {{ c.period ?? 3 }} s block time.
          {{ fb ? ` If fewer are online, the chain keeps going in fallback mode (a block about every ${fb} s) instead of stopping.` : ' If fewer are online, the chain stops until they return.' }}
          <template v-if="c.safeQuorum"> A block becomes safe once {{ c.safeQuorum }} of {{ d.validators.length }} validators have sealed on top of it, twice{{ d.validators.length >= 4 ? ', so one faulty validator cannot make two conflicting blocks safe' : '' }}.</template>
        </div>
      </div>

      <section class="card">
        <Tabs :items="tabItems" :active="tab" />

        <div v-if="tab === 'overview' || tab === 'uptime'" class="vtool">
          <span class="faint">Window</span>
          <div class="seg" role="group" aria-label="Time window">
            <button v-for="[k, l] in WINDOWS" :key="k" type="button" :class="{ on: win === k }" @click="setWin(k)">{{ l }}</button>
          </div>
          <span v-if="perf" class="faint">{{ group(perf.blocks) }} blocks</span>
        </div>

        <div v-if="tab === 'overview'" class="vbody">
          <div v-if="d.validators.length" class="vgrid">
            <article v-for="v in cards" :key="v.address" class="vcard inset">
              <div class="top">
                <span class="av lg" aria-hidden="true" :style="avatarStyle(v.address)" />
                <div style="min-width:0">
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                    <b style="font-family:var(--display);font-size:16px">{{ v.label || 'Validator' }}</b>
                    <span v-if="v.active" class="badge b-ok"><Icon name="check" />Online</span>
                    <span v-else class="badge b-bad"><Icon name="x" />Offline</span>
                  </div>
                  <div class="idline" style="margin-top:4px"><RouterLink class="mono" :to="`/address/${v.address}`">{{ short(v.address, 12, 8) }}</RouterLink><CopyBtn :text="v.address" /></div>
                  <div v-if="v.operator || v.location" class="faint" style="font-size:12.5px;margin-top:2px">{{ [v.operator, v.location].filter(Boolean).join(' · ') }}</div>
                </div>
              </div>
              <div class="metrics">
                <div><span>Uptime</span><b :class="textTone(perfOf(v.address)?.uptime)">{{ percent(perfOf(v.address)?.uptime, 2) }}</b></div>
                <div><span>Sealed</span><b>{{ perfOf(v.address) ? group(perfOf(v.address).sealed) : '—' }}</b></div>
                <div><span>Share</span><b>{{ percent(perfOf(v.address)?.share) }}</b></div>
                <div><span>Own turns</span><b>{{ percent(perfOf(v.address)?.fillRate) }}</b></div>
                <div><span>Fallback</span><b>{{ perfOf(v.address) ? group(perfOf(v.address).fallbackSealed) : '—' }}</b></div>
                <div><span>Last seen</span><b><Ago v-if="v.lastSeen" :ts="v.lastSeen" /><template v-else>never</template></b></div>
              </div>
              <div v-if="perfOf(v.address)" class="strip" :aria-label="`Uptime over ${win}`">
                <i v-for="(x, i) in perfOf(v.address).cells" :key="i" :class="cellClass(x)" :title="cellTitle(i, x)" />
              </div>
            </article>
          </div>
          <EmptyState v-else title="No validators reported" sub="The RPC node does not expose the clique API." />

          <div v-if="perf && perf.validators.length" class="table-wrap" style="margin-top:22px">
            <table>
              <thead>
                <tr><th>Validator</th><th class="r">Uptime</th><th class="r">Sealed</th><th class="r">Share</th><th class="r">Own turns filled</th><th class="r">Missed turns</th><th class="r">Fallback</th><th class="r">Offline</th></tr>
              </thead>
              <tbody>
                <tr v-for="v in perf.validators" :key="v.address">
                  <td><Addr :address="v.address" /> <span v-if="!v.current" class="badge">No longer a validator</span></td>
                  <td class="r"><span :class="['badge', uptimeTone(v.uptime)]">{{ percent(v.uptime, 2) }}</span></td>
                  <td class="r">{{ group(v.sealed) }}</td>
                  <td class="r">{{ percent(v.share) }}</td>
                  <td class="r">{{ percent(v.fillRate) }} <span class="faint">of {{ group(v.slots) }}</span></td>
                  <td class="r">{{ group(v.missedSlots) }}</td>
                  <td class="r">{{ group(v.fallbackSealed) }}</td>
                  <td class="r">{{ dur(v.offlineSeconds) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="faint vnote">
            <b>Uptime</b>: share of the window the validator was in the set and sealing; it counts as offline after
            {{ Math.max(60, (d.validators.length || 3) * (c.period || 3) * 4) }} s without a block of its own while the others kept sealing.
            <b>Own turns filled</b>: blocks in its turn that it sealed itself, leaving out turns it had to skip because it sealed one of the blocks just before.
            <b>Fallback</b>: blocks sealed after the {{ fb ?? '—' }} s fallback pause.
          </p>
        </div>

        <div v-if="tab === 'uptime'" class="vbody">
          <div v-if="perf" class="heat">
            <div v-for="v in perf.validators" :key="v.address" class="hrow">
              <div class="hlabel">
                <span class="av" aria-hidden="true" :style="avatarStyle(v.address)" />
                <div style="min-width:0">
                  <RouterLink :to="`/address/${v.address}`"><b>{{ nameOf(v.address) || short(v.address, 8, 6) }}</b></RouterLink>
                  <div class="faint mono" style="font-size:11.5px">{{ percent(v.uptime, 2) }} uptime</div>
                </div>
              </div>
              <div class="hcells">
                <i v-for="(x, i) in v.cells" :key="i" :class="cellClass(x)" :title="cellTitle(i, x)" />
              </div>
            </div>
            <div class="hrow haxis"><div class="hlabel" /><div class="hticks"><span v-for="(t, i) in axis" :key="i">{{ t }}</span></div></div>
            <div class="hlegend">
              <span><i class="c-up" />Online</span><span><i class="c-part" />Partly offline</span><span><i class="c-down" />Offline</span>
              <span><i class="c-halt" />Chain produced no blocks</span><span><i class="c-none" />Not a validator</span><span><i class="c-nodata" />No data</span>
              <span class="faint">Each cell is {{ dur(perf.cellSeconds) }}; hover a cell for the exact time.</span>
            </div>
          </div>
          <Loading v-else />

          <h3 class="vh3">Offline periods</h3>
          <div v-if="offlineRows.length" class="table-wrap">
            <table>
              <thead><tr><th>Validator</th><th>From</th><th>Until</th><th class="r">Duration</th><th class="r">Blocks sealed by others</th></tr></thead>
              <tbody>
                <tr v-for="o in offlineRows" :key="o.address + o.from">
                  <td><Addr :address="o.address" /></td>
                  <td class="muted">{{ when(o.from) }}</td>
                  <td><span v-if="o.ongoing" class="badge b-bad">Still offline</span><span v-else class="muted">{{ when(o.to) }}</span></td>
                  <td class="r">{{ dur(o.to - o.from) }}</td>
                  <td class="r">{{ group(o.blocksMissed) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">No validator was offline in this window.</p>
        </div>

        <div v-if="tab === 'voting'" class="vbody">
          <div class="callout">
            <Icon name="info" />
            <div>
              Validators vote by sealing blocks: each block a validator seals carries one of its open proposals.
              A proposal passes with votes from more than half of the validators ({{ c.required ?? '—' }} of {{ d.validators.length }} now).
              <span v-if="d.epoch">Open votes are cleared at the next checkpoint, block <b><BlockLink :n="d.epoch.nextCheckpoint" /></b>,
                in {{ group(d.epoch.blocksLeft) }} blocks (about {{ dur(d.epoch.etaSeconds) }}).</span>
            </div>
          </div>

          <h3 class="vh3">Open proposals</h3>
          <div v-if="d.pending.length" class="vgrid">
            <article v-for="p in d.pending" :key="p.address" class="vcard inset">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span v-if="p.authorize" class="badge b-ok">Add validator</span><span v-else class="badge b-bad">Remove validator</span>
                <b>{{ nameOf(p.address) || 'Address' }}</b>
              </div>
              <div class="idline" style="margin-top:6px"><Addr :address="p.address" /></div>
              <div style="display:flex;align-items:center;gap:10px;margin-top:12px">
                <Meter :value="(p.votes / p.needed) * 100" width="160px" />
                <b>{{ p.votes }}</b><span class="faint">of {{ p.needed }} votes</span>
              </div>
              <div class="faint" style="margin-top:10px;font-size:12.5px">Voted: <span v-for="a in p.voters" :key="a" style="margin-right:6px">{{ nameOf(a) || short(a, 8, 4) }}</span><template v-if="!p.voters.length">nobody yet</template></div>
              <div class="faint" style="font-size:12.5px">Not yet: <span v-for="a in notVoted(p)" :key="a" style="margin-right:6px">{{ nameOf(a) || short(a, 8, 4) }}</span></div>
            </article>
          </div>
          <p v-else class="faint vnote">No open proposals.</p>

          <h3 class="vh3">Changes to the validator set</h3>
          <div v-if="votes && votes.changes.length" class="table-wrap">
            <table>
              <thead><tr><th>Block</th><th>When</th><th>Change</th><th class="r">Validators after</th></tr></thead>
              <tbody>
                <tr v-for="ch in votes.changes" :key="ch.block">
                  <td><BlockLink :n="ch.block" /></td>
                  <td class="muted">{{ when(ch.timestamp) }}</td>
                  <td>
                    <div v-for="a in ch.added" :key="'a' + a.address"><span class="badge b-ok">Added</span> <Addr :address="a.address" /></div>
                    <div v-for="a in ch.removed" :key="'r' + a.address"><span class="badge b-bad">Removed</span> <Addr :address="a.address" /></div>
                  </td>
                  <td class="r">{{ ch.validators }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">The validator set has not changed since genesis.</p>

          <h3 class="vh3">Vote history</h3>
          <div v-if="votes && votes.votes.length" class="table-wrap">
            <table>
              <thead><tr><th>Block</th><th>When</th><th>Voter</th><th>Proposal</th><th>Address</th></tr></thead>
              <tbody>
                <tr v-for="v in votes.votes" :key="v.block">
                  <td><BlockLink :n="v.block" /></td>
                  <td class="muted"><Ago :ts="v.timestamp" /></td>
                  <td><Addr :address="v.voter" /></td>
                  <td><span v-if="v.authorize" class="badge b-ok">Add</span><span v-else class="badge b-bad">Remove</span></td>
                  <td><Addr :address="v.address" /></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">No votes have been cast yet.</p>
          <Pager v-if="votes" :total="votes.total" :size="votes.pageSize" :page="votes.page" />
        </div>

        <div v-if="tab === 'lifecycle'" class="vbody">
          <h3 class="vh3" style="margin-top:0">In progress</h3>
          <div v-if="d.pipeline && d.pipeline.length" class="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Address</th><th>Status</th><th class="r">Votes</th><th>Last block</th></tr></thead>
              <tbody>
                <tr v-for="p in d.pipeline" :key="p.address">
                  <td><b>{{ p.name || '—' }}</b><div v-if="p.operator" class="faint" style="font-size:12px">{{ p.operator }}</div></td>
                  <td><Addr :address="p.address" /></td>
                  <td>
                    <span :class="['badge', p.status === 'removed' ? 'b-bad' : p.status === 'candidate' ? 'b-warn' : '']">{{ statusLabel[p.status] || p.status }}</span>
                    <div v-if="p.reason" class="faint" style="font-size:12px;margin-top:2px">{{ p.reason }}</div>
                  </td>
                  <td class="r"><template v-if="p.status !== 'removed'">{{ p.votes }} <span class="faint">/ {{ p.needed }}</span></template><span v-else class="faint">—</span></td>
                  <td><BlockLink v-if="p.lastBlock" :n="p.lastBlock" /><span v-else class="faint">none</span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">No validator is being added or removed.</p>

          <template v-if="d.former && d.former.length">
            <h3 class="vh3">Former validators and withdrawn candidates</h3>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Name</th><th>Address</th><th>Status</th><th>Left</th><th>Last block</th></tr></thead>
                <tbody>
                  <tr v-for="p in d.former" :key="p.address">
                    <td><b>{{ p.name || '—' }}</b><div v-if="p.operator" class="faint" style="font-size:12px">{{ p.operator }}</div></td>
                    <td><Addr :address="p.address" /></td>
                    <td>
                      <span :class="['badge', p.status === 'withdrawn' ? '' : 'b-bad']">{{ statusLabel[p.status] || p.status }}</span>
                      <div v-if="p.replacedBy" class="faint" style="font-size:12px;margin-top:4px;display:flex;align-items:center;gap:6px">by <Addr :address="p.replacedBy" /></div>
                      <div v-if="p.reason" class="faint" style="font-size:12px;margin-top:2px">{{ p.reason }}</div>
                    </td>
                    <td class="muted"><template v-if="p.removedBlock"><BlockLink :n="p.removedBlock" /><div class="faint" style="font-size:12px">{{ isoDate(p.removed) }}</div></template><span v-else class="faint">—</span></td>
                    <td><BlockLink v-if="p.lastBlock" :n="p.lastBlock" /><span v-else class="faint">none</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>

          <div class="steps">
            <article class="vcard inset">
              <h3><Icon name="users" />Onboarding</h3>
              <ol>
                <li>The new operator creates the key on its own server and syncs a node: <code>./oysbio-node.sh init --validator</code>, then <code>start</code>.</li>
                <li>OysBio checks the operator (agreement, identity) and that the node is connected and in sync.</li>
                <li>OysBio records the candidate and votes: <code>linux/validator.sh onboard 0x… "Name"</code>.</li>
                <li>The other validators vote on their servers; it passes with more than half of the votes.</li>
                <li>The new validator seals its first block. It appears above and on Performance.</li>
              </ol>
            </article>
            <article class="vcard inset">
              <h3><Icon name="x" />Removal</h3>
              <ol>
                <li>A validator leaves, its key is lost, or its server is compromised.</li>
                <li>Each remaining validator votes it out: <code>linux/validator.sh remove 0x… "reason"</code>.</li>
                <li>Once more than half voted, it can no longer seal. A compromised validator is also cut off at the firewall and from static peers.</li>
              </ol>
            </article>
            <article class="vcard inset">
              <h3><Icon name="shield" />Recovery</h3>
              <ol>
                <li><b>Server down, key safe:</b> start the node again, or restore the keystore backup on a new server. No vote is needed; it seals again once in sync.</li>
                <li><b>Key lost or stolen:</b> vote the old address out first, then onboard a new key: <code>linux/validator.sh replace 0xOLD 0xNEW "Name"</code>.</li>
                <li>Check it with <code>linux/validator.sh recover 0x…</code>: it diagnoses the node and waits until the validator seals a new block that the others build on. The monitor's <code>validator_offline</code> alert then resolves.</li>
              </ol>
            </article>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.vtool { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 20px 0; }
.vbody { padding: 18px 20px 22px; min-width: 0; }
.vcard.inset { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.vnote { font-size: 12.5px; margin: 14px 0 0; max-width: 80ch; line-height: 1.55; }
.vh3 { font: 600 14px/1.3 var(--display); margin: 26px 0 12px; }
.t-ok { color: var(--ok); }
.t-warn { color: var(--warn); }
.t-bad { color: var(--bad); }
.strip { display: flex; gap: 1px; margin-top: 14px; height: 10px; border-radius: 3px; overflow: hidden; }
.strip i, .hcells i, .hlegend i { flex: 1 1 0; min-width: 1px; display: block; }
.c-up { background: var(--ok); }
.c-part { background: var(--warn); }
.c-down { background: var(--bad); }
.c-halt { background: repeating-linear-gradient(45deg, var(--chart-ref) 0 2px, transparent 2px 5px); }
.c-none { background: var(--surface-2); }
.c-nodata { background: transparent; box-shadow: inset 0 0 0 1px var(--border); }
.heat { display: grid; gap: 8px; }
.hrow { display: grid; grid-template-columns: minmax(150px, 220px) minmax(0, 1fr); gap: 12px; align-items: center; }
.hlabel { display: flex; align-items: center; gap: 10px; min-width: 0; }
.hcells { display: flex; gap: 2px; height: 22px; min-width: 0; }
.hcells i { border-radius: 2px; }
.haxis .hticks { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-3); gap: 8px; }
.hlegend { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; font-size: 12px; color: var(--text-2); align-items: center; }
.hlegend span { display: inline-flex; align-items: center; gap: 6px; }
.hlegend i { width: 14px; height: 10px; flex: none; border-radius: 2px; }
.steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 16px; margin-top: 26px; }
.steps h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font: 600 15px/1.3 var(--display); }
.steps ol { margin: 0; padding-left: 20px; display: grid; gap: 8px; font-size: 13.5px; color: var(--text-2); line-height: 1.5; }
.steps code { font-size: 12px; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .hrow { grid-template-columns: 1fr; gap: 4px; }
  .haxis .hlabel { display: none; }
}
</style>
