<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { encodeFunctionData } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import { BlockLink, TxLink } from '../components/Links.js';
import { PageHead, Loading, ErrorState, EmptyState, Tabs, Pager } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { chainName, toast } from '../lib/store.js';
import { units, short, group } from '../lib/format.js';
import { wallet, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { NOT_SEEN, txOutcome } from '../lib/tx-outcome.js';
import { TIMELOCK_ABI, PAUSABLE_ABI, timeLeft, explainGovernanceError } from '../lib/governance-core.js';
import { splitOperations } from '../lib/monthly-payments.js';

const route = useRoute();
const FEW = 5; // calls of an operation that are shown before the button
const all = ref(new Set());
const g = ref(null);
const error = ref(null);
const updated = ref(null);
const tick = ref(Math.floor(Date.now() / 1000));
let timer = null;
let clock = null;
async function load() {
  try {
    g.value = await api('/governance');
    updated.value = Date.now();
    error.value = null;
  } catch (e) {
    if (!g.value) error.value = e.message;
  }
}
onMounted(() => {
  load();
  timer = setInterval(() => document.visibilityState === 'visible' && load(), 10000);
  clock = setInterval(() => (tick.value = Math.floor(Date.now() / 1000)), 1000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  clearInterval(clock);
});

const tab = computed(() => route.query.tab || 'proposals');
const parts = computed(() => splitOperations(g.value && g.value.operations, g.value && g.value.chainId));
const count = (status) => parts.value.proposals.filter((o) => o.status === status).length;
const SOON = 12; // payments shown before the button
const allPays = ref(false);
const openPays = computed(() => parts.value.payments.filter((o) => o.status === 'queued' || o.status === 'ready'));
const pastPays = computed(() => parts.value.payments.filter((o) => o.status === 'executed' || o.status === 'cancelled').reverse());
const pays = computed(() => { const l = [...openPays.value, ...pastPays.value]; return allPays.value ? l : l.slice(0, SOON); });
const day = (ts) => new Date(ts * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });
const coins = (wei) => units(wei, 18, 0);
const payBadge = { queued: ['', 'clock', 'Scheduled'], ready: ['b-ok', 'check', 'Due now'], executed: ['b-ok', 'badgeCheck', 'Paid'], cancelled: ['b-bad', 'x', 'Cancelled'] };
const tabs = computed(() => (g.value && g.value.available ? [
  { key: 'proposals', label: 'Proposals', count: parts.value.proposals.length },
  ...(parts.value.payments.length ? [{ key: 'payments', label: 'Monthly payments', count: parts.value.payments.length }] : []),
  { key: 'votes', label: 'Voting history', count: g.value.votes.length },
  { key: 'timelock', label: 'Timelock' },
  { key: 'pause', label: 'Emergency pause' },
  { key: 'treasury', label: 'Treasury' },
] : []));

const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const delayText = (s) => (s == null ? '—' : s % 3600 === 0 ? `${s / 3600} hours` : `${s} seconds`);
const oys = (wei) => units(wei, 18, 4);
const left = (o) => Math.max(0, o.readyAt - (g.value.now + (tick.value - Math.floor(updated.value / 1000))));
const statusBadge = {
  queued: ['b-warn', 'hourglass', 'Queued'],
  ready: ['b-ok', 'check', 'Ready to execute'],
  executed: ['b-ok', 'badgeCheck', 'Executed'],
  cancelled: ['b-bad', 'x', 'Cancelled'],
};
const shortAddrs = (t) => String(t || '').replace(/0x[0-9a-fA-F]{40}/g, (a) => short(a, 8, 6));
const ownerList = (s) => (s && s.owners ? s.owners : []);
const signerSet = (o) => new Set(((o.queuedBy && o.queuedBy.signers) || []).map((x) => x.owner));

const hasBefore = (o) => !!o.predecessor && !/^0x0+$/.test(o.predecessor);

const busy = ref('');
async function execute(o) {
  const me = wallet.account; // the account at the click
  busy.value = o.id;
  try {
    const one = o.calls.length === 1;
    const data = one
      ? encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'execute', args: [o.calls[0].target, BigInt(o.calls[0].value), o.calls[0].data, o.predecessor, o.salt] })
      : encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'executeBatch', args: [o.calls.map((c) => c.target), o.calls.map((c) => BigInt(c.value)), o.calls.map((c) => c.data), o.predecessor, o.salt] });
    const hash = await sendTransaction({ to: o.timelock, data, value: 0n, expect: me });
    toast('Execution sent; waiting for the block…');
    const r = await waitForReceipt(hash);
    const out = txOutcome(r);
    if (out === 'done') toast('Executed.');
    else toast(out === 'failed' ? 'The transaction failed on chain.' : NOT_SEEN, 'error');
    await load();
  } catch (e) {
    toast(explainGovernanceError(e) || walletError(e), 'error');
  } finally {
    busy.value = '';
  }
}

