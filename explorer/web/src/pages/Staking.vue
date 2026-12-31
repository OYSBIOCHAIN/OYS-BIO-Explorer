<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { encodeFunctionData, isAddress } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import TermPicker from '../components/TermPicker.vue';
import RewardSplit from '../components/RewardSplit.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { fundsMismatch } from '../lib/pins.js';
import { isTestnet, sym, toast } from '../lib/store.js';
import { group, short, utc, dateText, validatorName } from '../lib/format.js';
import { STAKING_ABI } from '../lib/staking-core.js';
import { GHAI_PAGE, coins, rateNote, rateOf, rateSpan } from '../lib/ghai-core.js';
import { splitOf } from '../lib/ghai-client.js';
import { typedNumber, typedUnits } from '../lib/amount.js';
import { everySeen, clearSeen } from '../lib/seen.js';

const info = ref(null);
const error = ref('');
const mine = ref(null);
const busy = ref('');
const msg = ref('');
const paid = ref(null); // the parts of the reward the last transaction paid, from its receipt
const form = ref({ signer: '', name: '', amount: '', term: -1 });
const topUp = ref('');
const relockTerm = ref(-1);
const terms = computed(() => (info.value && info.value.params && info.value.params.terms) || []);
const termText = (t) => (t.days >= 365 ? `${Math.round(t.days / 365)} year${Math.round(t.days / 365) > 1 ? 's' : ''}` : `${Math.round(t.days / 30.4)} months`);
const now = () => Date.now() / 1000;
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
const S = computed(() => (info.value && info.value.symbol) || sym());
const fmt = (v, d = 2) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
const apr = computed(() => (info.value && info.value.params ? info.value.params.aprBps / 100 : 0));
const minStake = computed(() => (info.value && info.value.params ? Number(info.value.params.minStake) : 0));
// Rewards count at most rewardCap of a stake (OysBioValidatorStaking 1.2.0).
const rewardCap = computed(() => (info.value && info.value.params && Number(info.value.params.rewardCap) > 0 ? Number(info.value.params.rewardCap) : Infinity));
// Since contract version 1.5.0 a part of every reward goes to GHAI. null: a contract without it, and the page is as it was. Every large
// figure is what the validator gets; the whole and the part of GHAI stand beside it (RewardSplit).
const ghai = computed(() => (info.value && info.value.ghai) || null);
const perYearAt = (stake, t, part = 'you') => (Math.min(Number(stake), rewardCap.value) * rateOf(t)[part]) / 100;
const short_ = computed(() => !!(mine.value && mine.value.pays) && Number(mine.value.pays.reward) < Number(mine.value.rewards.reward));
const STATUS_TEXT = {
  Pending: 'Waiting for approval', Active: 'Active, earning', Jailed: 'Jailed, not earning', Exiting: 'Leaving (unbonding)', Rejected: 'Not accepted', Withdrawn: 'Stake returned',
};
const statusClass = (s) => ({ Active: 'ok', Jailed: 'warn', Pending: 'info', Exiting: 'warn', Rejected: 'bad', Withdrawn: '' })[s] || '';

// The term rows: length, yearly rate and what a full bond earns in a year.
const termOptions = computed(() => terms.value.map((t) => ({
  key: t.term, kicker: 'Lock', label: termText(t), rate: rateOf(t).you, rest: rateOf(t).ghai, note: rateNote(t),
  foot: `${group(Math.round(perYearAt(minStake.value, t)))} ${S.value} a year`,
  attrs: { 'data-term': t.term },
})));
const chosenTerm = computed(() => terms.value.find((t) => t.term === form.value.term) || null);
const stakeBase = computed(() => Math.max(typedNumber(form.value.amount), minStake.value));

