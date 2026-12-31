<script setup>
// Stake & earn (OysBioHolderStaking): any holder stakes OYS in a plan, from flexible at 5% (unstake any time) to locked for 2
// years at 12%, and earns per second from the reward pool. These plans run on the Testnet. On Mainnet everybody earns one rate,
// 7% a year, inside the release contract that is installed before the listing: until then the page says only that.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { encodeFunctionData, formatEther } from 'viem';
import Icon from '../components/Icon.vue';
import TermPicker from '../components/TermPicker.vue';
import RewardSplit from '../components/RewardSplit.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { fundsMismatch } from '../lib/pins.js';
import { isTestnet, sym } from '../lib/store.js';
import { dateText, lockText, short } from '../lib/format.js';
import { EARN_ABI } from '../lib/earn-core.js';
import { GHAI_PAGE, coins, rateNote, rateOf, rateSpan } from '../lib/ghai-core.js';
import { splitOf } from '../lib/ghai-client.js';
import { typedNumber, typedUnits } from '../lib/amount.js';
import { everySeen, clearSeen } from '../lib/seen.js';

// Testnet: the earlier Stake & earn contracts that still hold stakes of testers (registry "holderStakingPrevious")
const BEFORE = ['0xfec39a67fd2266abe870fb94f03750d898c785af', '0x36ae9c42fdcde5d0644871ef96fb536d55443699', '0x0d84ab536b2dda15b7e8f96d13a288f82d8b61a1'];

const info = ref(null);
const error = ref('');
const mine = ref(null);
const mineFailed = ref(false); // the stakes could not be read: that is not "no stakes"
let mineOf = null;
const busy = ref('');
const msg = ref('');
const paid = ref(null); // the parts of the reward the last transaction paid, from its receipt
const amount = ref('');
const plan = ref(0);
const balance = ref(null);
const now = ref(Date.now() / 1000);
const S = computed(() => (info.value && info.value.symbol) || sym());
const fmt = (v, d = 2) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
const planName = (p) => (p.lockDays ? `Locked ${lockText(p.lockDays)}` : 'Flexible');
const open = computed(() => (info.value ? info.value.plans.filter((p) => p.open) : []));
const chosen = computed(() => (info.value ? info.value.plans.find((p) => p.id === plan.value) : null));
// Since contract version 1.3.0 a part of every reward goes to GHAI. null: a contract without it, and the page is as it was. Every large
// figure is what the person gets; the whole and the part of GHAI stand beside it (RewardSplit).
const ghai = computed(() => (info.value && info.value.ghai) || null);
const rate = computed(() => rateOf(chosen.value));
const typed = computed(() => typedNumber(amount.value));
const perYear = computed(() => (typed.value * rate.value.you) / 100);
const perYearGhai = computed(() => (typed.value * rate.value.ghai) / 100);
const lowHigh = computed(() => { const v = open.value.map((p) => rateOf(p).you); return v.length ? [Math.min(...v), Math.max(...v)] : [3.75, 9]; });
// while the answer is on its way the page already names the rates after the part for GHAI
const afterGhai = computed(() => !info.value || !!ghai.value);
const room = computed(() => (info.value ? Number(info.value.cap) - Number(info.value.totalStaked) : 0));
const valid = computed(() => info.value && typedUnits(amount.value) != null && typed.value >= Number(info.value.minStake) && typed.value <= room.value && chosen.value && chosen.value.open);
const unlockOn = (days) => dateText(now.value + days * 86400);
// The plan rows: flexible first, then the locks; each says when a stake made today unlocks.
const planOptions = computed(() => (info.value ? info.value.plans.map((p) => ({
  key: p.id, kicker: p.lockDays ? 'Lock' : '', label: p.lockDays ? lockText(p.lockDays) : 'Flexible', rate: rateOf(p).you, rest: rateOf(p).ghai, note: rateNote(p),
  foot: !p.open ? 'Closed to new stakes' : p.lockDays ? (info.value.paused ? `Unstake ${lockText(p.lockDays)} after staking` : `Unlocks ${unlockOn(p.lockDays)}`) : 'Unstake any time',
  disabled: !p.open, attrs: { 'data-plan': p.id },
})) : []));
// before the opening on the mainnet: paused and never used
const notOpen = computed(() => !!info.value && info.value.paused && !isTestnet() && Number(info.value.totalStaked) === 0);
const capShare = computed(() => (info.value && Number(info.value.cap) > 0 ? Math.min(1, Number(info.value.totalStaked) / Number(info.value.cap)) : 0));
// Rewards grow per second on the page between refreshes.
const loadedAt = ref(Date.now() / 1000);
const grown = (p) => (p.closed ? 0 : p.perSecond * Math.max(0, now.value - loadedAt.value));
const partBps = (p, k) => (p.split && p.aprBps ? p.split[k] / p.aprBps : 0);
const live = (p) => (p.rewards ? Number(p.rewards.toAccount) + grown(p) * partBps(p, 'toAccountBps') : Number(p.pending) + grown(p));
const liveGhai = (p) => (p.rewards ? Number(p.rewards.toGhai) + grown(p) * partBps(p, 'toGhaiBps') : 0);
// the reward pool cannot pay all of it now: what a claim brings, as the contract says
const short_ = (p) => !!p.pays && Number(p.pays.reward) < Number(p.rewards.reward);
const lockShare = (p) => (p.lockUntil > p.start ? Math.min(1, Math.max(0, (now.value - p.start) / (p.lockUntil - p.start))) : 1);
const posPlan = (p) => {
  const d = Math.round((p.lockUntil - p.start) / 86400);
  return d > 0 ? `Locked ${lockText(d)}` : 'Flexible';
};

