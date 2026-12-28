<script setup>
// Token release (OysBioRelease): what a wallet has in the release contract, what is released when, asking for payment, the
// state of every request, and the return of OYS to the price reserve. Everything shown is read from the contracts
// (GET /api/release, lib/release.js); which contracts: lib/release-config.js. Without an entry there the page says it is not open.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { isAddress } from 'viem';
import RewardSplit from '../components/RewardSplit.vue';
import { PageHead, Loading, ErrorState, Spot } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, rpcCall, walletError } from '../lib/wallet.js';
import { store, isTestnet, sym, chainName } from '../lib/store.js';
import { dateText, group, short } from '../lib/format.js';
import { GHAI_PAGE, rateNote, rateOf } from '../lib/ghai-core.js';
import { act, refusal, requestResult } from '../lib/release-client.js';
import { GAS, MAX, MIN_REQUEST, askProblem, requestProblem, returnFor, schedule, share, toInput, toRaw, toText } from '../lib/release-core.js';

const info = ref(null);
const error = ref('');
const mine = ref(null);
const mineError = ref('');
const pick = ref(null); // the position shown
const amount = ref('');
const offer = ref(false);
const price = ref('');
const back = ref('');
const sendTo = ref('');
const newAsk = ref({}); // request -> typed price, while its price is changed
const busy = ref('');
const say = ref(null); // { at, kind: busy | ok | bad, text, tx }
const S = computed(() => (info.value && info.value.symbol) || sym());
const oys = (v, d = 2) => toText(v, d);
const usd = (v) => toText(v, 2, 6).replace(/\.\d$/, (x) => `${x}0`); // $0.60, not $0.6

// the chain's own time, carried on by the clock of the device between two readings
const seen = ref(Date.now());
// Since contract version 1.4.0 a part of every reward goes to GHAI. null: a contract without it, and the page is as it was.
const ghai = computed(() => (info.value && info.value.ghai) || null);
const clock = ref(Date.now());
const now = computed(() => (info.value ? info.value.time + Math.max(0, Math.floor((clock.value - seen.value) / 1000)) : 0));
const trial = computed(() => !!info.value && info.value.day < 86400);
const when = (ts) => (!ts ? 'Not fixed yet' : trial.value ? `${dateText(ts)}, ${new Date(ts * 1000).toISOString().slice(11, 16)} UTC` : dateText(ts));
const dayWord = (d) => (d === 0 ? 'Listing day' : `Day ${group(d)}`);

const listed = computed(() => !!info.value && !!info.value.listingAt && now.value >= info.value.listingAt);
const broken = computed(() => !!info.value && info.value.enabled && !info.value.dollar.readable);
const opensAt = computed(() => (broken.value && info.value.dollar.brokenSince ? info.value.dollar.brokenSince + 30 * 86400 : null));
// the network the wallet is on: asked for once, then told by the wallet when it changes
const chain = ref(null);
async function readChain() { if (wallet.account) chain.value = Number(await rpcCall('eth_chainId').catch(() => 0)) || null; }
const wrongNet = computed(() => !!wallet.account && !!chain.value && !!store.stats && chain.value !== store.stats.network.chainId);
const p = computed(() => (mine.value ? mine.value.positions.find((x) => x.id === pick.value) || mine.value.positions[0] || null : null));
const plan = computed(() => (p.value && info.value ? schedule(p.value, info.value, now.value) : null));
const NAME = { sale: 'Sale grant', stake: 'Your stake', allocation: 'Allocation' };
const title = (x) => `${NAME[x.kind]} ${x.id}`;
const left = computed(() => (p.value ? BigInt(p.value.granted) + BigInt(p.value.rewards) - BigInt(p.value.balance) : 0n));
const queueAhead = computed(() => (info.value && p.value ? BigInt(info.value.waiting.sale) + (p.value.kind === 'sale' ? 0n : BigInt(info.value.waiting.others)) : 0n));

// ---- the release as a line: share of the grant over the release days ----
const line = computed(() => {
  const s = plan.value;
  if (!s || s.granted === 0n) return null;
  const end = Math.max(1, s.lastDay), first = p.value.initialBps / 100, x = (d) => (Math.min(d, end) / end) * 100, y = (v) => 100 - v;
  const start = p.value.startDay, at = s.today == null ? 0 : Math.min(s.today, end), done = share(s.released, s.granted) * 100;
  const all = `M0 100L${x(start)} 100L${x(start)} ${y(first)}L100 0`;
  const past = s.today == null || s.today < start ? '' : `M${x(start)} 100L${x(start)} ${y(first)}L${x(at)} ${y(done)}L${x(at)} 100Z`;
  return { all, past, at: x(at), done, started: s.today != null };
});

