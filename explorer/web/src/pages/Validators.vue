<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import Ago from '../components/Ago.vue';
import { BlockLink } from '../components/Links.js';
import { PageHead, EmptyState, Loading, ErrorState, Tabs, Pager, Meter } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { onBlock, chainName } from '../lib/store.js';
import { group } from '../lib/format.js';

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
const perfFailed = ref(false);
const votesFailed = ref(false);
// what stands in place of a list that is not there: "none" only when the answer says so
const none = (got, failed, text) => (got ? text : failed ? 'This could not be read just now. The page tries again by itself.' : 'Loading…');
async function loadPerf() {
  const w = win.value;
  try {
    const got = await api(`/validators/performance?window=${w}`);
    if (win.value !== w) return; // a late answer for the window before
    perf.value = got;
    perfFailed.value = false;
  } catch {
    if (win.value !== w) return;
    perf.value = null;
    perfFailed.value = true;
  }
}
async function loadVotes() {
  const page = route.query.page;
  try {
    const got = await api(`/validators/votes?page=${Math.max(1, Number(page) || 1)}`);
    if (route.query.page !== page) return;
    votes.value = got;
    votesFailed.value = false;
  } catch {
    if (route.query.page !== page) return;
    votes.value = null;
    votesFailed.value = true;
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
// All validators together: this page does not count or number them. Every value is the sum, or the worst one, so a validator that
// is offline shows. The explorer reads the set from its own node (the public RPC has no clique_*).
const all = computed(() => {
  const p = perf.value;
  if (!p || !p.validators.length) return null;
  const now = p.validators.filter((v) => v.current), sum = (k) => p.validators.reduce((a, v) => a + (v[k] || 0), 0), slots = sum('slots');
  const uptimes = now.map((v) => v.uptime).filter((u) => u != null);
  const worst = (i) => { // of those that were validators then: no blocks at all, else the lowest share of the time online
    const c = p.validators.map((v) => v.cells[i]).filter((x) => x != null && x !== -2);
    return !c.length ? null : c.some((x) => x < 0) ? -1 : Math.min(...c);
  };
  return { uptime: uptimes.length ? Math.min(...uptimes) : null, fillRate: slots ? sum('inturnSealed') / slots : null, slots, missed: sum('missedSlots'), fallback: sum('fallbackSealed'), offline: sum('offlineSeconds'), cells: p.validators[0].cells.map((_, i) => worst(i)) };
});
const lastSeen = computed(() => (d.value ? Math.max(0, ...d.value.validators.map((v) => v.lastSeen || 0)) : 0));
const known = computed(() => !!d.value && d.value.validators.length > 0); // else the node did not name them
const online = computed(() => !d.value || (c.value.active ?? d.value.validators.length) >= d.value.validators.length);
// Public pages never show validator numbers: "Validator 4" from the API becomes "Validator".
const unnumbered = (s) => (s ? String(s).replace(/^Validator \d+$/, 'Validator') : s);
const nameOf = (a) => {
  const v = d.value && d.value.validators.find((x) => x.address === a);
  if (v && v.label) return unnumbered(v.label);
  const p = d.value && [...(d.value.pipeline || []), ...(d.value.former || [])].find((x) => x.address === a);
  return unnumbered(p && p.name) || null;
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
  const what = v == null ? 'no data' : v === -2 ? 'not a validator' : v < 0 ? 'chain produced no blocks' : v >= 0.999 ? 'every validator online' : `a validator was online ${(v * 100).toFixed(1)}% of the time`;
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
const statusLabel = { candidate: 'Candidate', removing: 'Being removed', removed: 'Removed', active: 'Active', replaced: 'Key replaced', withdrawn: 'Withdrawn' };
const isoDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!d" />
  <div v-else>
    <PageHead :crumbs="['Validators']" title="Validators" :sub="`${chainName()} uses Proof of Authority (Clique). Only authorised validators can seal blocks; adding or removing one needs votes from more than half of them.`" />
    <div class="wrap desk">
      <div v-if="c.mode === 'fallback'" class="notice warn">
        <b>Fallback mode: too few validators are online for the normal pace.</b>
        <p style="margin:6px 0 0">The chain keeps running because a validator that sealed recently may seal again once no block has arrived for {{ fb ?? '?' }} seconds, so blocks are slower. Blocks sealed now stay <b>not safe</b> until more than half of the validators seal again.</p>
      </div>
      <div v-else class="callout">
        <Icon name="info" />
        <div>
          <b>{{ !known ? 'The node did not report the validators just now.' : online ? 'Every validator is online.' : 'A validator is offline.' }}</b>
          <p class="vap"><a href="https://oys.bio/validator-application">How to become a validator</a><a href="https://docs.oys.bio/run-a-node">Run a node</a></p>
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
          <article v-if="all" class="vcard inset sum">
          <div class="metrics">
            <div><span>Lowest uptime</span><b :class="textTone(all.uptime)">{{ percent(all.uptime, 2) }}</b></div>
            <div><span>Own turns filled</span><b>{{ percent(all.fillRate, 2) }}</b></div>
            <div><span>Missed turns</span><b>{{ group(all.missed) }}</b></div>
            <div><span>Fallback blocks</span><b>{{ group(all.fallback) }}</b></div>
            <div><span>Time offline</span><b>{{ dur(all.offline) }}</b></div>
            <div><span>Last block</span><b><Ago v-if="lastSeen" :ts="lastSeen" /><template v-else>—</template></b></div>
          </div>
          <div class="strip tall" :aria-label="`Uptime over ${win}`">
            <i v-for="(x, i) in all.cells" :key="i" :class="cellClass(x)" :title="cellTitle(i, x)" />
          </div>
          </article>
          <EmptyState v-else-if="!d.validators.length" title="No validators reported" sub="The node behind the explorer did not report the validator set." />
          <h3 class="vh3">What the figures mean</h3>
          <dl class="vdefs">
            <div><dt>Lowest uptime</dt><dd>Of all validators the one with the lowest share of the window online; a validator counts as offline after {{ Math.max(60, (d.validators.length || 3) * (c.period || 3) * 4) }} s without a block of its own while the others kept sealing.</dd></div>
            <div><dt>Own turns filled</dt><dd>Blocks sealed by the validator whose turn it was, leaving out turns it had to skip because it sealed one of the blocks just before.</dd></div>
            <div><dt>Fallback blocks</dt><dd>Sealed after the {{ fb ?? '—' }} s fallback pause.</dd></div>
            <div><dt>Time offline</dt><dd>Of all validators together.</dd></div>
          </dl>
          <h3 class="vh3">How blocks are sealed</h3>
          <dl class="vfacts">
            <div><dt>Normal pace</dt><dd>Validators take turns, one block every {{ c.period ?? 3 }} seconds.</dd></div>
            <div><dt>Too few online</dt><dd>{{ fb ? `The chain keeps going in fallback mode (a block about every ${fb} s) instead of stopping.` : 'The chain stops until they return.' }}</dd></div>
            <div v-if="c.safeQuorum"><dt>Final</dt><dd>A block becomes safe, so final, once a quorum of the validators has sealed on top of it, twice. While a validator is offline that pauses for about two minutes and then goes on with the others, as long as they are more than half.</dd></div>
          </dl>
          <p class="faint vnote">The set of validators is part of the chain: every block header names the validator that sealed it.</p>
        </div>

        <div v-if="tab === 'uptime'" class="vbody">
          <div v-if="all" class="heat">
            <div class="hrow">
              <div class="hlabel"><div style="min-width:0"><b>All validators</b><div class="faint mono" style="font-size:var(--fs-label)">{{ percent(all.uptime, 2) }} lowest uptime</div></div></div>
              <div class="hcells">
                <i v-for="(x, i) in all.cells" :key="i" :class="cellClass(x)" :title="cellTitle(i, x)" />
              </div>
            </div>
            <div class="hrow haxis"><div class="hlabel" /><div class="hticks"><span v-for="(t, i) in axis" :key="i">{{ t }}</span></div></div>
            <div class="hlegend">
              <span><i class="c-up" />Every validator online</span><span><i class="c-part" />One partly offline</span><span><i class="c-down" />One offline</span>
              <span><i class="c-halt" />Chain produced no blocks</span><span><i class="c-nodata" />No data</span>
              <span class="faint">Each cell is {{ dur(perf.cellSeconds) }}; hover a cell for the exact time.</span>
            </div>
          </div>
          <p v-else-if="perfFailed" class="faint vnote">{{ none(null, true, '') }}</p>
          <Loading v-else />

          <h3 class="vh3">Offline periods</h3>
          <div v-if="offlineRows.length" class="table-wrap rows">
            <table>
              <thead><tr><th>From</th><th>Until</th><th class="r">Duration</th><th class="r">Blocks sealed by others</th></tr></thead>
              <tbody>
                <tr v-for="o in offlineRows" :key="o.address + o.from">
                  <td class="muted c-w" data-l="From">{{ when(o.from) }}</td>
                  <td class="c-w" data-l="Until"><span v-if="o.ongoing" class="badge b-bad">Still offline</span><span v-else class="muted">{{ when(o.to) }}</span></td>
                  <td class="r c-w" data-l="Duration">{{ dur(o.to - o.from) }}</td>
                  <td class="r c-w" data-l="Blocks sealed by others">{{ group(o.blocksMissed) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">{{ none(perf, perfFailed, 'No validator was offline in this window.') }}</p>
        </div>

        <div v-if="tab === 'voting'" class="vbody">
          <div class="callout">
            <Icon name="info" />
            <div>
              Validators vote by sealing blocks: each block a validator seals carries one of its open proposals.
              A proposal passes with votes from more than half of the validators.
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
                <b>{{ Math.round((p.votes / p.needed) * 100) }}%</b><span class="faint">of the votes it needs</span>
              </div>
            </article>
          </div>
          <p v-else class="faint vnote">No open proposals.</p>

          <h3 class="vh3">Changes to the validator set</h3>
          <div v-if="votes && votes.changes.length" class="table-wrap rows">
            <table>
              <thead><tr><th>Block</th><th>When</th><th>Change</th></tr></thead>
              <tbody>
                <tr v-for="ch in votes.changes" :key="ch.block">
                  <td class="c-n" data-l="Block"><BlockLink :n="ch.block" /></td>
                  <td class="muted c-r">{{ when(ch.timestamp) }}</td>
                  <td class="c-w">
                    <div v-for="a in ch.added" :key="'a' + a.address"><span class="badge b-ok">Added</span> <Addr :address="a.address" /></div>
                    <div v-for="a in ch.removed" :key="'r' + a.address"><span class="badge b-bad">Removed</span> <Addr :address="a.address" /></div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">{{ none(votes, votesFailed, 'The validator set has not changed since genesis.') }}</p>

          <h3 class="vh3">Vote history</h3>
          <div v-if="votes && votes.votes.length" class="table-wrap rows">
            <table>
              <thead><tr><th>Block</th><th>When</th><th>Voter</th><th>Proposal</th><th>Address</th></tr></thead>
              <tbody>
                <tr v-for="v in votes.votes" :key="v.block">
                  <td class="c-l" data-l="Block"><BlockLink :n="v.block" /></td>
                  <td class="muted c-r"><Ago :ts="v.timestamp" /></td>
                  <td class="c-l" data-l="Voter"><Addr :address="v.voter" /></td>
                  <td class="c-r"><span v-if="v.authorize" class="badge b-ok">Add</span><span v-else class="badge b-bad">Remove</span></td>
                  <td class="c-w" data-l="Address"><Addr :address="v.address" /></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">{{ none(votes, votesFailed, 'No votes have been cast yet.') }}</p>
          <Pager v-if="votes" :total="votes.total" :size="votes.pageSize" :page="votes.page" />
        </div>

        <div v-if="tab === 'lifecycle'" class="vbody">
          <h3 class="vh3" style="margin-top:0">In progress</h3>
          <div v-if="d.pipeline && d.pipeline.length" class="table-wrap rows">
            <table>
              <thead><tr><th>Name</th><th>Address</th><th>Status</th><th class="r">Votes</th><th>Last block</th></tr></thead>
              <tbody>
                <tr v-for="p in d.pipeline" :key="p.address">
                  <td class="c-w"><b>{{ unnumbered(p.name) || '—' }}</b><div v-if="p.operator" class="faint" style="font-size:var(--fs-label)">{{ p.operator }}</div></td>
                  <td class="c-w" data-l="Address"><Addr :address="p.address" /></td>
                  <td class="c-w" data-l="Status">
                    <span :class="['badge', p.status === 'removed' ? 'b-bad' : p.status === 'candidate' ? 'b-warn' : '']">{{ statusLabel[p.status] || p.status }}</span>
                    <div v-if="p.reason" class="faint" style="font-size:var(--fs-label);margin-top:2px">{{ p.reason }}</div>
                  </td>
                  <td class="r c-l" data-l="Votes"><template v-if="p.status !== 'removed'">{{ Math.round((p.votes / p.needed) * 100) }}%</template><span v-else class="faint">—</span></td>
                  <td class="c-w" data-l="Last block"><BlockLink v-if="p.lastBlock" :n="p.lastBlock" /><span v-else class="faint">none</span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="faint vnote">No validator is being added or removed.</p>

          <template v-if="d.former && d.former.length">
            <h3 class="vh3">Former validators and withdrawn candidates</h3>
            <div class="table-wrap rows">
              <table>
                <thead><tr><th>Name</th><th>Address</th><th>Status</th><th>Left</th><th>Last block</th></tr></thead>
                <tbody>
                  <tr v-for="p in d.former" :key="p.address">
                    <td class="c-w"><b>{{ unnumbered(p.name) || '—' }}</b><div v-if="p.operator" class="faint" style="font-size:var(--fs-label)">{{ p.operator }}</div></td>
                    <td class="c-w" data-l="Address"><Addr :address="p.address" /></td>
                    <td class="c-w" data-l="Status">
                      <span :class="['badge', p.status === 'withdrawn' ? '' : 'b-bad']">{{ statusLabel[p.status] || p.status }}</span>
                      <div v-if="p.replacedBy" class="faint" style="font-size:var(--fs-label);margin-top:4px;display:flex;align-items:center;gap:6px">by <Addr :address="p.replacedBy" /></div>
                      <div v-if="p.reason" class="faint" style="font-size:var(--fs-label);margin-top:2px">{{ p.reason }}</div>
                    </td>
                    <td class="muted c-w" data-l="Left"><template v-if="p.removedBlock"><BlockLink :n="p.removedBlock" /><div class="faint" style="font-size:var(--fs-label)">{{ isoDate(p.removed) }}</div></template><span v-else class="faint">—</span></td>
                    <td class="c-w" data-l="Last block"><BlockLink v-if="p.lastBlock" :n="p.lastBlock" /><span v-else class="faint">none</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>

          <div class="steps">
            <article class="vcard inset">
              <h3><Icon name="users" />Onboarding</h3>
              <ol>
                <li>The operator applies with the public form, <a href="https://oys.bio/validator-application">step by step</a>, and creates the keys on its own server: <code>./oysbio-node.sh init <span style="white-space:nowrap">--validator</span></code>.</li>
                <li>The public keys of the node come as a pull request, which an automatic check reads. The papers go to OysBio in private.</li>
                <li>The node runs on the Testnet for 30 days in a row. Then two people of OysBio must agree.</li>
                <li>A node release with the new public key goes out, and the validators vote on their servers; it passes with more than half of the votes.</li>
                <li>The new validator seals its first block and counts on Performance from then on.</li>
              </ol>
            </article>
            <article class="vcard inset">
              <h3><Icon name="x" />Removal</h3>
              <ol>
                <li>A validator leaves, its key is lost, or its server is compromised.</li>
                <li>Each remaining validator votes it out: <code>./oysbio-node.sh vote remove 0x…</code>.</li>
                <li>Once more than half voted, it can no longer seal. A compromised validator is also cut off at the firewall and from static peers.</li>
              </ol>
            </article>
            <article class="vcard inset">
              <h3><Icon name="shield" />Recovery</h3>
              <ol>
                <li><b>Server down, keys safe:</b> start the node again, or move the keystore, the seal key and the lock file to a new server once the old one is off for good. No vote is needed; it seals again once in sync.</li>
                <li><b>Key lost or stolen:</b> the validators vote the old address out first, then the new one in.</li>
                <li><code>./oysbio-node.sh info</code> shows when the node seals again. The whole guide: <a href="https://docs.oys.bio/validators">docs.oys.bio/validators</a>.</li>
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
.vnote { font-size: var(--fs-small); margin: 14px 0 0; max-width: 80ch; line-height: var(--lh-small); }
.vfacts, .vdefs { display: grid; gap: 14px 32px; margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); }
.vfacts { grid-template-columns: 1fr 1.2fr 2fr; }
.vdefs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.vfacts > div, .vdefs > div { padding-top: 12px; border-top: 1px solid var(--border); }
.vfacts dt, .vdefs dt { font-weight: 600; color: var(--text); }
.vfacts dd, .vdefs dd { margin: 2px 0 0; color: var(--text-2); }
@media (max-width: 860px) { .vfacts, .vdefs { grid-template-columns: minmax(0, 1fr); gap: 12px; } }
.vap { display: flex; flex-wrap: wrap; gap: 4px 22px; margin: 8px 0 0; font-size: var(--fs-small); }
.vap a { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; }
.vh3 { font: 600 var(--fs-small)/var(--lh-small) var(--display); margin: 26px 0 12px; }
.t-ok { color: var(--ok); }
.t-warn { color: var(--warn); }
.t-bad { color: var(--bad); }
@media (min-width: 900px) {
  .vcard.sum .metrics { grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .vcard.sum .metrics div:nth-child(n) { border-top: 0; }
}
.vcard.sum .metrics { margin-top: 0; border-top: 0; }
.strip.tall { height: 22px; gap: 2px; margin-top: 18px; }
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
.haxis .hticks { display: flex; justify-content: space-between; font-size: var(--fs-small); color: var(--text-3); gap: 8px; }
.hlegend { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; font-size: var(--fs-small); color: var(--text-2); align-items: center; }
.hlegend span { display: inline-flex; align-items: center; gap: 6px; }
.hlegend i { width: 14px; height: 10px; flex: none; border-radius: 2px; }
.steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 16px; margin-top: 26px; }
.steps h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font: 600 var(--fs-body)/var(--lh-body) var(--display); }
.steps ol { margin: 0; padding-left: 20px; display: grid; gap: 8px; font-size: var(--fs-small); color: var(--text-2); line-height: var(--lh-small); }
.steps code { font-size: var(--fs-mono); overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .hrow { grid-template-columns: 1fr; gap: 4px; }
  .haxis .hlabel { display: none; }
}
@media (max-width: 360px) { .vcard.sum .metrics span { font-family: var(--font); letter-spacing: 0; text-transform: none; } }
</style>