async function load() {
  try {
    info.value = await api('/earn');
    error.value = '';
    if (info.value.enabled && !info.value.plans.some((p) => p.id === plan.value && p.open) && open.value.length) plan.value = open.value[0].id;
    await loadMine();
  } catch (e) {
    if (!info.value) error.value = e.message;
  }
}
async function loadMine() {
  if (!info.value || !info.value.enabled || !wallet.account) { mine.value = null; balance.value = null; return; }
  // the account as it was when this started (a disconnect meanwhile must not ask for /address/null)
  const who = wallet.account;
  if (mineOf !== who) { mine.value = null; mineFailed.value = false; mineOf = who; }
  let got;
  try {
    got = await api(`/earn/account/${who}`);
  } catch (e) {
    if (wallet.account === who) mineFailed.value = true;
    throw e;
  }
  if (wallet.account !== who) return; // a late answer for the account before
  mine.value = got;
  mineFailed.value = false;
  loadedAt.value = Date.now() / 1000;
  try {
    const a = await api(`/address/${who}`);
    balance.value = Number(formatEther(BigInt(a.balance || '0')));
  } catch {
    balance.value = null;
  }
}
// Leaves 0.5 of the coin for gas.
function useMax() {
  if (balance.value == null) return;
  const m = Math.max(0, Math.floor((balance.value - 0.5) * 100) / 100);
  amount.value = String(Math.min(m, room.value));
}
// A wallet estimates gas at the last block; by the time the transaction is mined more rewards have
// accrued and the contract writes more storage, so a bare estimate can run out of gas. Fixed limits
// with room (only the gas used is paid).
// A contract with a GHAI pool wants 100,000 gas left when it pays that pool, so nothing below 500,000 there.
const GAS = { Stake: 300000n, Claim: 200000n, Unstake: 250000n };
const gasFor = (label) => (ghai.value && label !== 'Stake' ? 500000n : GAS[label]);
async function tx(label, data, value = 0n) {
  const me = wallet.account; // the account at the click
  busy.value = label;
  msg.value = '';
  paid.value = null;
  try {
    // the contract must be the one built into the page for this chain
    const bad = fundsMismatch((await network()).chainId, 'earn', info.value.address);
    if (bad) throw new Error(bad);
    const h = await sendTransaction({ to: info.value.address, data, value, gas: gasFor(label), expect: me });
    msg.value = 'Waiting for the transaction…';
    const r = mustSucceed(await waitForReceipt(h), 'The transaction failed on the chain. Only the network fee was paid.');
    if (label === 'Stake') amount.value = '';
    const got = splitOf(r, info.value.address);
    await load();
    msg.value = `${label}: done.${got ? (label === 'Unstake' ? ` Your stake and ${coins(got.toAccount)} ${S.value} of rewards arrived in your wallet.` : ` ${coins(got.toAccount)} ${S.value} arrived in your wallet.`) : ''}`;
    paid.value = got;
  } catch (e) {
    if (e.unsure && label === 'Stake') amount.value = ''; // it may be on its way: not one press away from a second stake
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// the rate shown is the least the contract may give; a rate lowered in between makes the stake revert
const stake = () => valid.value && tx('Stake', encodeFunctionData({ abi: EARN_ABI, functionName: 'stake', args: [BigInt(plan.value), BigInt(chosen.value.aprBps)] }), typedUnits(amount.value));
const claim = (p) => tx('Claim', encodeFunctionData({ abi: EARN_ABI, functionName: 'claim', args: [BigInt(p.id)] }));
const unstake = (p) => tx('Unstake', encodeFunctionData({ abi: EARN_ABI, functionName: 'unstake', args: [BigInt(p.id)] }));
async function onConnect() {
  try { await connect(); await loadMine(); } catch (e) { msg.value = walletError(e); }
}
let t1;
let t2;
onMounted(async () => {
  await restoreAccount().catch(() => {});
  await load();
  t1 = everySeen(load, 15000);
  t2 = setInterval(() => { now.value = Date.now() / 1000; }, 1000);
});
onBeforeUnmount(() => { clearSeen(t1); clearInterval(t2); });
watch(() => wallet.account, () => loadMine().catch(() => {}));
</script>

<template>
<div>
    <PageHead art="earn" :crumbs="['Stake']" title="Stake & earn" quiet="second by second." :sub="notOpen ? 'One target rate, 7% a year from the reward pool and not guaranteed, on everything you keep in the release contract. It starts with the listing, planned for 1 July 2027.' : afterGhai ? `Target rates from the reward pool, not guaranteed: ${lowHigh[0]}% a year with unstake any time, up to ${lowHigh[1]}% for a long lock. This is what you get after the part for GHAI. The chain creates no new coins.` : `Target rates from the reward pool, not guaranteed: 5% a year with unstake any time, up to 12% for a 2-year lock. The chain creates no new coins.`" />
    <div class="wrap desk pg-wrap">
    <Loading v-if="!info && !error" />
    <ErrorState v-else-if="error" :message="error" />
    <section v-else-if="!info.enabled" class="card pg-na"><Spot k="lock" /><div><h3>Stake & earn is not running here</h3><p>{{ info.reason }}</p></div></section>
    <template v-else-if="notOpen">
      <section class="card ea-soon" aria-label="Stake and earn on Mainnet" data-test="earn-soon">
        <div class="ea-rate"><b>7%</b><span>a year target, one rate for everybody</span></div>
        <div>
          <div class="notice warn"><b>Not open yet.</b> Nothing can be staked on Mainnet today. Staking opens with the release contract, which is installed before the listing and after an external audit. The contract is audited internally; the external audit will be commissioned once funding is available.</div>
          <dl class="pg-rows">
            <div><dt>Buyers of both sales</dt><dd>Staked from the first day, the parts still to be released included</dd></div>
            <div><dt>Other holders</dt><dd>Can put {{ S }} in at any time once it is open</dd></div>
            <div><dt>Rewards</dt><dd>Counted every second, from the Holder staking allocation of 10,000,000 {{ S }}; no new coins</dd></div>
            <div><dt>Taking it out</dt><dd>Ask at any time. It leaves when the market has room, buyers of the sales first</dd></div>
            <div><dt>Your grant</dt><dd>What is released when, and payment, on the page <RouterLink to="/release">Token release</RouterLink></dd></div>
          </dl>
          <p class="pg-small">The rate is a target paid from the reward pool, not guaranteed.</p>
        </div>
      </section>
    </template>
    <template v-else>
      <div class="pg-deal">
        <section class="card pg-win" aria-label="Plans">
          <div class="card-h"><h2>Plans</h2><span class="tag-r">Minimum {{ fmt(info.minStake, 0) }} <i class="sy">{{ S }}</i></span></div>
          <TermPicker v-model="plan" :options="planOptions" label="Plan" />
          <p class="pg-cap">Your target rate is fixed the moment you stake. Rewards count every second and can be claimed at any time, also during a lock.</p>
        </section>

        <section class="card iv pg-act" aria-label="Stake">
          <div class="field"><span>Amount to stake</span>
            <div class="pg-amount"><input v-model="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount to stake" data-test="amount"><em>{{ S }}</em></div>
          </div>
          <div class="ea-hint">
            <span>At least {{ fmt(info.minStake, 0) }} {{ S }}<template v-if="room < Number(info.cap)"> · {{ fmt(room, 0) }} {{ S }} of room left</template></span>
            <span v-if="balance != null">Balance {{ fmt(balance, 2) }} {{ S }} <button class="pg-link" type="button" @click="useMax">Use max</button></span>
          </div>
          <div class="ea-est" aria-live="polite">
            <span>Target reward, about</span>
            <b>{{ fmt(perYear, perYear >= 1000 ? 0 : 2) }} <i>{{ S }} a year</i></b>
            <RewardSplit v-if="ghai && chosen" :total="perYear > 0 ? `${coins(perYear + perYearGhai)} ${S}` : `${rate.total}%`" :ghai="perYear > 0 ? `${coins(perYearGhai)} ${S}` : `${rate.ghai}%`" :share="rate.ghai / rate.total" />
          </div>
          <dl class="pg-rows">
            <div><dt>Per day</dt><dd>{{ fmt(perYear / 365, 4) }} {{ S }}</dd></div>
            <div><dt>Plan</dt><dd>{{ chosen ? `${planName(chosen)}, ${rate.you}%` : '—' }}</dd></div>
            <div><dt>Unstake</dt><dd>{{ chosen && chosen.lockDays ? (info.paused ? `${lockText(chosen.lockDays)} after staking` : `from ${unlockOn(chosen.lockDays)}`) : 'any time' }}</dd></div>
          </dl>
          <div class="pg-do">
            <button v-if="!wallet.account" class="btn primary pg-cta" type="button" :disabled="!hasWallet()" @click="onConnect">Connect wallet</button>
            <button v-else class="btn primary pg-cta" type="button" :disabled="!!busy || !valid || info.paused" data-test="stake" @click="stake">{{ info.paused ? 'New stakes are paused' : `Stake ${typed ? fmt(typed) : ''} ${S}` }}</button>
            <p v-if="!wallet.account && !hasWallet()" class="pg-small">Install a wallet such as OysBio Wallet to stake.</p>
            <div v-if="msg" class="pg-msg" data-test="msg">{{ msg }}<RewardSplit v-if="paid" :total="`${coins(paid.reward)} ${S}`" :ghai="`${coins(paid.toGhai)} ${S}`" /><small v-if="paid && paid.waits" class="ea-wait">The part for GHAI waits in the contract and is sent on later. Yours is paid in full.</small></div>
          </div>
        </section>
      </div>

      <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Stakes and rewards are test coins with no value. The staking contract is audited internally; an external audit will be commissioned once funding is available.</div>
      <div v-if="isTestnet()" class="notice" data-test="earn-before"><b>Staked before 28 December 2026?</b> That stake is still in its earlier contract, on its old terms, and can be claimed or unstaked there: <template v-for="(a, i) in BEFORE" :key="a"><template v-if="i"> or </template><RouterLink class="mono" :to="`/address/${a}`">{{ short(a, 8, 6) }}</RouterLink></template>.</div>
      <div v-if="info.paused" class="notice warn"><b>New stakes are paused.</b> Unstaking and claiming still work.</div>

      <div class="card pg-stats">
        <div class="pg-stat"><span>Total staked</span><b>{{ fmt(info.totalStaked, 0) }} <i>{{ S }}</i></b><span class="pg-meter" aria-hidden="true"><i :style="{ width: `${capShare * 100}%` }"></i></span><small>of the {{ fmt(info.cap, 0) }} {{ S }} cap</small></div>
        <div class="pg-stat"><span>Reward pool</span><b>{{ fmt(info.rewardPool, 0) }} <i>{{ S }}</i></b><small>{{ info.poolYears == null ? 'nothing staked yet' : `about ${fmt(info.poolYears, 1)} years at today's stakes` }}</small></div>
        <div class="pg-stat"><span>Rewards paid</span><b>{{ ghai ? coins(ghai.toAccounts) : fmt(info.totalPaid, info.totalPaid < 1 ? 4 : 0) }} <i>{{ S }}</i></b><small v-if="!ghai">since the start</small><RewardSplit v-else :total="`${coins(ghai.rewards)} ${S}`" :ghai="`${coins(ghai.toGhai)} ${S}`" /><small v-if="ghai && Number(ghai.waiting) > 0" data-test="ghai-waits">{{ coins(ghai.waiting) }} {{ S }} of it wait here to be sent on</small></div>
        <div class="pg-stat"><span>Target rates</span><b>{{ open.length ? `${rateSpan(open)}%` : '—' }}</b><small>{{ ghai ? `a year to you, by plan; ${rateSpan(open, 'total')}% in total` : 'a year, by plan' }}</small></div>
      </div>

      <section class="card">
        <div class="pg-h"><h2>Your stakes</h2><span v-if="wallet.account" class="sub mono">{{ short(wallet.account, 8, 6) }}</span></div>
        <p v-if="!wallet.account" class="pg-empty"><Spot k="wallet" />Connect your wallet to see your stakes.</p>
        <p v-else-if="!mine" class="pg-empty" role="status">{{ mineFailed ? 'Your stakes could not be read just now. This page tries again by itself.' : 'Reading your stakes…' }}</p>
        <p v-else-if="!mine.positions.length" class="pg-empty"><Spot k="empty" /><b>No stakes yet</b>Choose a plan above to make the first one.</p>
        <div v-else class="ea-list">
          <div v-for="p in mine.positions" :key="p.id" class="ea-pos" :data-pos="p.id">
            <div class="ea-amt"><b>{{ fmt(p.amount) }} <i>{{ S }}</i></b><small>{{ posPlan(p) }} · {{ rateOf(p).you }}% · since {{ dateText(p.start) }}</small></div>
            <div class="ea-earned"><span data-test="earned">+{{ fmt(live(p), 6) }} {{ S }}</span><small>{{ p.closed ? 'unstaked, reward owed' : ghai ? 'yours, counting every second' : 'earned, counting every second' }}</small><RewardSplit v-if="p.rewards" class="ea-ghai" :ghai="`${coins(liveGhai(p))} ${S}`" /><small v-if="short_(p)" data-test="pays-now">The reward pool can pay {{ coins(p.pays.toAccount) }} {{ S }} now. The rest stays owed to you.</small></div>
            <div class="ea-lock">
              <span class="pg-meter" aria-hidden="true"><i :style="{ width: `${(p.closed ? 1 : lockShare(p)) * 100}%` }"></i></span>
              <small>{{ p.closed ? 'Stake returned' : p.unlocked ? (p.lockUntil > p.start ? `Unlocked since ${dateText(p.lockUntil)}` : 'Flexible: unstake any time') : `Locked until ${dateText(p.lockUntil)}` }}</small>
            </div>
            <div class="ea-btns">
              <button class="btn" type="button" :disabled="!!busy || live(p) <= 0" :data-claim="p.id" @click="claim(p)">Claim</button>
              <button v-if="!p.closed" class="btn" type="button" :disabled="!!busy || !p.unlocked" :data-unstake="p.id" @click="unstake(p)">Unstake</button>
            </div>
          </div>
        </div>
      </section>

      <section class="card pg-help">
        <div>
          <h3>How it works</h3>
          <ol>
            <li><b>Choose a plan</b>Flexible can be unstaked at any moment; a locked plan pays more and can be unstaked after its lock.</li>
            <li><b>Stake</b>Your target rate is fixed when you stake. A later change of the rates only applies to new stakes.</li>
            <li><b>Earn</b>Rewards are counted per second and can be claimed any time, also while the stake is locked.</li>
          </ol>
        </div>
        <div>
          <h3>Good to know</h3>
          <ul>
            <li>Rewards come from the staking rewards pool, which is kept apart from the stakes: a stake is never used to pay a reward. If the pool runs short, your reward stays owed to you and is paid once the pool is refilled.</li>
            <li v-if="ghai">{{ ghai.shareBps / 100 }}% of every reward goes to <a :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a>, the health programme of the OysBio Foundation. It is taken when the reward is paid, and the large figures here are what you get after it. Your stake is never cut.</li>
            <li>The rate is a target from the reward pool, not guaranteed. The program can end with at least 30 days of notice, and never before a lock ends.</li>
          </ul>
        </div>
        <p class="pg-foot">Contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink> · API <code>GET /api/earn</code>, <code>GET /api/earn/account/&lt;address&gt;</code></p>
      </section>
    </template>
    </div>
  </div>
</template>

<style scoped>
.ea-soon { display: grid; grid-template-columns: minmax(220px, 1fr) minmax(0, 2fr); gap: 28px 56px; padding: 34px 36px; align-items: start; }
.ea-soon .notice { margin: 0 0 18px; }
.ea-soon .pg-small { margin: 16px 0 0; }
.ea-soon .pg-rows dd { max-width: 46ch; }
.ea-rate b { display: block; font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); color: var(--t1); }
.ea-rate span { display: block; margin-top: 14px; color: var(--t2); font-size: var(--fs-body); }
@media (max-width: 900px) { .ea-soon { grid-template-columns: minmax(0, 1fr); padding: 24px 20px; } .ea-rate b { font-size: var(--fs-h1); } }
.ea-hint { display: flex; justify-content: space-between; gap: 4px 16px; flex-wrap: wrap; margin-top: -4px; color: var(--t3); font-size: var(--fs-small); }
.ea-est { display: grid; gap: 4px; margin-top: 8px; }
.ea-est > span { font-size: var(--fs-small); color: var(--t2); }
.ea-est > b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ea-est > b i { font: 500 var(--fs-body) var(--font); font-style: normal; letter-spacing: var(--ls-body); color: var(--t3); }
.ea-list { display: grid; }
.ea-pos { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr) minmax(0, 1.1fr) auto; gap: 14px 24px; align-items: center; padding: 18px 26px; border-top: 1px solid var(--hair); }
.ea-pos:first-child { border-top: 0; }
.ea-pos small { display: block; margin-top: 5px; color: var(--t3); font-size: var(--fs-small); }
.ea-amt b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.ea-amt b i { font: 500 var(--fs-mono) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.ea-earned > span:first-child { font: 500 var(--fs-small)/var(--lh-small) var(--mono); color: #d3f5e3; font-variant-numeric: tabular-nums; }
.ea-lock .pg-meter { margin: 0; }
.ea-pos .ea-ghai { margin-top: 3px; }
.pg-msg .rs { margin-top: 5px; }
.ea-wait { display: block; margin-top: 5px; }
.ea-btns { display: flex; gap: 8px; }
@media (max-width: 900px) {
  .ea-pos { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .ea-btns { justify-content: flex-end; }
}
@media (max-width: 720px) {
  .ea-pos { grid-template-columns: minmax(0, 1fr); padding: 18px; }
  .ea-btns { justify-content: stretch; }
  .ea-btns .btn { flex: 1; justify-content: center; }
  .ea-est > b { font-size: var(--fs-h2); }
}
</style>