// ---- asking for payment ----
const everything = ref(false);
const typed = computed(() => toRaw(amount.value));
const wanted = computed(() => (everything.value && p.value ? BigInt(p.value.available) : typed.value));
const askRaw = computed(() => (offer.value ? toRaw(price.value, 6) : 0n));
const problem = computed(() => {
  if (!p.value) return '';
  if (!info.value.listingAt) return 'The listing time is not fixed yet. Payments open with the listing.';
  if (!listed.value) return `Payments open with the listing, ${when(info.value.listingAt)}.`;
  if (BigInt(p.value.available) === 0n) return BigInt(p.value.queued) > 0n ? 'Everything released so far waits in the queue already.' : plan.value.next ? `Nothing is released yet. The next part comes ${when(plan.value.next.at)}.` : 'Nothing is left to ask for.';
  return requestProblem(p.value, wanted.value) || (offer.value ? askProblem(askRaw.value) : '') || '';
});
const typing = computed(() => amount.value !== '' || everything.value);
const outcome = computed(() => {
  if (!info.value || !p.value || problem.value || !wanted.value) return null;
  if (broken.value && BigInt(info.value.room) === 0n) return { k: 'Waits', t: 'the dollar of the reserve cannot be read' };
  const room = BigInt(info.value.room), free = room > queueAhead.value ? room - queueAhead.value : 0n;
  if (free >= wanted.value) return { k: 'Paid at once', t: 'there is room for all of it now' };
  if (free > 0n) return { k: 'Paid in part', t: `room for ${oys(free)} ${S.value} now, the rest waits` };
  return { k: 'Waits in turn', t: `${oys(queueAhead.value, 0)} ${S.value} are ahead of it` };
});
const noFee = computed(() => !!mine.value && BigInt(mine.value.balance) === 0n);
function takeAll() { everything.value = true; amount.value = toInput(p.value.available); }
function onAmount() { everything.value = false; }

// ---- reading ----
async function load() {
  try {
    const i = await api('/release');
    if (i.enabled) { seen.value = Date.now(); clock.value = seen.value; }
    info.value = i;
    error.value = '';
  } catch (e) {
    if (!info.value) error.value = e.message;
    return;
  }
  await loadMine();
}
async function loadMine() {
  const who = wallet.account;
  if (!info.value || !info.value.enabled || !who) { mine.value = null; mineError.value = ''; return; }
  try {
    const m = await api(`/release/account/${who}`);
    if (wallet.account !== who) return;
    mine.value = m;
    mineError.value = '';
    if (!m.positions.some((x) => x.id === pick.value)) pick.value = m.positions.length ? m.positions[0].id : null;
    if (everything.value && p.value) amount.value = toInput(p.value.available);
  } catch (e) {
    if (wallet.account === who) mineError.value = e.message;
  }
}

// ---- one transaction at a time; `at` is the part of the page that shows what happens ----
const STEP = { check: 'Asking the contract first…', wallet: 'Confirm the transaction in your wallet.', chain: 'Sent. Waiting for its block…' };
async function run(at, call, tell) {
  if (busy.value) return;
  busy.value = at;
  say.value = { at, kind: 'busy', text: STEP.check };
  try {
    const r = await act({ info: info.value, account: wallet.account, step: (s, tx) => { say.value = { at, kind: 'busy', text: STEP[s], tx }; }, ...call });
    say.value = r.receipt ? { at, kind: 'ok', text: tell(r), tx: r.hash } : { at, kind: 'busy', text: 'Sent, but not in a block yet. This page shows it as soon as it is; do not send it again.', tx: r.hash };
    await load();
    later = setTimeout(load, 5000); // the server keeps an answer for a few seconds: read once more after them
    return !!r.receipt;
  } catch (e) {
    say.value = { at, kind: 'bad', text: refusal(e) || walletError(e), tx: e.hash };
  } finally {
    busy.value = '';
  }
}
async function request() {
  if (problem.value || !p.value) return;
  const all = wanted.value === BigInt(p.value.available);
  const ok = await run('ask', { fn: 'requestExit', args: [BigInt(p.value.id), all ? MAX : wanted.value, askRaw.value], gas: GAS.request }, ({ events }) => {
    const r = requestResult(events);
    if (!r) return 'Your request is in.';
    if (r.kept > 0n) return `Your wallet did not take the ${oys(r.kept)} ${S.value}. They are kept for you: choose another address below.`;
    if (r.paid >= r.asked) return `Paid: ${oys(r.paid)} ${S.value} arrived in your wallet.`;
    return r.paid > 0n ? `${oys(r.paid)} ${S.value} arrived in your wallet. ${oys(r.asked - r.paid)} ${S.value} wait in the queue.` : `Your request is in the queue: ${oys(r.asked)} ${S.value}. It is paid in its turn.`;
  });
  if (ok) { amount.value = ''; everything.value = false; offer.value = false; price.value = ''; }
}
const cancel = (r) => run('list', { fn: 'cancelExit', args: [BigInt(r.id)], gas: GAS.small }, () => `Request ${r.id} is taken back. The coins stayed in your position all the time.`);
async function changeAsk(r, value) {
  if (await run('list', { fn: 'setAsk', args: [BigInt(r.id), value], gas: GAS.small }, () => (value ? `Request ${r.id} is offered at $${usd(value)} for one ${S.value}.` : `Request ${r.id} is not for sale any more. It goes on waiting for payment.`))) delete newAsk.value[r.id];
}
const move = () => run('list', { fn: 'process', args: [10n], gas: GAS.process }, ({ events }) => { const n = events.filter((e) => e.eventName === 'Exited').length; return n ? `The queue moved on: ${n} payment${n > 1 ? 's' : ''} made.` : 'There was nothing to pay at this moment.'; });
const claimOwed = () => isAddress(sendTo.value.trim()) && run('owed', { fn: 'withdrawOwed', args: [sendTo.value.trim()], gas: GAS.small }, () => `Sent to ${short(sendTo.value.trim(), 8, 6)}.`);