async function load() {
  try {
    info.value = await api('/staking');
    error.value = '';
    await loadMine();
  } catch (e) {
    if (!info.value) error.value = e.message;
  }
}
// 'read' once the answer is there: before that nobody is told that this account has no validator
const mineState = ref('wait');
let mineOf = null;
async function loadMine() {
  const who = wallet.account;
  if (mineOf !== who) { mine.value = null; mineState.value = 'wait'; mineOf = who; }
  if (!info.value || !info.value.enabled || !who) return;
  try {
    const m = await api(`/staking/operator/${who}`);
    if (wallet.account !== who) return; // a late answer for the account before
    mine.value = m.status === 'None' ? null : m;
    mineState.value = 'read';
  } catch {
    if (wallet.account === who && mineState.value !== 'read') mineState.value = 'failed';
  }
}
async function useWallet() {
  try {
    await connect();
    await loadMine();
  } catch (e) {
    toast(walletError(e));
  }
}
async function tx(label, to, data, value = 0n) {
  const me = wallet.account; // the account at the click
  busy.value = label;
  msg.value = '';
  paid.value = null;
  try {
    // the contract must be the one built into the page for this chain
    const bad = fundsMismatch((await network()).chainId, 'staking', to);
    if (bad) throw new Error(bad);
    // a claim also pays the GHAI pool, for which the contract wants a reserve of gas: a fixed limit with room (only the gas used is paid)
    const h = await sendTransaction({ to, data, value, expect: me, ...(ghai.value && label === 'Claim' && { gas: 500000n }) });
    msg.value = 'Waiting for the transaction…';
    const r = mustSucceed(await waitForReceipt(h), 'The transaction failed on the chain. Only the network fee was paid.');
    paid.value = splitOf(r, to);
    msg.value = `${label}: done.${paid.value ? ` ${coins(paid.value.toAccount)} ${S.value} arrived in your wallet.` : ''}`;
    await load();
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const validForm = computed(() => isAddress(form.value.signer.trim()) && form.value.name.trim().length > 0 && form.value.name.trim().length <= 64 && typedUnits(form.value.amount) != null && typedNumber(form.value.amount) >= minStake.value && form.value.term >= 0);
function register() {
  if (!validForm.value) return;
  const data = encodeFunctionData({ abi: STAKING_ABI, functionName: 'register', args: [form.value.signer.trim(), form.value.name.trim(), BigInt(form.value.term), BigInt(chosenTerm.value ? chosenTerm.value.aprBps : 0)] }); // the rate shown is the least accepted
  tx('Registration', info.value.address, data, typedUnits(form.value.amount));
}
const call = (label, fn, value = 0n) => tx(label, info.value.address, encodeFunctionData({ abi: STAKING_ABI, functionName: fn, args: [] }), value);
function relock() {
  if (relockTerm.value < 0) return;
  tx('Relock', info.value.address, encodeFunctionData({ abi: STAKING_ABI, functionName: 'relock', args: [BigInt(relockTerm.value)] }));
}
const unlocked = computed(() => mine.value && mine.value.unlockAt && Date.now() / 1000 >= mine.value.unlockAt);
const canLeave = computed(() => mine.value && (mine.value.status === 'Pending' || !mine.value.lockUntil || now() >= mine.value.lockUntil));
// A relock may not end earlier than the current lock.
const relockOptions = computed(() => (mine.value ? terms.value.filter((t) => now() + t.days * 86400 >= (mine.value.lockUntil || 0) && t.term !== mine.value.term) : []));
// How far the running lock has gone, for the bar in "Your validator".
const lockShare = computed(() => {
  const m = mine.value;
  if (!m || !m.lockUntil || !m.activeSince || m.lockUntil <= m.activeSince) return null;
  return Math.min(1, Math.max(0, (now() - m.activeSince) / (m.lockUntil - m.activeSince)));
});

let timer = 0;
onMounted(async () => {
  form.value.amount = '';
  await load();
  if (info.value && info.value.enabled) {
    form.value.amount = String(minStake.value);
    form.value.term = terms.value.length ? terms.value[terms.value.length - 1].term : -1;
  }
  timer = everySeen(load, 15000);
  if (await restoreAccount()) await loadMine();
});
onBeforeUnmount(() => clearSeen(timer));
watch(() => wallet.account, () => loadMine());
</script>

<template>
<div>
    <PageHead art="staking" :crumbs="['Staking']" title="Validator staking" quiet="with your own node."
      :sub="`Bond ${info && info.enabled ? group(minStake) : '1,000,000'} ${S}, choose how long to lock it, pass the OysBio check and the validator vote, and earn a target ${terms.length ? terms.map((t) => rateOf(t).you + '%').join(', ') : 'reward rate'} a year on your stake, paid from the reward pool, not guaranteed.${ghai ? ' This is what you get after the part for GHAI.' : ''}`" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.enabled" class="card pg-na"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'Validator staking is not running on this server' : 'Validator staking runs on the testnet for now' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'The staking contract is audited internally. Validator staking on Mainnet opens after an external audit, which will be commissioned once funding is available. Its rewards start in month 19 after the listing, when both sales are fully released (planned for December 2028). The rules are the same on the testnet.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/staking`">Open testnet staking</a>
        </div>
      </section>
      <template v-else>
        <div class="pg-deal">
          <section class="card pg-win" data-test="terms" aria-label="Lock terms">
            <div class="card-h"><h2>Lock terms</h2><span class="tag-r">Minimum {{ group(minStake) }} <i class="sy">{{ S }}</i></span></div>
            <TermPicker v-model="form.term" :options="termOptions" label="Lock term" />
            <div v-if="chosenTerm" class="sk-sum">
              <div><span>Target reward a year</span><b>{{ group(Math.round(perYearAt(stakeBase, chosenTerm))) }} <i>{{ S }}</i></b></div>
              <div><span>Over the whole lock</span><b>{{ group(Math.round((perYearAt(stakeBase, chosenTerm) * chosenTerm.days) / 365)) }} <i>{{ S }}</i></b></div>
              <div><span>Lock ends</span><b>{{ termText(chosenTerm) }} <i>after activation</i></b></div>
              <div><span>Then unbonding</span><b>{{ fmt(info.params.unbondingDays, 0) }} days <i>to withdraw</i></b></div>
            </div>
            <div v-if="chosenTerm && ghai" class="sk-split"><RewardSplit :total="`${coins(perYearAt(stakeBase, chosenTerm, 'total'))} ${S} a year`" :ghai="`${coins(perYearAt(stakeBase, chosenTerm, 'ghai'))} ${S}`" :share="rateOf(chosenTerm).ghai / rateOf(chosenTerm).total" /></div>
            <p class="pg-cap">The longer the lock, the higher the target rate. The lock starts when your validator is activated, and the stake cannot leave before it ends.<template v-if="rewardCap !== Infinity"> Rewards count on up to {{ group(rewardCap) }} {{ S }}.</template></p>
          </section>

          <section class="card iv pg-act sk-mine" aria-label="Your validator">
            <div class="sk-h"><span>Your validator</span><span v-if="wallet.account" class="mono">{{ short(wallet.account, 6, 4) }}</span></div>
            <template v-if="!wallet.account">
              <h2>Connect the wallet that will own the stake</h2>
              <p>Rewards and the returned stake go to this address. You also need a validator node with its own signing key.</p>
              <div class="pg-do">
                <button v-if="hasWallet()" class="btn primary pg-cta" type="button" @click="useWallet">Connect wallet</button>
                <p v-else class="pg-small">Install a wallet such as OysBio Wallet to register.</p>
              </div>
            </template>
            <template v-else-if="mine">
              <div class="sk-owed"><span>Rewards to claim</span><b>{{ fmt(mine.rewards ? mine.rewards.toAccount : mine.pendingRewards, 4) }} <i>{{ S }}</i></b><RewardSplit v-if="mine.rewards && Number(mine.rewards.reward) > 0" :total="`${coins(mine.rewards.reward)} ${S}`" :ghai="`${coins(mine.rewards.toGhai)} ${S}`" :share="rateOf(mine).ghai / rateOf(mine).total" /><small v-if="short_" class="pg-small" data-test="pays-now">The reward pool can pay {{ coins(mine.pays.toAccount) }} {{ S }} now. The rest stays owed to you.</small></div>
              <dl class="pg-rows">
                <div><dt>Status</dt><dd><span class="pg-badge" :class="statusClass(mine.status)">{{ STATUS_TEXT[mine.status] || mine.status }}</span></dd></div>
                <div><dt>Stake</dt><dd>{{ fmt(mine.stake, 0) }} {{ S }}</dd></div>
                <div><dt>Lock term</dt><dd>{{ mine.termDays ? termText({ days: mine.termDays }) : '—' }}, target {{ rateOf(mine).you }}% a year</dd></div>
                <div><dt>Locked until</dt><dd>{{ mine.lockUntil ? dateText(mine.lockUntil) : 'starts at activation' }}</dd></div>
                <div><dt>Claimed so far</dt><dd>{{ fmt(mine.claimedParts ? mine.claimedParts.toAccount : mine.claimed, 4) }} {{ S }}<RewardSplit v-if="mine.claimedParts && Number(mine.claimedParts.toGhai) > 0" :ghai="`${coins(mine.claimedParts.toGhai)} ${S}`" /></dd></div>
              </dl>
              <span v-if="lockShare != null" class="pg-meter" aria-hidden="true"><i :style="{ width: `${lockShare * 100}%` }"></i></span>
              <p v-if="mine.status === 'Pending'" class="sk-p">Registered with signing key <span class="mono">{{ short(mine.signer, 10, 8) }}</span>. Next: OysBio checks the operator, then the validators vote the key in; earning starts when it is activated.</p>
              <p v-if="mine.status === 'Active' && mine.inSignerSet === false" class="sk-p t-warn">Your signing key is not in the validator set right now. Make sure your node is running and synced.</p>
              <p v-if="mine.unlockAt && mine.status === 'Exiting'" class="sk-p">The stake unlocks on {{ utc(mine.unlockAt) }}.</p>
              <div class="pg-do">
                <button class="btn primary pg-cta" type="button" :disabled="!!busy || Number(mine.pendingRewards) <= 0" @click="call('Claim', 'claim')">Claim rewards</button>
                <button v-if="['Exiting', 'Rejected'].includes(mine.status)" class="btn pg-cta" type="button" :disabled="!!busy || !unlocked" @click="call('Withdrawal', 'withdraw')">Withdraw stake</button>
                <template v-if="['Pending', 'Active', 'Jailed'].includes(mine.status)">
                  <div class="sk-row">
                    <div class="pg-amount sk-top"><input v-model="topUp" type="text" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Stake to add"><em>{{ S }}</em></div>
                    <button class="btn" type="button" :disabled="!!busy || !typedUnits(topUp)" @click="call('Add stake', 'addStake', typedUnits(topUp))">Add stake</button>
                  </div>
                  <button class="btn sk-leave" type="button" :disabled="!!busy || !canLeave" :title="canLeave ? '' : 'Locked until the term ends'" @click="call('Exit request', 'requestExit')">{{ canLeave ? 'Leave' : 'Leave after the lock ends' }}</button>
                </template>
              </div>
              <div v-if="['Active', 'Jailed'].includes(mine.status) && relockOptions.length" class="sk-relock">
                <span>Relock for a longer term, counted from now</span>
                <div class="sk-row">
                  <div class="pg-chips">
                    <button v-for="t in relockOptions" :key="t.term" type="button" :class="{ on: relockTerm === t.term }" @click="relockTerm = t.term">{{ termText(t) }} <b>{{ rateOf(t).you }}%</b></button>
                  </div>
                  <button class="btn" type="button" :disabled="!!busy || relockTerm < 0" @click="relock">Relock</button>
                </div>
              </div>
            </template>
            <p v-else-if="mineState !== 'read'" class="pg-small" role="status">{{ mineState === 'failed' ? 'Your validator could not be read just now. This page tries again by itself.' : 'Reading your validator…' }}</p>
            <template v-else>
              <label class="field"><span>Validator name</span><input v-model="form.name" maxlength="64" placeholder="The name shown on the explorer"></label>
              <label class="field"><span>Signing key of your node</span><input v-model="form.signer" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
              <p class="pg-small sk-tip">The address your node seals blocks with, not the address of this wallet.</p>
              <div class="field"><span>Stake</span>
                <div class="pg-amount"><input v-model="form.amount" type="text" inputmode="decimal" autocomplete="off" aria-label="Stake"><em>{{ S }}</em></div>
              </div>
              <dl class="pg-rows">
                <div><dt>Lock term</dt><dd>{{ chosenTerm ? `${termText(chosenTerm)}, ${rateOf(chosenTerm).you}%` : '—' }}</dd></div>
                <div><dt>Target reward a year, once active</dt><dd>{{ chosenTerm ? `${group(Math.round(perYearAt(stakeBase, chosenTerm)))} ${S}` : '—' }}</dd></div>
              </dl>
              <div class="pg-do">
                <button class="btn primary pg-cta" type="button" :disabled="!!busy || !validForm || info.paused" @click="register">{{ info.paused ? (isTestnet() ? 'Registration is paused' : 'Not open yet') : `Register and bond ${typedNumber(form.amount) ? fmt(typedNumber(form.amount)) : ''} ${S}` }}</button>
              </div>
            </template>
            <div v-if="msg" class="pg-msg" data-test="msg">{{ msg }}<RewardSplit v-if="paid" :total="`${coins(paid.reward)} ${S}`" :ghai="`${coins(paid.toGhai)} ${S}`" /><small v-if="paid && paid.waits" class="sk-wait">The part for GHAI waits in the contract and is sent on later. Yours is paid in full.</small></div>
          </section>
        </div>

        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Stakes and rewards are test coins with no value. The staking contract is audited internally; an external audit will be commissioned once funding is available.</div>
        <div class="notice" data-test="ghai-note"><b>Your reward.</b><template v-if="!ghai"> From the Network Launch, 25% of every reward goes to <a href="https://foundation.oys.bio/health">GHAI</a>, a health programme, and 75% to you; your bond is never cut.</template><template v-else>{{ ` ${ghai.shareBps / 100}` }}% of every reward goes to <a href="https://foundation.oys.bio/health">GHAI</a>, a health programme, and {{ 100 - ghai.shareBps / 100 }}% to you; your bond is never cut.</template></div>

        <div v-if="!isTestnet() && info.paused" class="notice warn"><b>Not open yet.</b> The staking contract is audited internally. Validator staking on Mainnet opens after an external audit, which will be commissioned once funding is available. Its rewards start in month 19 after the listing, when both sales are fully released (planned for December 2028). The rules are the same on the testnet, where you can <a :href="`${testnetPath}/staking`">try it now</a>.</div>

        <div class="card pg-stats six">
          <div class="pg-stat"><span>Validator slots</span><b>{{ info.paused ? (isTestnet() ? 'Paused' : 'Not open yet') : info.totals.active < info.params.maxValidators ? 'Open' : 'Full' }}</b><small>limited; {{ info.totals.pending }} waiting for approval</small></div>
          <div class="pg-stat"><span>Minimum stake</span><b>{{ group(minStake) }} <i>{{ S }}</i></b><small>locked as bond</small></div>
          <div class="pg-stat"><span>Target reward rate</span><b>{{ ghai && terms.length ? `${rateSpan(terms)}%` : terms.length ? `${terms[0].aprBps / 100}–${terms[terms.length - 1].aprBps / 100}%` : `${apr}%` }}</b><small>{{ ghai ? `to you, by lock term; ${rateSpan(terms, 'total')}% in total. From the reward pool, not guaranteed` : 'from the reward pool, by lock term; not guaranteed' }}</small></div>
          <div class="pg-stat"><span>Total staked</span><b>{{ fmt(info.totals.staked, 0) }} <i>{{ S }}</i></b><small>bonded by validators</small></div>
          <div class="pg-stat"><span>Reward pool</span><b>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></b><small>{{ info.pool.coverageYears == null ? 'no active validators yet' : `covers about ${fmt(info.pool.coverageYears, 1)} years at today's rate` }}</small></div>
          <div class="pg-stat"><span>Rewards paid</span><b>{{ ghai ? coins(ghai.toAccounts) : fmt(info.totals.rewardsPaid, 2) }} <i>{{ S }}</i></b><small v-if="!ghai">since the start</small><RewardSplit v-else :total="`${coins(ghai.rewards)} ${S}`" :ghai="`${coins(ghai.toGhai)} ${S}`" /><small v-if="ghai && Number(ghai.waiting) > 0" data-test="ghai-waits">{{ coins(ghai.waiting) }} {{ S }} of it wait here to be sent on</small></div>
        </div>

        <section class="card">
          <div class="pg-h"><h2>Staked validators</h2><span class="sub">Signing keys checked against the live validator set</span></div>
          <p v-if="!info.validators.length" class="pg-empty"><Spot k="empty" /><b>No validator has registered yet</b>The number of slots is limited.</p>
          <div v-else class="table-wrap rows two-l lab sk-set"><table>
            <thead><tr><th>Validator</th><th>Operator, signing key</th><th>Status</th><th>Lock</th><th class="r">Stake</th><th class="r">Earned</th><th>In the set</th></tr></thead>
            <tbody>
              <tr v-for="v in info.validators" :key="v.operator">
                <td class="c-l"><b>{{ validatorName(v.name) }}</b></td>
                <td class="sk-keys c-w"><Addr :address="v.operator" /><Addr :address="v.signer" /></td>
                <td class="c-r"><span class="pg-badge" :class="statusClass(v.status)">{{ STATUS_TEXT[v.status] || v.status }}</span></td>
                <td class="c-w" data-l="Lock">{{ v.termDays ? termText({ days: v.termDays }) : '—' }} · {{ rateOf(v).you }}%<br><small class="faint" v-if="v.lockUntil">until {{ dateText(v.lockUntil) }}</small></td>
                <td class="r c-w" data-l="Stake">{{ fmt(v.stake, 0) }} {{ S }}</td>
                <td class="r c-w" data-l="Earned"><template v-if="v.earned"><span class="sk-earned">{{ fmt(v.earned.toAccount, 2) }} {{ S }}<RewardSplit plain :ghai="`${coins(v.earned.toGhai)} ${S}`" /></span></template><template v-else>{{ fmt(Number(v.pendingRewards) + Number(v.claimed), 2) }} {{ S }}</template></td>
                <td class="c-w" data-l="In the set">{{ v.inSignerSet == null ? '—' : v.inSignerSet ? 'Yes' : 'No' }}</td>
              </tr>
            </tbody>
          </table></div>
        </section>

        <section class="card pg-help">
          <div>
            <h3>How it works</h3>
            <ol>
              <li><b>Apply first</b><a href="https://oys.bio/validator-application">How to become a validator</a> shows every step, from the public form to the first block.</li>
              <li><b>Register and bond</b>Lock at least {{ group(minStake) }} {{ S }} with the signing key of your validator node.</li>
              <li><b>OysBio checks you</b>Validators seal blocks, so OysBio checks the operator's identity and agreement first, and the node runs on the Testnet for 30 days. If not accepted, the stake can be withdrawn at once.</li>
              <li><b>Validators vote</b>The existing validators vote your key into the validator set; then OysBio activates your stake.</li>
              <li><b>Earn</b>While active, your stake earns the target rate of your lock term, paid from the reward pool and not guaranteed ({{ terms.map((t) => `${termText(t)} ${rateOf(t).you}%`).join(', ') }}), counted to the second and claimable at any time.</li>
              <li><b>Leave</b>When your lock term has ended, ask to leave; rewards stop, and the stake can be withdrawn after {{ fmt(info.params.unbondingDays, 0) }} more days. You can relock for a longer term at any time to move to its rate.</li>
            </ol>
          </div>
          <div>
            <h3>Rules</h3>
            <ul>
              <li>The number of slots is limited; candidates wait for a free one.</li>
              <li>A validator that is down is jailed and earns nothing until it is back.</li>
              <li>Misconduct, such as sealing two different blocks, can cost part of the stake (slashing). A slash goes through the public 48-hour timelock and the stake goes to the treasury.</li>
              <li v-if="rewardCap !== Infinity">Rewards count at most {{ group(rewardCap) }} {{ S }} of a stake, so the reward budget covers every slot; a larger bond earns no more.</li>
              <li v-if="ghai">{{ ghai.shareBps / 100 }}% of every reward goes to <a :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a>, the health programme of the OysBio Foundation. It is taken when the reward is paid, and the large figures here are what you get after it. Your stake is never cut.</li>
              <li>Rewards are paid from a reward pool funded from the Validator staking rewards allocation; the chain pays no block rewards. The rate is a target from the reward pool, not guaranteed: what the pool cannot pay stays owed until it is funded, and the rate can be changed for the future through the timelock. Stakes are never used to pay rewards.</li>
            </ul>
          </div>
          <p class="pg-foot">Contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink> · API <code>GET /api/staking</code>, <code>GET /api/staking/operator/&lt;address&gt;</code>.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sk-sum { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 1px solid var(--hair); }
.sk-sum > div { display: grid; align-content: start; gap: 7px; min-width: 0; padding: 18px 14px 18px 20px; border-left: 1px solid var(--hair); }
.sk-sum > div:first-child { padding-left: 26px; border-left: 0; }
.sk-sum span { font-size: var(--fs-small); color: var(--t3); }
.sk-sum b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.sk-sum b i { display: block; margin-top: 3px; font: 400 var(--fs-small) var(--font); font-style: normal; letter-spacing: 0; color: var(--t3); }
.sk-split { padding: 16px 26px 18px; border-top: 1px solid var(--hair); }
.sk-earned { display: block; }
.pg-msg .rs { margin-top: 5px; }
.sk-wait { display: block; margin-top: 5px; }
.sk-h { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 14px; border-bottom: 1px solid var(--hair); font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.sk-h .mono { letter-spacing: 0; text-transform: none; font-size: var(--fs-mono); color: var(--t2); }
.sk-tip { margin-top: -8px; }
.sk-owed { display: grid; gap: 4px; }
.sk-owed > span { font-size: var(--fs-small); color: var(--t2); }
.sk-owed > b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sk-owed > b i { font: 500 var(--fs-small) var(--font); font-style: normal; letter-spacing: 0; color: var(--t3); }
.sk-p { font-size: var(--fs-small) !important; }
.t-warn { color: var(--warn) !important; }
.sk-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.sk-row .btn, .sk-leave { height: 48px; justify-content: center; }
.sk-top.pg-amount { flex: 1 1 130px; height: 48px !important; padding: 0 14px 0 4px; border-radius: 14px; }
.sk-top.pg-amount input[type] { font-size: var(--fs-h3) !important; letter-spacing: var(--ls-h3); }
.sk-relock { display: grid; gap: 12px; padding-top: 18px; border-top: 1px solid var(--hair); }
.sk-relock > span { font-size: var(--fs-small); color: var(--t2); }
@media (max-width: 1180px) and (min-width: 1021px) { .sk-sum { grid-template-columns: repeat(2, minmax(0, 1fr)); } .sk-sum > div:nth-child(odd) { padding-left: 26px; border-left: 0; } .sk-sum > div:nth-child(n + 3) { border-top: 1px solid var(--hair); } }
@media (max-width: 720px) {
  .sk-sum { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .sk-sum > div, .sk-sum > div:first-child { padding: 14px 18px; }
  .sk-sum > div:nth-child(odd) { border-left: 0; }
  .sk-sum > div:nth-child(n + 3) { border-top: 1px solid var(--hair); }
  .sk-owed > b { font-size: var(--fs-h2); }
  .sk-split { padding: 14px 18px 16px; }
}
.sk-keys :deep(.addr) { display: flex; }
.sk-keys :deep(.addr + .addr) { margin-top: 5px; }
@media (min-width: 1101px) { html.night .sk-set :is(th, td) { padding-inline: 9px; } html.night .sk-set :is(th, td):first-child { padding-left: 24px; } html.night .sk-set :is(th, td):last-child { padding-right: 24px; } .sk-set td:first-child { white-space: normal; } }
/* seven columns do not fit a tablet: name, keys and status above, the figures under their labels below */
@media (min-width: 721px) and (max-width: 1100px) {
  html.night .sk-set tbody tr { grid-template-columns: repeat(4, minmax(0, 1fr)); align-items: start; }
  .sk-set td:nth-child(2) { grid-column: span 2; }
  html.night .sk-set td:nth-child(3) { align-items: flex-end; }
  html.night .sk-set tbody td .addr { width: 100%; }
}
@media (max-width: 720px) {
  .sk-set td:is(:nth-child(1), :nth-child(3)) { order: -1; }
  .sk-set br { display: none; }
  .sk-set td[data-l]::before { margin-right: auto; }
  /* each address on a line with its own name, in the place of the column heading a phone does not show */
  .sk-set .sk-keys :deep(.addr) { width: 100%; margin-top: 0; }
  .sk-set .sk-keys :deep(.addr)::before { content: 'Operator'; flex: none; margin-right: auto; color: var(--t3); }
  .sk-set .sk-keys :deep(.addr + .addr)::before { content: 'Signing key'; }
}
</style>