const th = ref(null);
const thPage = computed(() => Number(route.query.page) || 1);
async function loadTreasury() {
  try {
    th.value = await api(`/governance/treasury?page=${thPage.value}`);
  } catch {
    th.value = { rows: [], total: 0 };
  }
}
watch([tab, thPage], () => tab.value === 'treasury' && loadTreasury(), { immediate: true });
const pauseData = encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'pause' });
const treasuryTotal = computed(() => (g.value && g.value.available ? g.value.totals.treasury : '0'));
</script>

<template>
  <ErrorState v-if="error" :message="error" />
  <Loading v-else-if="!g" />
  <div v-else>
    <PageHead art="governance" :crumbs="['Governance']" title="Governance" :sub="`How funds and rules change on ${chainName()}: the company multisig queues every action in a public timelock before it can run. Read live from the chain.`" />
    <div class="wrap gv-wrap desk">
      <div v-if="!g.available" class="card"><div class="card-b gv-na">
        <Icon name="shield" />
        <div><h3>No governance contracts yet</h3><p>{{ g.reason }}</p></div>
      </div></div>

      <template v-else>
        <section class="gv-flow" aria-label="How a governance action runs">
          <div class="gv-step">
            <span class="gv-n">1</span>
            <div><b>Proposal</b><p>Owners of the governance Safe sign the action. It needs {{ g.safes.find((s) => s.role === 'governance')?.threshold ?? '—' }} of {{ ownerList(g.safes.find((s) => s.role === 'governance')).length || '—' }} signatures to be queued.</p></div>
          </div>
          <Icon name="arrowRight" class="gv-arrow" />
          <div class="gv-step">
            <span class="gv-n">2</span>
            <div><b>Timelock, {{ delayText(g.delaySeconds) }}</b><p>The action waits in public. The Safe or the guardian can cancel it; nobody can make it run sooner.</p></div>
          </div>
          <Icon name="arrowRight" class="gv-arrow" />
          <div class="gv-step">
            <span class="gv-n">3</span>
            <div><b>Execution</b><p>After the delay anyone can run it, exactly as it was queued. Every step is a transaction you can check.</p></div>
          </div>
        </section>

        <div class="gv-tiles">
          <section class="card gv-tile"><span class="gv-k">Queued</span><b class="gv-v">{{ count('queued') }}</b><span class="faint">waiting for the delay</span></section>
          <section class="card gv-tile"><span class="gv-k">Ready</span><b class="gv-v">{{ count('ready') }}</b><span class="faint">anyone can execute</span></section>
          <section class="card gv-tile"><span class="gv-k">Executed</span><b class="gv-v">{{ count('executed') }}</b><span class="faint">ran on chain</span></section>
          <section class="card gv-tile"><span class="gv-k">Cancelled</span><b class="gv-v">{{ count('cancelled') }}</b><span class="faint">stopped in the timelock</span></section>
          <section class="card gv-tile"><span class="gv-k">Treasury</span><b class="gv-v">{{ oys(treasuryTotal) }} <small>{{ g.symbol }}</small></b><span class="faint">in {{ g.treasury.length }} addresses</span></section>
          <section class="card gv-tile"><span class="gv-k">Paused contracts</span><b class="gv-v">{{ g.pausable.filter((p) => p.paused).length }} <small>of {{ g.pausable.length }}</small></b><span class="faint">emergency pause</span></section>
        </div>
        <p class="faint gv-upd" aria-live="polite"><span class="dot" />Block #{{ group(g.block) }} · updated {{ updated ? new Date(updated).toLocaleTimeString() : '—' }} · {{ g.model }}</p>

        <section class="card">
          <Tabs :items="tabs" :active="tab" />

          <div v-if="tab === 'proposals'" class="card-b gv-list">
            <div v-if="g.collecting.length" class="gv-collect">
              <h3>Collecting signatures</h3>
              <article v-for="p in g.collecting" :key="p.safeTxHash" class="gv-op">
                <div class="gv-op-h"><span class="badge"><Icon name="pen" />Signing</span><b>{{ p.note || p.text }}</b></div>
                <p v-if="p.note" class="faint">{{ p.text }}</p>
                <p class="faint">{{ p.safeLabel }} · nonce {{ p.nonce }} · {{ p.signers.length }} of {{ p.threshold }} signatures so far ·
                  <RouterLink :to="`/multisig/${p.safe}`">open in Multisig</RouterLink></p>
              </article>
            </div>
            <article v-for="o in parts.proposals" :key="o.id" class="gv-op" :class="o.status">
              <div class="gv-op-h">
                <span :class="['badge', statusBadge[o.status][0]]"><Icon :name="statusBadge[o.status][1]" />{{ statusBadge[o.status][2] }}</span>
                <b>{{ o.title || (o.calls.length > 1 ? `${o.calls.length} contract calls` : o.calls[0]?.text) }}</b>
              </div>
              <ul v-if="o.title || o.calls.length > 1" class="gv-calls">
                <li v-for="(c, i) in all.has(o.id) || o.calls.length <= FEW + 2 ? o.calls : o.calls.slice(0, FEW)" :key="i"><span v-if="o.calls.length > 1" class="mono faint gv-no">{{ i + 1 }}.</span><span>{{ c.text }}</span></li>
              </ul>
              <button v-if="o.calls.length > FEW + 2 && !all.has(o.id)" class="btn sm" type="button" data-test="gv-all" @click="all = new Set([...all, o.id])">Show all {{ o.calls.length }} calls</button>
              <p v-if="hasBefore(o)" class="faint">Runs only after operation <span class="mono">{{ short(o.predecessor, 12, 10) }}</span> has run.</p>
              <div class="gv-meta">
                <div><span>Queued</span><b>{{ when(o.scheduled.timestamp) }}</b><TxLink :hash="o.scheduled.tx" /></div>
                <div v-if="o.status === 'queued'"><span>Ready in</span><b class="t-warn">{{ timeLeft(left(o)) }}</b><small class="faint">{{ when(o.readyAt) }}</small></div>
                <div v-else-if="o.status === 'ready'"><span>Ready since</span><b>{{ when(o.readyAt) }}</b></div>
                <div v-if="o.executed"><span>Executed</span><b>{{ when(o.executed.timestamp) }}</b><TxLink :hash="o.executed.tx" /></div>
                <div v-if="o.cancelled"><span>Cancelled</span><b>{{ when(o.cancelled.timestamp) }}</b><small class="faint">{{ o.cancelledBy ? `by ${o.cancelledBy.safeLabel}` : '' }}</small><TxLink :hash="o.cancelled.tx" /></div>
                <div><span>Timelock</span><Addr :address="o.timelock" /></div>
              </div>
              <div v-if="o.queuedBy" class="gv-sigs">
                <span class="faint">Queued by {{ o.queuedBy.safeLabel }}: {{ o.queuedBy.signers.length }} signature{{ o.queuedBy.signers.length === 1 ? '' : 's' }} ({{ o.queuedBy.threshold }} required)</span>
                <span v-for="s in o.queuedBy.signers" :key="s.owner" class="gv-sig on"><Icon name="check" />{{ s.label || short(s.owner, 6, 4) }}</span>
                <template v-for="s in g.safes.filter((x) => x.address === o.queuedBy.safe)" :key="s.address">
                  <span v-for="ow in s.owners.filter((x) => !signerSet(o).has(x))" :key="ow" class="gv-sig"><Icon name="clock" />{{ short(ow, 6, 4) }}</span>
                </template>
              </div>
              <div v-if="o.status === 'ready'" class="gv-act">
                <button class="btn primary sm" type="button" :disabled="!!busy" @click="execute(o)"><Icon name="zap" />{{ busy === o.id ? 'Check your wallet…' : 'Execute' }}</button>
                <span class="faint">Anyone can execute; your wallet pays the network fee.</span>
              </div>
              <p class="mono faint gv-id">Operation {{ short(o.id, 12, 10) }}</p>
            </article>
            <EmptyState v-if="!parts.proposals.length && !g.collecting.length" title="No proposals yet" sub="Queued, executed and cancelled operations appear here." />
          </div>

          <div v-else-if="tab === 'payments'" class="card-b gv-list" data-test="gv-payments">
            <p class="gv-lead">These payments fill the reward contracts month by month. They are approved already and run by themselves on their date. None can run earlier; until then the Safe or the guardian can cancel one.</p>
            <div class="gv-pays">
              <section v-for="x in parts.groups" :key="x.name" class="gv-op">
                <h3>{{ x.name }}</h3>
                <b class="gv-v">{{ coins(x.total) }} <small>{{ g.symbol }}</small></b>
                <p class="faint">{{ x.paid }} of {{ x.count }} payments made<template v-if="x.next"> · next on {{ day(x.next.readyAt) }}</template></p>
                <Addr :address="x.target" />
              </section>
            </div>
            <div v-if="pays.length" class="table-wrap rows">
              <table>
                <thead><tr><th>Date</th><th>Amount</th><th>To</th><th>Status</th></tr></thead>
                <tbody>
                  <tr v-for="o in pays" :key="o.id">
                    <td class="c-l">{{ day(o.executed ? o.executed.timestamp : o.readyAt) }}</td>
                    <td class="c-r" :title="`${units(o.amount, 18, 18)} ${g.symbol}`">{{ coins(o.amount) }} {{ g.symbol }}</td>
                    <td class="c-l">{{ o.name }}</td>
                    <td class="c-r">
                      <button v-if="o.status === 'ready'" class="btn sm" type="button" :disabled="!!busy" @click="execute(o)">{{ busy === o.id ? 'Check your wallet…' : 'Execute' }}</button>
                      <span v-else :class="['badge', payBadge[o.status][0]]"><Icon :name="payBadge[o.status][1]" />{{ payBadge[o.status][2] }}</span>
                      <div v-if="o.executed || o.cancelled"><TxLink :hash="(o.executed || o.cancelled).tx" /></div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <button v-if="parts.payments.length > SOON" class="btn sm gv-more" type="button" data-test="gv-pays-all" @click="allPays = !allPays">{{ allPays ? 'Show fewer' : `Show all ${parts.payments.length} payments` }}</button>
          </div>

          <div v-else-if="tab === 'votes'">
            <div v-if="g.votes.length" class="table-wrap rows two-l gv-votes">
              <table>
                <thead><tr><th>Date</th><th>Safe</th><th>Action</th><th>Signed by</th><th>Result</th><th>Transaction</th></tr></thead>
                <tbody>
                  <tr v-for="v in g.votes" :key="v.tx + v.safe">
                    <td class="c-l">{{ when(v.timestamp) }}<div class="faint">block <BlockLink :n="v.block" /></div></td>
                    <td class="c-w">{{ v.safeLabel }}<div class="faint">nonce {{ v.nonce }}</div></td>
                    <td class="gv-action c-w" :title="v.text">{{ shortAddrs(v.text) }}</td>
                    <td class="c-w"><div class="gv-signers"><span v-for="s in v.signers" :key="s.owner" class="gv-sig on" :title="s.how"><Icon name="check" />{{ s.label || short(s.owner, 6, 4) }}</span></div><div class="faint">{{ v.signers.length }} signature{{ v.signers.length === 1 ? '' : 's' }}, {{ v.threshold }} required</div></td>
                    <td class="c-r"><span :class="['badge', v.result === 'executed' ? 'b-ok' : 'b-bad']">{{ v.result === 'executed' ? 'Executed' : 'Failed' }}</span></td>
                    <td class="c-w"><TxLink :hash="v.tx" /></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <EmptyState v-else title="No votes yet" sub="Every executed transaction of the governance and guardian Safes appears here with the owners who signed it." />
            <p class="gv-note faint">Signers are recovered from the signatures inside each Safe transaction on chain (SafeL2 event), not taken from this explorer's database.</p>
          </div>

          <div v-else-if="tab === 'timelock'" class="card-b gv-list">
            <article v-for="t in g.timelocks" :key="t.address" class="gv-tl">
              <h3>{{ t.label }}</h3>
              <dl class="gv-dl">
                <div><dt>Address</dt><dd><Addr :address="t.address" /></dd></div>
                <div><dt>Minimum delay</dt><dd><b>{{ delayText(t.minDelay) }}</b> <span class="faint">for every operation; changing it is itself an operation that waits the full delay</span></dd></div>
                <div><dt>Holds</dt><dd><b>{{ oys(t.balance) }} {{ g.symbol }}</b><span v-for="k in t.tokens" :key="k.token" class="faint"> · {{ units(k.balance, k.decimals ?? 18, 4) }} {{ k.symbol }}</span></dd></div>
              </dl>
              <div class="table-wrap rows snug gv-roles">
                <table>
                  <thead><tr><th>Role</th><th>Who</th><th>Can</th></tr></thead>
                  <tbody>
                    <tr><td class="c-l">Proposer</td><td class="c-r"><div v-for="x in t.roles.PROPOSER" :key="x.address"><Addr :address="x.address" /></div></td><td class="c-w">Queue operations</td></tr>
                    <tr><td class="c-l">Canceller</td><td class="c-r"><div v-for="x in t.roles.CANCELLER" :key="x.address"><Addr :address="x.address" /></div></td><td class="c-w">Cancel queued operations, nothing else</td></tr>
                    <tr><td class="c-l">Executor</td><td class="c-r"><div v-for="x in t.roles.EXECUTOR" :key="x.address">{{ x.label === 'Anyone' ? 'Anyone' : '' }}<Addr v-if="x.label !== 'Anyone'" :address="x.address" /></div></td><td class="c-w">Run operations after the delay</td></tr>
                    <tr><td class="c-l">Admin</td><td class="c-r"><div v-for="x in t.roles.DEFAULT_ADMIN" :key="x.address">{{ x.label }}</div></td><td class="c-w">Change roles (only through a queued operation)</td></tr>
                  </tbody>
                </table>
              </div>
              <ul v-if="t.history.length" class="gv-hist">
                <li v-for="h in t.history" :key="h.tx + h.text"><span class="faint">{{ when(h.timestamp) }}</span> {{ h.text }} <TxLink :hash="h.tx" /></li>
              </ul>
              <p v-else class="faint gv-note">No rule changes since the timelock was created.</p>
            </article>
          </div>

          <div v-else-if="tab === 'pause'" class="card-b gv-list">
            <p class="gv-lead">The guardian can stop a pausable contract at once. Starting it again is a governance action: it goes through the timelock and waits the full delay. Contracts that hold investors' coins (vesting) have no pause, so nobody can freeze them.</p>
            <article v-for="p in g.pausable" :key="p.address" class="gv-tl">
              <div class="gv-op-h"><span :class="['badge', p.paused ? 'b-bad' : 'b-ok']"><Icon :name="p.paused ? 'x' : 'check'" />{{ p.paused ? 'Paused' : 'Active' }}</span><h3>{{ p.name }}</h3></div>
              <dl class="gv-dl">
                <div><dt>Contract</dt><dd><Addr :address="p.address" /></dd></div>
                <div><dt>Guardian</dt><dd><Addr :address="p.guardian" /> <span class="faint">pauses at once</span></dd></div>
                <div><dt>Admin</dt><dd><Addr :address="p.admin" /> <span class="faint">unpauses, through the timelock</span></dd></div>
                <div v-if="g.guardian"><dt>How to pause</dt><dd>Owners of the guardian Safe open it in <RouterLink :to="`/multisig/${g.guardian}`">Multisig</RouterLink>, choose Contract call to <span class="mono">{{ short(p.address, 8, 6) }}</span> with data <span class="mono">{{ pauseData }}</span> (pause()), sign and execute.</dd></div>
              </dl>
              <ul v-if="p.history.length" class="gv-hist">
                <li v-for="h in p.history" :key="h.tx + h.text"><span class="faint">{{ when(h.timestamp) }}</span> {{ h.text }} <TxLink :hash="h.tx" /></li>
              </ul>
            </article>
            <EmptyState v-if="!g.pausable.length" title="No pausable contracts" sub="Contracts with an emergency pause appear here." />
          </div>

          <div v-else-if="tab === 'treasury'">
            <div class="table-wrap rows snug gv-funds">
              <table>
                <thead><tr><th>Address</th><th>Kind</th><th class="r">Balance</th><th>Tokens</th></tr></thead>
                <tbody>
                  <tr v-for="t in g.treasury" :key="t.address">
                    <td class="c-l"><Addr :address="t.address" /></td>
                    <td class="c-r">{{ t.kind === 'timelock' ? 'Timelock (48 h)' : t.kind === 'vesting' ? 'Vesting' : 'Safe multisig' }}</td>
                    <td class="r c-w" :data-l="g.symbol"><b>{{ oys(t.balance) }}</b></td>
                    <td :class="t.tokens.length ? 'c-w' : 'c-x'" data-l="Tokens"><span v-for="k in t.tokens" :key="k.token" class="gv-tok">{{ units(k.balance, k.decimals ?? 18, 4) }} {{ k.symbol }}</span><span v-if="!t.tokens.length" class="faint">—</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <h3 class="gv-sub">Transaction history</h3>
            <Loading v-if="!th" />
            <template v-else-if="th.rows && th.rows.length">
              <div class="table-wrap rows two-l gv-moves">
                <table>
                  <thead><tr><th>Date</th><th>Direction</th><th>From</th><th>To</th><th class="r">Amount</th><th>Transaction</th></tr></thead>
                  <tbody>
                    <tr v-for="r in th.rows" :key="r.tx + r.kind + r.from + r.to + r.value">
                      <td class="c-l">{{ when(r.timestamp) }}<div class="faint">block <BlockLink :n="r.block" /></div></td>
                      <td class="c-r"><span :class="['badge', r.direction === 'in' ? 'b-ok' : r.direction === 'out' ? 'b-warn' : '']">{{ r.direction === 'in' ? 'In' : r.direction === 'out' ? 'Out' : 'Between treasury addresses' }}</span><div class="faint">{{ r.kind === 'internal' ? 'contract payment' : r.kind === 'token' ? 'token transfer' : 'transaction' }}</div></td>
                      <td class="c-w" data-l="From"><Addr :address="r.from" /></td>
                      <td class="c-w" data-l="To"><Addr :address="r.to" /></td>
                      <td class="r c-l"><b>{{ units(r.value, r.decimals ?? 18, 4) }}</b> {{ r.symbol || '' }}</td>
                      <td class="c-r"><TxLink :hash="r.tx" /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <Pager :page="th.page" :total="th.total" :size="th.pageSize" />
            </template>
            <EmptyState v-else title="No treasury transactions yet" sub="Payments in and out of the treasury addresses appear here." />
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.gv-roles td.c-w { white-space: normal; }
.gv-wrap { display: grid; gap: 20px; }
.gv-na { display: flex; gap: 14px; align-items: flex-start; }
.gv-flow { display: grid; grid-template-columns: 1fr auto 1fr auto 1fr; gap: 12px; align-items: stretch; }
.gv-step { display: flex; gap: 14px; padding: 18px 20px; border: 1px solid var(--border); border-radius: var(--radius, 14px); background: var(--surface); min-width: 0; }
.gv-step b { font: 600 var(--fs-body)/var(--lh-body) var(--display); }
.gv-step p { margin: 4px 0 0; color: var(--text-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.gv-n { flex: none; width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; font: 600 var(--fs-small) var(--mono); background: var(--text); color: var(--surface); }
.gv-arrow { align-self: center; color: var(--text-3); }
.gv-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; }
.gv-tile { padding: 16px 18px; display: grid; gap: 6px; align-content: start; min-width: 0; }
.gv-k { color: var(--text-2); font-size: var(--fs-small); }
.gv-v { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.gv-v small { font-size: var(--fs-small); color: var(--text-3); font-weight: 500; }
.gv-tile .faint { font-size: var(--fs-small); }
.gv-upd { margin: -6px 0 0; display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); }
.gv-upd .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.gv-list { display: grid; gap: 14px; }
.gv-lead { margin: 0; max-width: 68ch; color: var(--t2); }
.gv-pays { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: 14px; }
.gv-pays h3 { margin: 0; font: 600 var(--fs-body)/var(--lh-body) var(--display); }
.gv-more, .gv-op > .btn { justify-self: start; }
.gv-collect { display: grid; gap: 10px; padding-bottom: 6px; border-bottom: 1px dashed var(--border); }
.gv-collect h3, .gv-sub { margin: 0; font: 600 var(--fs-body) var(--display); }
.gv-sub { padding: 18px 20px 6px; }
.gv-op { border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; display: grid; gap: 10px; min-width: 0; }
.gv-op.ready { border-color: var(--ok); }
.gv-op.cancelled { opacity: 0.85; }
.gv-op-h { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.gv-op-h b { font: 600 var(--fs-body)/var(--lh-body) var(--display); }
.gv-op-h h3 { margin: 0; font: 600 var(--fs-body) var(--display); }
.gv-op p { margin: 0; font-size: var(--fs-small); }
.gv-calls { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; font-size: var(--fs-small); }
.gv-calls li { display: flex; gap: 6px; overflow-wrap: anywhere; }
.gv-no { flex: none; }
.gv-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 18px; font-size: var(--fs-small); }
.gv-meta > div { display: grid; gap: 2px; align-content: start; min-width: 0; }
.gv-meta span { color: var(--text-3); font-size: var(--fs-small); }
.gv-sigs, .gv-signers { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: var(--fs-small); }
.gv-sig { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--text-3); font-size: var(--fs-label); }
.gv-sig.on { color: var(--ok); border-color: var(--ok); background: var(--ok-soft); }
.gv-act { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.gv-id { font-size: var(--fs-small); margin: 0; }
.gv-action { max-width: 360px; white-space: normal; overflow-wrap: anywhere; }
.gv-signers { min-width: 170px; }
@media (min-width: 1101px) { .gv-votes td:nth-child(2) { min-width: 165px; max-width: 190px; white-space: normal; } .gv-votes td.gv-action { min-width: 250px; } }
.gv-tl .gv-note.gv-note { padding: 2px 0 0; }
.gv-hist li { overflow-wrap: anywhere; }
.gv-note { margin: 0; padding: 12px 20px 16px; font-size: var(--fs-small); line-height: var(--lh-small); }
.gv-tl { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; min-width: 0; }
.gv-tl h3 { margin: 0; font: 600 var(--fs-body) var(--display); }
.gv-dl { margin: 0; display: grid; gap: 8px; }
.gv-dl > div { display: grid; grid-template-columns: 150px 1fr; gap: 12px; font-size: var(--fs-small); }
.gv-dl dt { color: var(--text-3); }
.gv-dl dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.gv-hist { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; font-size: var(--fs-small); }
.gv-lead { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--text-2); max-width: 75ch; }
.gv-tok { display: inline-block; margin-right: 10px; }
@media (min-width: 721px) and (max-width: 1100px) {
  /* treasury history: date and kind beside the two lines from and to, amount and transaction */
  .gv-moves tbody tr { grid-template-columns: 158px 92px minmax(0, 1.3fr) minmax(0, 1fr); }
  .gv-moves td:nth-child(1) { grid-area: 1 / 1 / 3 / 2; display: block; } .gv-moves td:nth-child(2) { grid-area: 1 / 2 / 3 / 3; display: block; }
  .gv-funds td:last-child { white-space: normal; }
  html.night .gv-moves td:nth-child(-n + 2) { display: block; white-space: normal; }
  html.night .gv-votes td:is(:nth-child(1), :nth-child(2), :nth-child(4)) { display: block; }
  .gv-moves td:nth-child(3) { grid-area: 1 / 3; } .gv-moves td:nth-child(4) { grid-area: 2 / 3; }
  .gv-moves td:nth-child(5) { grid-area: 1 / 4; } .gv-moves td:nth-child(6) { grid-area: 2 / 4; justify-content: flex-end; }
  .gv-moves td:is(:nth-child(3), :nth-child(4))::before { width: 34px; }
  /* votes: when, which Safe and the result; what was done and who signed; the transaction */
  .gv-votes tbody tr { grid-template-columns: minmax(0, .8fr) minmax(0, 1.7fr) minmax(0, .8fr); align-items: start; }
  .gv-votes td { white-space: normal; }
  .gv-votes td:nth-child(1) { grid-area: 1 / 1; display: block; } .gv-votes td:nth-child(2) { grid-area: 2 / 1; display: block; }
  .gv-votes td:nth-child(3) { grid-area: 1 / 2; min-width: 0; max-width: none; } .gv-votes td:nth-child(4) { grid-area: 2 / 2; display: block; }
  .gv-votes td:nth-child(5) { grid-area: 1 / 3; justify-content: flex-end; } .gv-votes td:nth-child(6) { grid-area: 2 / 3; justify-content: flex-end; }
}
@media (max-width: 820px) {
  .gv-flow { grid-template-columns: 1fr; }
  .gv-arrow { transform: rotate(90deg); justify-self: center; }
  .gv-dl > div { grid-template-columns: 1fr; gap: 2px; }
}
@media (max-width: 720px) {
  .gv-votes td:is(:nth-child(1), :nth-child(5)) { order: -1; }
  .gv-votes td, .gv-roles td { flex-wrap: wrap; }
  .gv-action { max-width: none; }
  .gv-signers { min-width: 0; }
  /* a role: its name, what it can do, then who holds it, one address a line */
  .gv-roles td.c-l { flex: 1 1 100%; font-weight: 500; }
  .gv-roles td.c-w { color: var(--t2); }
  .rows.gv-roles :deep(.addr a) { white-space: normal; }
  .rows.gv-roles td.c-r { order: 1; flex: 1 1 100%; flex-direction: column; align-items: flex-start; margin-left: 0; text-align: left; }
  .gv-roles td.c-r > div { max-width: 100%; }
  /* the whole name of a treasury address: it ends with what the address is */
  .rows.gv-funds :deep(.addr a) { white-space: normal; }
  /* a payment: what moved and which way, from, to, then when, and the transaction */
  .gv-moves tbody tr { display: grid !important; grid-template-columns: minmax(0, 1fr) auto; }
  .gv-moves td:nth-child(5) { order: -2; flex-wrap: wrap; column-gap: 5px; }
  .gv-moves td:nth-child(2) { order: -1; }
  .gv-moves td.c-w { grid-column: 1 / -1; }
  .rows.gv-moves td:is(:nth-child(1), :nth-child(6)) { grid-column: 1 / -1; justify-content: flex-start; margin-left: 0; font-size: var(--fs-small); text-align: left; }
  .gv-moves td:nth-child(1) { flex-wrap: wrap; column-gap: 8px; color: var(--t2); }
}
</style>