// ---- the return to the reserve ----
const backRaw = computed(() => toRaw(back.value));
const backUsd = computed(() => (backRaw.value ? returnFor(backRaw.value) : 0n));
const backProblem = computed(() => {
  if (!mine.value || !info.value) return '';
  if (info.value.reserveDollars == null) return 'The dollar of the reserve cannot be read now, so nothing can be returned.';
  if (BigInt(info.value.reserveDollars) === 0n) return 'The reserve holds no dollars now.';
  if (!backRaw.value) return 'Type an amount.';
  if (backRaw.value >= BigInt(mine.value.balance)) return 'Your wallet must hold this amount and a little more for the network fee.';
  if (backUsd.value === 0n) return 'This amount is too small.';
  if (backUsd.value > BigInt(info.value.reserveDollars)) return `The reserve holds $${usd(info.value.reserveDollars)} now, less than this return needs.`;
  return '';
});
// 0.5 of the coin stays for fees, and never more than the reserve can pay for
function backMax() {
  const own = BigInt(mine.value.balance) - 5n * 10n ** 17n, can = BigInt(info.value.reserveDollars || 0) * 2n * 10n ** 12n;
  back.value = toInput(own <= 0n ? 0n : own < can ? own : can);
}
async function giveBack() {
  if (backProblem.value) return;
  const [value, pays] = [backRaw.value, backUsd.value];
  if (await run('back', { target: 'reserve', fn: 'sell', args: [pays], value, gas: GAS.sell }, ({ events }) => { const e = events.find((x) => x.eventName === 'Bought'); return `Done: $${usd(e ? e.args.usdPaid : pays)} in ${info.value.usdSymbol} arrived in your wallet for ${oys(value)} ${S.value}.`; })) back.value = '';
}

// ---- requests in words ----
const STATE = {
  waiting: ['Waiting', 'info'], partly: ['Partly paid', 'info'], paid: ['Paid', 'ok'], sold: ['Sold to a buyer', 'ok'], cancelled: ['Taken back', ''], stopped: ['Partly paid, rest taken back', ''], done: ['Done', ''],
};
const stateText = (r) => (BigInt(r.sold) > 0n && BigInt(r.paid) === 0n ? STATE[r.state][0].replace('Partly paid', 'Partly sold') : STATE[r.state][0]);
function detail(r) {
  if (BigInt(r.left) > 0n) return broken.value && BigInt(info.value.room) === 0n ? 'On hold: the dollar of the reserve cannot be read' : r.ahead == null ? 'In the queue' : BigInt(r.ahead) === 0n ? 'Next in the queue' : `${oys(r.ahead, 0)} ${S.value} ahead of it`;
  const kept = BigInt(r.kept) > 0n ? `, ${oys(r.kept)} ${S.value} kept for you` : '';
  if (BigInt(r.sold) > 0n) return `$${usd(r.soldUsd)} received, ${when(r.last && r.last.at)}${kept}`;
  return r.last ? `${when(r.last.at)}${kept}` : '';
}
const waits = computed(() => (mine.value && mine.value.requests ? mine.value.requests.filter((r) => BigInt(r.left) > 0n) : []));
const canMove = computed(() => waits.value.length > 0 && BigInt(info.value.room) >= MIN_REQUEST);

async function onConnect() {
  try { await connect(); await loadMine(); } catch (e) { say.value = { at: 'connect', kind: 'bad', text: walletError(e) }; }
}
async function onSwitch() {
  try { await ensureChain(); await readChain(); say.value = null; } catch (e) { say.value = { at: 'net', kind: 'bad', text: walletError(e) }; }
}
let t1;
let t2;
let later;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  readChain();
  await load();
  t1 = setInterval(() => document.visibilityState === 'visible' && !busy.value && load(), 15000);
  t2 = setInterval(() => { clock.value = Date.now(); }, 1000);
});
onBeforeUnmount(() => { clearInterval(t1); clearInterval(t2); clearTimeout(later); });
watch(() => wallet.account, () => { mine.value = null; pick.value = null; amount.value = ''; back.value = ''; everything.value = false; if (!busy.value) say.value = null; readChain(); loadMine(); });
watch(() => wallet.chainId, (id) => { chain.value = id; });
watch(pick, () => { amount.value = ''; everything.value = false; });

const said = (at) => !!say.value && say.value.at === at;
</script>

<template>
<div>
  <PageHead art="release" :crumbs="['Token release']" title="Token release," quiet="day by day." :sub="info && !info.enabled ? 'What a wallet holds in the release contract, what is released when, and payment to that wallet. It opens with the release contract.' : `What your wallet holds in the release contract, what is released when, and payment to your wallet. Read from the contract itself.`" />
  <div class="wrap desk pg-wrap rl">
    <Loading v-if="!info && !error" />
    <ErrorState v-else-if="error" :message="error" />

    <section v-else-if="!info.enabled" class="card rl-soon" data-test="rl-soon">
      <div class="rl-soon-t"><h2>Not open yet</h2><p>There is no release contract on {{ chainName() }} today, and nothing to do for now. It is installed before the listing, planned for 1 July 2027, and after an external audit. The contract is audited internally; the external audit will be commissioned once funding is available.</p></div>
      <dl class="pg-rows">
        <div><dt>Buyers of both sales</dt><dd>20% on the listing day, the rest in equal daily parts</dd></div>
        <div><dt>Every other allocation</dt><dd>On the days of its own schedule</dd></div>
        <div><dt>Payment</dt><dd>Asked for on this page, paid by the contract in turn</dd></div>
        <div><dt>The whole plan</dt><dd><RouterLink to="/supply">Supply &amp; unlocks</RouterLink></dd></div>
      </dl>
    </section>

    <template v-else>
      <div v-if="wrongNet" class="notice warn rl-net" data-test="rl-net"><div><b>Your wallet is on another network.</b> You can read everything here. To ask for payment, switch it to {{ chainName() }}.<p v-if="said('net')" class="rl-why">{{ say.text }}</p></div><button class="btn" type="button" @click="onSwitch">Switch network</button></div>
      <div v-if="broken" class="notice err" role="alert" data-test="rl-broken"><b>The dollar of the reserve cannot be read.</b> Requests are taken and keep their place, but the contract pays nobody for now. {{ opensAt ? `If this lasts until ${when(opensAt)}, it pays everybody in turn without this limit.` : 'If this lasts 30 days, it pays everybody in turn without this limit.' }}</div>
      <div v-if="info.paused" class="notice warn" data-test="rl-paused"><b>New stakes and purchases are paused.</b> Your grant, your requests and payments go on as before: the contract has no way to pause them.</div>
      <div v-if="trial" class="notice warn" data-test="rl-trial"><b>A trial with test coins.</b> One release day takes {{ info.day }} seconds here. Coins and dollars on this network have no value.</div>

      <section v-if="!wallet.account" class="card pg-na" data-test="rl-connect"><Spot k="wallet" /><h3>Connect the wallet that holds your grant</h3><p>The page then shows what is released when, and what you can ask for. Connecting signs nothing and costs nothing.</p>
        <button v-if="hasWallet()" class="btn primary" type="button" data-test="connect" @click="onConnect">Connect wallet</button><p v-else>No wallet was found in this browser. Open this page where your wallet is installed, for example OysBio Wallet.</p>
        <p v-if="said('connect')" class="rl-why" role="alert">{{ say.text }}</p></section>
      <section v-else-if="!mine && mineError" class="card pg-na" data-test="rl-unread"><Spot k="lost" /><h3>Your grant cannot be read now</h3><p>{{ mineError }} Your coins are not affected: they are in the contract, not on this page.</p><button class="btn" type="button" @click="load">Try again</button></section>
      <Loading v-else-if="!mine" />
      <section v-else-if="!mine.positions.length" class="card pg-na" data-test="rl-none"><Spot k="empty" /><h3>No grant for this wallet</h3><p>The release contract holds nothing for <span class="mono">{{ short(wallet.account, 8, 6) }}</span>. If you expected a grant, connect the wallet whose address you gave for it.</p></section>

      <template v-else>
        <div v-if="mine.positions.length > 1" class="pg-chips rl-pick" role="group" aria-label="Positions">
          <button v-for="x in mine.positions" :key="x.id" type="button" :class="{ on: p.id === x.id }" :aria-pressed="p.id === x.id" @click="pick = x.id"><b>{{ title(x) }}</b>{{ oys(x.balance, 0) }} {{ S }}</button>
        </div>

        <div class="pg-deal">
          <section class="card pg-win" :aria-label="title(p)" data-test="rl-position">
            <div class="card-h"><h2>{{ title(p) }}</h2><span class="tag-r">{{ oys(p.balance) }} <i class="sy">{{ S }}</i> in the contract</span></div>
            <div v-if="line" class="rl-plan">
              <div class="rl-big"><b data-test="rl-released">{{ (Math.floor(line.done * 10) / 10).toLocaleString('en-US') }}%</b><span>released: {{ oys(plan.released, 0) }} of {{ oys(plan.granted, 0) }} {{ S }}</span></div>
              <div class="rl-chart" role="img" :aria-label="`Released over time: ${p.initialBps / 100}% on ${dayWord(p.startDay).toLowerCase()}, all of it on day ${plan.lastDay}`">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="past" :d="line.past" /><path class="all" :d="line.all" /></svg>
                <i v-if="line.started" class="rl-now" :style="{ left: `${line.at}%` }"><em :class="{ end: line.at > 80, mid: line.at > 12 && line.at <= 80 }">Today</em></i>
              </div>
              <div class="rl-axis"><span>Listing<small>{{ info.listingAt ? when(info.listingAt) : 'date not fixed yet' }}</small></span><span>All released<small>{{ info.listingAt ? when(info.listingAt + plan.lastDay * info.day) : `day ${group(plan.lastDay)}` }}</small></span></div>
            </div>
            <div v-else class="rl-plan"><div class="rl-big"><b>{{ oys(p.balance) }}</b><span>{{ S }} you put in or bought, rewards included. All of it can be asked for.</span></div></div>
            <dl class="pg-rows rl-rows">
              <div v-if="plan.next"><dt>Next part</dt><dd data-test="rl-next">{{ oys(plan.next.amount) }} {{ S }}<small>{{ info.listingAt ? when(plan.next.at) : dayWord(plan.next.day) }}</small></dd></div>
              <div v-if="p.kind !== 'allocation'"><dt :class="{ 'rl-one': ghai }">{{ ghai ? 'Your rewards so far' : 'Rewards added so far' }}</dt><dd data-test="rl-rewards">{{ oys(p.rewards) }} {{ S }}<template v-if="ghai && p.rewardParts"><RewardSplit v-if="BigInt(p.rewardParts.reward) > 0n" :total="`${oys(p.rewardParts.reward)} ${S}`" :ghai="`${oys(p.rewardParts.toGhai)} ${S}`" :share="rateOf(info.rate).ghai / rateOf(info.rate).total" /><small>target {{ rateOf(info.rate).you }}% a year to you from the reward pool, not guaranteed</small><small>{{ rateNote(info.rate) }}</small></template><small v-else>target 7% a year from the reward pool, not guaranteed</small></dd></div>
              <div><dt>Waiting for payment</dt><dd>{{ oys(p.queued) }} {{ S }}</dd></div>
              <div v-if="line"><dt>Paid out or sold</dt><dd>{{ oys(left) }} {{ S }}</dd></div>
            </dl>
            <details v-if="line" class="rl-days" data-test="rl-days"><summary>What is released when</summary>
              <table><thead><tr><th>Day</th><th>Date</th><th class="r">Released by then</th></tr></thead>
                <tbody><tr v-for="r in plan.rows" :key="r.day" :class="{ done: r.done }"><td>{{ dayWord(r.day) }}</td><td>{{ info.listingAt ? when(r.at) : 'after the listing' }}</td><td class="r">{{ oys(r.released, 0) }} {{ S }}</td></tr></tbody></table>
              <p class="pg-small">A part is released every day; the table shows every thirtieth. Nobody can change a grant.</p>
            </details>
          </section>

          <section class="card iv pg-act" aria-label="Ask for payment" data-test="rl-ask">
            <h2>Ask for payment</h2>
            <div class="rl-can"><span>You can ask for</span><b data-test="rl-available">{{ oys(p.available, 4) }} <i>{{ S }}</i></b></div>
            <div class="field"><span id="rl-am">Amount</span>
              <div class="pg-amount"><input v-model="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-labelledby="rl-am" data-test="amount" :disabled="!!busy" @input="onAmount"><em>{{ S }}</em></div>
            </div>
            <button class="pg-link rl-all" type="button" data-test="all" :disabled="!!busy || BigInt(p.available) === 0n" @click="takeAll">Everything released</button>
            <label class="rl-check"><input v-model="offer" type="checkbox" data-test="offer" :disabled="!!busy"><span>Also offer it to a buyer while it waits<small>A buyer may take it at your price and pays you in {{ info.usdSymbol }}. Nobody has to buy.</small></span></label>
            <div v-if="offer" class="field"><span id="rl-pr">Your price for one {{ S }}, at least $0.60</span><div class="pg-amount rl-price"><input v-model="price" type="text" inputmode="decimal" autocomplete="off" placeholder="0.60" aria-labelledby="rl-pr" data-test="price" :disabled="!!busy"><em>{{ info.usdSymbol }}</em></div></div>
            <dl class="pg-rows">
              <div v-if="outcome"><dt>{{ outcome.k }}</dt><dd data-test="rl-outcome">{{ outcome.t }}</dd></div>
              <div><dt>Room for payments now</dt><dd>{{ broken ? 'cannot be read' : `${oys(info.room, 0)} ${S}` }}</dd></div>
              <div><dt>Goes to</dt><dd class="mono">{{ short(wallet.account, 8, 6) }}</dd></div>
            </dl>
            <div class="pg-do">
              <button class="btn primary pg-cta" type="button" data-test="ask" :disabled="!!busy || !!problem" @click="request">{{ busy === 'ask' ? 'One moment…' : 'Ask for payment' }}</button>
              <p v-if="problem && (typing || !listed || BigInt(p.available) === 0n)" class="pg-small" data-test="rl-problem">{{ problem }}</p>
              <p v-if="noFee" class="pg-small" data-test="rl-nofee">Your wallet holds no {{ S }} for the network fee. A request costs far less than 0.01 {{ S }}.<template v-if="isTestnet()"> <RouterLink to="/faucet">Get test coins</RouterLink></template></p>
              <p v-if="said('ask')" class="pg-msg" :class="say.kind" role="status" data-test="msg">{{ say.text }} <RouterLink v-if="say.tx" :to="`/tx/${say.tx}`">See the transaction</RouterLink></p>
            </div>
          </section>
        </div>

        <section v-if="BigInt(mine.owed) > 0n" class="card rl-owed" data-test="rl-owed">
          <div><h3>{{ oys(mine.owed) }} {{ S }} are kept for you</h3><p>Your wallet is a contract that did not take plain coins. They are released and yours: name an address that takes them.</p></div>
          <form @submit.prevent="claimOwed"><input v-model="sendTo" type="text" spellcheck="false" autocomplete="off" placeholder="0x…" aria-label="Address the coins go to" data-test="owed-to"><button class="btn primary" type="submit" data-test="owed-go" :disabled="!!busy || !isAddress(sendTo.trim())">Send them there</button></form>
          <p v-if="said('owed')" class="pg-msg" :class="say.kind" role="status">{{ say.text }} <RouterLink v-if="say.tx" :to="`/tx/${say.tx}`">See the transaction</RouterLink></p>
        </section>

        <section class="card" aria-label="Your requests" data-test="rl-requests">
          <div class="pg-h"><h2>Your requests</h2><span v-if="waits.length" class="sub">{{ waits.length }} waiting</span></div>
          <p v-if="mine.requests == null" class="pg-empty"><Spot k="lost" /><b>The requests cannot be read now</b>Your grant above is up to date. The list comes back by itself.</p>
          <p v-else-if="!mine.requests.length" class="pg-empty"><Spot k="empty" /><b>No requests yet</b>Released coins stay in the contract until you ask for them.</p>
          <template v-else>
            <div v-if="canMove" class="rl-move"><span>There is room for {{ oys(info.room, 0) }} {{ S }} now. The queue moves with every new request; anybody may also move it on.</span><button class="btn" type="button" data-test="move" :disabled="!!busy" @click="move">Move the queue on</button></div>
            <p v-if="said('list')" class="pg-msg rl-said" :class="say.kind" role="status" data-test="msg-list">{{ say.text }} <RouterLink v-if="say.tx" :to="`/tx/${say.tx}`">See the transaction</RouterLink></p>
            <div class="rl-list">
              <div v-for="r in mine.requests" :key="r.id" class="rl-req" :data-request="r.id">
                <div><b>{{ oys(BigInt(r.left) > 0n ? r.left : r.asked) }} <i>{{ S }}</i></b><small>Request {{ r.id }}, <RouterLink :to="`/tx/${r.tx}`">{{ when(r.at) }}</RouterLink></small></div>
                <div><span class="pg-badge" :class="STATE[r.state][1]" data-test="state">{{ stateText(r) }}</span><small>{{ detail(r) }}</small></div>
                <div class="rl-offer"><template v-if="BigInt(r.left) > 0n">
                  <form v-if="newAsk[r.id] != null" @submit.prevent="changeAsk(r, toRaw(newAsk[r.id], 6))"><input v-model="newAsk[r.id]" type="text" inputmode="decimal" autocomplete="off" placeholder="0.60" :aria-label="`Price for one ${S}, in dollars`"><button class="btn" type="submit" :disabled="!!busy || !!askProblem(toRaw(newAsk[r.id], 6))">Set</button><button class="pg-link" type="button" @click="delete newAsk[r.id]">Close</button></form>
                  <template v-else><span>{{ BigInt(r.ask) > 0n ? `Offered at $${usd(r.ask)}` : 'Not for sale' }}</span><small><button class="pg-link" type="button" :disabled="!!busy" @click="newAsk[r.id] = BigInt(r.ask) > 0n ? toInput(r.ask, 6) : ''">{{ BigInt(r.ask) > 0n ? 'Change' : 'Offer it' }}</button><button v-if="BigInt(r.ask) > 0n" class="pg-link" type="button" :disabled="!!busy" @click="changeAsk(r, 0n)">Stop offering</button></small></template>
                </template></div>
                <div class="rl-btn"><button v-if="BigInt(r.left) > 0n" class="btn" type="button" :disabled="!!busy" :data-cancel="r.id" @click="cancel(r)">Take back</button><RouterLink v-else-if="r.last" :to="`/tx/${r.last.tx}`">Transaction</RouterLink></div>
              </div>
            </div>
            <p v-if="mine.more" class="pg-cap">{{ group(mine.more) }} earlier requests are not listed here. They are on the <RouterLink :to="`/address/${info.address}`">contract's page</RouterLink>.</p>
          </template>
        </section>

        <section class="card rl-back" aria-label="Return to the reserve" data-test="rl-back">
          <div><h3>Return {{ S }} to the reserve</h3><p>The price reserve is a contract that takes {{ S }} from any wallet at $0.50 each, for as long as it holds dollars. This is for coins already in your wallet. It is not a market price, and the reserve can be empty.</p>
            <dl class="pg-rows"><div><dt>Dollars in the reserve</dt><dd data-test="rl-dollars">{{ info.reserveDollars == null ? 'cannot be read' : `$${usd(info.reserveDollars)}` }}</dd></div><div><dt>In your wallet</dt><dd>{{ oys(mine.balance) }} {{ S }}</dd></div></dl></div>
          <div class="rl-give">
            <div class="field"><span id="rl-bk">Amount to return</span><div class="pg-amount"><input v-model="back" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-labelledby="rl-bk" data-test="back" :disabled="!!busy"><em>{{ S }}</em></div></div>
            <div class="rl-pays"><span>You receive <b data-test="rl-pays">${{ usd(backUsd) }}</b> in {{ info.usdSymbol }}</span><button class="pg-link" type="button" :disabled="!!busy || !info.reserveDollars" @click="backMax">Most possible</button></div>
            <button class="btn pg-cta" type="button" data-test="give" :disabled="!!busy || !!backProblem" @click="giveBack">{{ busy === 'back' ? 'One moment…' : 'Return for dollars' }}</button>
            <p v-if="backProblem && (back || !Number(info.reserveDollars))" class="pg-small" data-test="rl-back-problem">{{ backProblem }}</p>
            <p v-if="said('back')" class="pg-msg" :class="say.kind" role="status" data-test="msg-back">{{ say.text }} <RouterLink v-if="say.tx" :to="`/tx/${say.tx}`">See the transaction</RouterLink></p>
          </div>
        </section>
      </template>

      <section class="card pg-help">
        <div><h3>How payment works</h3><ol>
          <li><b>Released</b>Each day the contract releases a part of a grant. It stays inside until its owner asks, and a sale grant goes on earning.</li>
          <li><b>Asked for</b>Requests are paid in order, sale grants first, everybody else after them.</li>
          <li><b>Paid</b>The contract pays while the pool and the reserve have room for more {{ S }} outside. With room, the coins arrive in the same transaction.</li>
        </ol></div>
        <div><h3>Good to know</h3><ul>
          <li v-if="ghai">{{ ghai.shareBps / 100 }}% of every reward goes to <a :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a>, the health programme of the planned OysBio Foundation. It is taken when the reward is paid, and the large figures here are what you get after it. Bought and staked coins are never cut.</li>
          <li v-if="ghai && BigInt(ghai.waiting) > 0n" data-test="ghai-waits">{{ oys(ghai.waiting) }} {{ S }} for GHAI wait in the contract. They leave when nobody waits for payment, so they never take the place of a request.</li>
          <li>A request is for at least 10 {{ S }}. You can take it back at any time while it waits; the coins never leave your position until they are paid.</li>
          <li>How long a request waits depends on the market and on who asked before. Nobody can say it in advance.</li>
          <li>The contract is audited internally; an external audit will be commissioned once funding is available.</li>
        </ul></div>
        <p class="pg-foot">Release contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink> · Price reserve <RouterLink class="mono" :to="`/address/${info.reserve}`">{{ short(info.reserve, 8, 6) }}</RouterLink> · Read at block {{ group(info.block) }}</p>
      </section>
    </template>
  </div>
</div>
</template>

<style scoped>
.rl-soon { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 28px 56px; padding: 34px 36px; align-items: start; }
.rl-soon h2 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); }
.rl-soon p { max-width: 60ch; margin: 14px 0 0; color: var(--t2); font-size: var(--fs-body); line-height: var(--lh-body); text-wrap: pretty; }
.rl-soon dd { max-width: 40ch; }
.rl-net { display: flex; align-items: center; justify-content: space-between; gap: 16px 24px; }
.rl-net .btn { flex: none; }
.rl-why { margin: 8px 0 0; }
.rl-pick { padding: 4px; }
.rl-pick button { height: 44px; }
.rl-plan { padding: 26px 26px 8px; }
.rl-big { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 16px; }
.rl-big b { font: 500 var(--fs-h1)/1 var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; }
.rl-big span { color: var(--t2); font-size: var(--fs-body); }
/* the grant as one line over its days: what is released is filled, what is still to come is the open line */
.rl-chart { position: relative; height: 176px; margin-top: 44px; border-bottom: 1px solid var(--hair-2); }
.rl-chart svg { display: block; width: 100%; height: 100%; overflow: visible; }
.rl-chart .past { fill: rgba(169, 233, 201, .2); }
.rl-chart .all { fill: none; stroke: #a9e9c9; stroke-width: 1.6; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.rl-now { position: absolute; top: -10px; bottom: 0; width: 1px; background: var(--t1); }
.rl-now em { position: absolute; bottom: 100%; left: 0; padding-bottom: 5px; color: var(--t1); font: 500 var(--fs-small)/1 var(--font); font-style: normal; white-space: nowrap; }
.rl-now em.mid { transform: translateX(-50%); }
.rl-now em.end { left: auto; right: 0; }
.rl-axis { display: flex; justify-content: space-between; gap: 16px; padding: 12px 0 16px; color: var(--t2); font-size: var(--fs-small); }
.rl-axis span:last-child { text-align: right; }
.rl-axis small { display: block; margin-top: 2px; color: var(--t3); font-size: var(--fs-small); }
.rl .rl-rows { margin: 0 26px; }
.rl-rows small { display: block; margin-top: 2px; color: var(--t3); font-size: var(--fs-small); font-weight: 400; }
/* the open table is long: the panel beside it keeps its own height */
.rl .pg-deal:has(.rl-days[open]) { align-items: start; }
.rl-one { white-space: nowrap; }
.rl-rows .rs { max-width: 300px; margin-left: auto; }
.rl-days { margin: 0 26px 22px; font-size: var(--fs-small); }
.rl-days summary { padding: 14px 0; color: var(--t1); font-weight: 500; cursor: pointer; }
.rl-days table { width: 100%; border-collapse: collapse; }
.rl .rl-days :is(th, td) { padding: 9px 0; border-top: 1px solid var(--hair); text-align: left; font-variant-numeric: tabular-nums; background: none; }
.rl-days th { color: var(--t3); font-weight: 500; }
.rl-days .r { text-align: right; }
.rl-days td { color: var(--t3); }
.rl-days tr.done td { color: var(--t1); }
.rl-days .pg-small { margin-top: 12px; }
.rl-can { display: grid; gap: 4px; }
.rl-can span { color: var(--t2); font-size: var(--fs-small); }
.rl-can b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.rl-can b i { font: 500 var(--fs-body) var(--font); letter-spacing: var(--ls-body); color: var(--t3); }
.rl .rl-all { align-self: flex-start; min-height: 40px; margin: -8px 0; }
.rl-check { display: flex; gap: 12px; align-items: flex-start; padding: 6px 0; cursor: pointer; font-size: var(--fs-small); color: var(--t1); font-weight: 500; }
.rl-check input { flex: none; width: 20px; height: 20px; margin: 0; accent-color: #0c5f5a; }
.rl-check small { display: block; margin-top: 3px; color: var(--t3); font-size: var(--fs-small); font-weight: 400; line-height: var(--lh-small); }
.rl .pg-amount.rl-price { height: 56px; }
.pg-msg.bad { background: var(--bad-soft); color: var(--t1); }
.pg-msg.ok { background: var(--ok-soft); }
.pg-msg a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
.rl-owed { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 44px; align-items: center; padding: 26px; }
.rl-owed h3, .rl-back h3 { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.rl-owed p:not(.pg-msg), .rl-back p:not(.pg-msg, .pg-small) { max-width: 60ch; margin: 8px 0 0; color: var(--t2); font-size: var(--fs-body); line-height: var(--lh-body); text-wrap: pretty; }
.rl-owed form, .rl-offer form { display: flex; gap: 8px; align-items: center; }
.rl .rl-owed form input, .rl .rl-offer form input { min-width: 0; padding: 0 16px; border: 1px solid var(--border-strong); border-radius: 14px; background: rgba(2, 14, 13, .35); color: var(--t1); font: 400 var(--fs-small) var(--mono); }
.rl .rl-owed form input::placeholder, .rl .rl-offer form input::placeholder { color: var(--t3); opacity: 1; }
.rl .rl-owed form input:focus-visible, .rl .rl-offer form input:focus-visible { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.rl .rl-owed form input { flex: 1; height: 48px; }
.rl .rl-owed form .btn { height: 48px; justify-content: center; }
.rl-owed .pg-msg { grid-column: 1 / -1; }
.rl-move { display: flex; align-items: center; justify-content: space-between; gap: 12px 24px; padding: 16px 26px; border-bottom: 1px solid var(--hair); color: var(--t2); font-size: var(--fs-small); }
.rl-move .btn { flex: none; }
.rl-said { margin: 14px 26px; }
.rl-req { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.3fr) minmax(0, 1.1fr) 112px; gap: 12px 24px; align-items: center; padding: 16px 26px; border-top: 1px solid var(--hair); }
.rl-req:first-child { border-top: 0; }
.rl-req b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.rl-req b i { font: 500 var(--fs-mono) var(--mono); letter-spacing: 0; color: var(--t3); }
.rl-req small { display: block; margin-top: 5px; color: var(--t3); font-size: var(--fs-small); }
.rl-req small a { color: inherit; }
.rl-offer { color: var(--t2); font-size: var(--fs-small); }
.rl .rl-offer .pg-link { margin: 0 14px 0 0; }
.rl .rl-offer form input { width: 92px; height: 40px; padding: 0 12px; }
.rl-btn { text-align: right; font-size: var(--fs-small); }
.rl-back { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px 56px; padding: 28px 30px 30px; }
.rl-back .pg-rows { margin-top: 20px; }
.rl-give { display: grid; gap: 14px; align-content: start; }
.rl-give .field { margin: 0; }
.rl-pays { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px 16px; color: var(--t2); font-size: var(--fs-small); }
.rl-pays b { color: var(--t1); font-weight: 600; font-variant-numeric: tabular-nums; }
.rl .pg-link { min-height: 40px; }
@media (max-width: 1020px) {
  .rl-soon, .rl-back, .rl-owed { grid-template-columns: minmax(0, 1fr); }
  .rl-req { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .rl-soon, .rl-back { padding: 22px 18px; }
  .rl-owed { padding: 20px 18px; }
  .rl-net, .rl-move { flex-direction: column; align-items: stretch; }
  .rl-net .btn, .rl-move .btn { justify-content: center; height: 44px; }
  .rl-plan { padding: 20px 18px 4px; }
  .rl-chart { height: 132px; }
  .rl .rl-rows, .rl-days { margin-inline: 18px; }
  .rl-move { padding: 14px 18px; }
  .rl-said { margin-inline: 18px; }
  .rl-req { grid-template-columns: minmax(0, 1fr); padding: 16px 18px; }
  .rl-btn { text-align: left; }
  .rl-btn .btn { width: 100%; height: 44px; justify-content: center; }
  .rl-owed form { flex-direction: column; align-items: stretch; }
  .rl .rl-owed form input { flex: none; }
}
</style>
