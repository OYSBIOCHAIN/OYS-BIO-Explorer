<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { encodeFunctionData, parseEther } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import TermPicker from '../components/TermPicker.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, restoreAccount, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { isTestnet, sym, toast } from '../lib/store.js';
import { group, short, utc, dateText } from '../lib/format.js';
import { STAKING_ABI } from '../lib/staking-core.js';

const info = ref(null);
const error = ref('');
const mine = ref(null);
const busy = ref('');
const msg = ref('');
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
const perYearAt = (stake, t) => (Math.min(Number(stake), rewardCap.value) * t.aprBps) / 10000;
const STATUS_TEXT = {
  Pending: 'Waiting for approval', Active: 'Active, earning', Jailed: 'Jailed, not earning', Exiting: 'Leaving (unbonding)', Rejected: 'Not accepted', Withdrawn: 'Stake returned',
};
const statusClass = (s) => ({ Active: 'ok', Jailed: 'warn', Pending: 'info', Exiting: 'warn', Rejected: 'bad', Withdrawn: '' })[s] || '';

// The term cards: length, yearly rate and what a full bond earns in a year.
const termOptions = computed(() => terms.value.map((t) => ({
  key: t.term, kicker: 'Lock', label: termText(t), rate: t.aprBps / 100,
  foot: `${group(Math.round(perYearAt(minStake.value, t)))} ${S.value} a year`,
  attrs: { 'data-term': t.term },
})));
const chosenTerm = computed(() => terms.value.find((t) => t.term === form.value.term) || null);
const stakeBase = computed(() => (Number(form.value.amount) >= minStake.value ? Number(form.value.amount) : minStake.value));

async function load() {
  try {
    info.value = await api('/staking');
    error.value = '';
    await loadMine();
  } catch (e) {
    if (!info.value) error.value = e.message;
  }
}
async function loadMine() {
  if (!info.value || !info.value.enabled || !wallet.account) {
    mine.value = null;
    return;
  }
  try {
    const m = await api(`/staking/operator/${wallet.account}`);
    mine.value = m.status === 'None' ? null : m;
  } catch {
    mine.value = null;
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
  busy.value = label;
  msg.value = '';
  try {
    const h = await sendTransaction({ to, data, value });
    msg.value = 'Waiting for the transaction…';
    const r = await waitForReceipt(h);
    if (!r || r.status !== '0x1') throw new Error('The transaction failed or is still pending.');
    msg.value = `${label}: done.`;
    await load();
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const validForm = computed(() => /^0x[0-9a-fA-F]{40}$/.test(form.value.signer.trim()) && form.value.name.trim().length > 0 && form.value.name.trim().length <= 64 && Number(form.value.amount) >= minStake.value && form.value.term >= 0);
function register() {
  if (!validForm.value) return;
  const data = encodeFunctionData({ abi: STAKING_ABI, functionName: 'register', args: [form.value.signer.trim(), form.value.name.trim(), BigInt(form.value.term)] });
  tx('Registration', info.value.address, data, parseEther(String(form.value.amount)));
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
  timer = setInterval(load, 15000);
  if (await restoreAccount()) await loadMine();
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => wallet.account, () => loadMine());
</script>

<template>
  <div>
    <PageHead :crumbs="['Staking']" title="Validator staking"
      :sub="`Run a validator for OysBio Chain: bond ${info && info.enabled ? group(minStake) : '1,000,000'} ${S}, choose how long to lock it, pass the OysBio check and the validator vote, and earn ${terms.length ? terms.map((t) => t.aprBps / 100 + '%').join(', ') : 'rewards'} a year on your stake.`" />
    <div class="wrap pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.enabled" class="card pg-na">
        <Icon name="shield" />
        <div>
          <h3>{{ isTestnet() ? 'Validator staking is not running on this server' : 'Validator staking runs on the testnet for now' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'Mainnet staking starts after the independent audit of the staking contract and a legal opinion. The rules are the same on the testnet.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/staking`">Open testnet staking</a>
        </div>
      </section>
      <template v-else>
        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Stakes and rewards are test coins with no value. The staking contract has passed internal tests; the independent audit is still to come.</div>

        <section class="card pg-pick" data-test="terms">
          <div class="pg-pick-h">
            <div>
              <h2>Choose your lock term</h2>
              <p>The longer the lock, the higher the rate. The lock starts when your validator is activated, and the stake cannot leave before it ends.</p>
            </div>
            <span v-if="rewardCap !== Infinity" class="pg-chip"><i></i>Rewards count on up to {{ group(rewardCap) }} {{ S }}</span>
          </div>
          <TermPicker v-model="form.term" :options="termOptions" label="Lock term" />
          <div v-if="chosenTerm" class="pg-sum">
            <div><span>Reward a year</span><b>{{ group(Math.round(perYearAt(stakeBase, chosenTerm))) }} <i>{{ S }}</i></b></div>
            <div><span>Over the whole lock</span><b>{{ group(Math.round((perYearAt(stakeBase, chosenTerm) * chosenTerm.days) / 365)) }} <i>{{ S }}</i></b></div>
            <div><span>Lock ends</span><b>{{ termText(chosenTerm) }} <i>after activation</i></b></div>
            <div><span>Then unbonding</span><b>{{ fmt(info.params.unbondingDays, 0) }} <i>days to withdraw</i></b></div>
          </div>
        </section>

        <div class="card pg-stats six">
          <div class="pg-stat"><span>Minimum stake</span><b>{{ group(minStake) }} <i>{{ S }}</i></b><small>locked as bond</small></div>
          <div class="pg-stat"><span>Validator slots</span><b>{{ info.totals.active }} <i>/ {{ info.params.maxValidators }}</i></b><small>{{ info.totals.pending }} waiting for approval</small></div>
          <div class="pg-stat"><span>Total staked</span><b>{{ fmt(info.totals.staked, 0) }} <i>{{ S }}</i></b><small>bonded by validators</small></div>
          <div class="pg-stat"><span>Reward pool</span><b>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></b><small>{{ info.pool.coverageYears == null ? 'no active validators yet' : `covers about ${fmt(info.pool.coverageYears, 1)} years at today's rate` }}</small></div>
          <div class="pg-stat"><span>Rewards paid</span><b>{{ fmt(info.totals.rewardsPaid, 2) }} <i>{{ S }}</i></b><small>since the start</small></div>
          <div class="pg-stat"><span>Reward rate</span><b>{{ terms.length ? `${terms[0].aprBps / 100}–${terms[terms.length - 1].aprBps / 100}%` : `${apr}%` }}</b><small>by lock term, while active</small></div>
        </div>

        <section class="card">
          <div class="pg-h"><h2><Icon name="users" />Staked validators</h2><span class="sub">signing keys checked against the live validator set</span></div>
          <div v-if="!info.validators.length" class="sk-empty">No validator has registered yet. The first {{ info.params.maxValidators }} approved validators fill the slots.</div>
          <div v-else class="table-wrap"><table>
            <thead><tr><th>Validator</th><th>Operator</th><th>Signing key</th><th>Status</th><th>Lock</th><th class="r">Stake</th><th class="r">Earned</th><th>In validator set</th></tr></thead>
            <tbody>
              <tr v-for="v in info.validators" :key="v.operator">
                <td><b>{{ v.name }}</b></td>
                <td><Addr :address="v.operator" /></td>
                <td><Addr :address="v.signer" /></td>
                <td><span class="pg-badge" :class="statusClass(v.status)">{{ STATUS_TEXT[v.status] || v.status }}</span></td>
                <td>{{ v.termDays ? termText({ days: v.termDays }) : '—' }} · {{ v.aprBps / 100 }}%<br><small class="faint" v-if="v.lockUntil">until {{ dateText(v.lockUntil) }}</small></td>
                <td class="r">{{ fmt(v.stake, 0) }} {{ S }}</td>
                <td class="r">{{ fmt(Number(v.pendingRewards) + Number(v.claimed), 4) }} {{ S }}</td>
                <td>{{ v.inSignerSet == null ? '—' : v.inSignerSet ? 'Yes' : 'No' }}</td>
              </tr>
            </tbody>
          </table></div>
        </section>

        <section class="card sk-mine">
          <div class="pg-h"><h2><Icon name="wallet" />Your validator</h2><span v-if="wallet.account" class="sub mono">{{ short(wallet.account, 8, 6) }}</span></div>
          <div class="sk-body">
            <template v-if="!wallet.account">
              <div class="sk-connect">
                <p>Connect the wallet that will own the stake. Rewards and the returned stake go to this address.</p>
                <button v-if="hasWallet()" class="btn primary pg-cta" type="button" @click="useWallet"><Icon name="wallet" />Connect wallet</button>
                <p v-else class="faint">Install a wallet such as OysBio Wallet to register.</p>
              </div>
            </template>
            <template v-else-if="mine">
              <div class="sk-me">
                <div><span>Status</span><b><span class="pg-badge" :class="statusClass(mine.status)">{{ STATUS_TEXT[mine.status] || mine.status }}</span></b></div>
                <div><span>Stake</span><b>{{ fmt(mine.stake, 0) }} <i>{{ S }}</i></b></div>
                <div><span>Lock term</span><b>{{ mine.termDays ? termText({ days: mine.termDays }) : '—' }} <i>· {{ mine.aprBps / 100 }}% a year</i></b></div>
                <div><span>Locked until</span><b>{{ mine.lockUntil ? dateText(mine.lockUntil) : 'starts at activation' }}</b>
                  <span v-if="lockShare != null" class="pg-meter" aria-hidden="true"><i :style="{ width: `${lockShare * 100}%` }"></i></span></div>
                <div><span>Rewards to claim</span><b>{{ fmt(mine.pendingRewards, 4) }} <i>{{ S }}</i></b></div>
                <div><span>Claimed so far</span><b>{{ fmt(mine.claimed, 4) }} <i>{{ S }}</i></b></div>
              </div>
              <p v-if="mine.status === 'Pending'" class="sk-p">Registered with signing key <span class="mono">{{ short(mine.signer, 10, 8) }}</span>. Next: OysBio checks the operator, then the validators vote the key in; earning starts when it is activated.</p>
              <p v-if="mine.status === 'Active' && mine.inSignerSet === false" class="sk-p t-warn">Your signing key is not in the validator set right now. Make sure your node is running and synced.</p>
              <p v-if="mine.unlockAt && mine.status === 'Exiting'" class="sk-p">The stake unlocks on {{ utc(mine.unlockAt) }}.</p>
              <div class="sk-row">
                <button class="btn primary" type="button" :disabled="!!busy || Number(mine.pendingRewards) <= 0" @click="call('Claim', 'claim')"><Icon name="download" />Claim rewards</button>
                <template v-if="['Pending', 'Active', 'Jailed'].includes(mine.status)">
                  <div class="pg-amount sk-top"><input v-model="topUp" type="number" min="0" placeholder="0" aria-label="Stake to add"><em>{{ S }}</em></div>
                  <button class="btn" type="button" :disabled="!!busy || !(Number(topUp) > 0)" @click="call('Add stake', 'addStake', parseEther(String(topUp)))">Add stake</button>
                  <button class="btn" type="button" :disabled="!!busy || !canLeave" :title="canLeave ? '' : 'Locked until the term ends'" @click="call('Exit request', 'requestExit')">Leave</button>
                </template>
                <button v-if="['Exiting', 'Rejected'].includes(mine.status)" class="btn" type="button" :disabled="!!busy || !unlocked" @click="call('Withdrawal', 'withdraw')">Withdraw stake</button>
              </div>
              <div v-if="['Active', 'Jailed'].includes(mine.status) && relockOptions.length" class="sk-relock">
                <span>Relock for a longer term, counted from now</span>
                <div class="sk-row">
                  <div class="pg-chips">
                    <button v-for="t in relockOptions" :key="t.term" type="button" :class="{ on: relockTerm === t.term }" @click="relockTerm = t.term">{{ termText(t) }} <b>{{ t.aprBps / 100 }}%</b></button>
                  </div>
                  <button class="btn" type="button" :disabled="!!busy || relockTerm < 0" @click="relock">Relock</button>
                </div>
              </div>
            </template>
            <template v-else>
              <div class="sk-form">
                <label class="field"><span>Validator name</span><input v-model="form.name" maxlength="64" placeholder="e.g. Klinik Sehat Jakarta"></label>
                <label class="field"><span>Signing key of your node (the address your node seals blocks with)</span><input v-model="form.signer" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                <label class="field"><span>Stake ({{ S }}, at least {{ group(minStake) }})</span><input v-model="form.amount" class="mono" type="number" :min="minStake"></label>
                <div class="field"><span>Lock term (you cannot leave before it ends)</span>
                  <div class="pg-chips">
                    <button v-for="t in terms" :key="t.term" type="button" :class="{ on: form.term === t.term }" @click="form.term = t.term">{{ termText(t) }} <b>{{ t.aprBps / 100 }}%</b></button>
                  </div>
                </div>
              </div>
              <div class="sk-go">
                <button class="btn primary pg-cta" type="button" :disabled="!!busy || !validForm || info.paused" @click="register"><Icon name="shield" />Register and bond {{ form.amount ? group(form.amount) : '' }} {{ S }}</button>
                <span v-if="chosenTerm" class="faint">{{ termText(chosenTerm) }} at {{ chosenTerm.aprBps / 100 }}%: about {{ group(Math.round(perYearAt(stakeBase, chosenTerm))) }} {{ S }} a year once active.</span>
              </div>
            </template>
            <p v-if="msg" class="pg-msg">{{ msg }}</p>
          </div>
        </section>

        <section class="card pg-help">
          <div>
            <h3>How it works</h3>
            <ol>
              <li><b>Register and bond.</b> Lock at least {{ group(minStake) }} {{ S }} with the signing key of your validator node.</li>
              <li><b>OysBio checks you.</b> Validators seal blocks, so OysBio checks the operator's identity and agreement first. If not accepted, the stake can be withdrawn at once.</li>
              <li><b>The validators vote.</b> The existing validators vote your key into the validator set; then OysBio activates your stake.</li>
              <li><b>Earn.</b> While active, your stake earns the rate of your lock term ({{ terms.map((t) => `${termText(t)} ${t.aprBps / 100}%`).join(', ') }}), counted to the second and claimable at any time.</li>
              <li><b>Leave.</b> When your lock term has ended, ask to leave; rewards stop, and the stake can be withdrawn after {{ fmt(info.params.unbondingDays, 0) }} more days. You can relock for a longer term at any time to move to its rate.</li>
            </ol>
          </div>
          <div>
            <h3>Rules</h3>
            <ul>
              <li>At most {{ info.params.maxValidators }} staked validators; candidates wait for a free slot.</li>
              <li>A validator that is down is jailed and earns nothing until it is back.</li>
              <li>Misconduct, such as sealing two different blocks, can cost part of the stake (slashing). A slash goes through the public 48-hour timelock and the stake goes to the treasury.</li>
              <li v-if="rewardCap !== Infinity">Rewards count at most {{ group(rewardCap) }} {{ S }} of a stake, so the reward budget covers every slot; a larger bond earns no more.</li>
              <li>Rewards are paid from a reward pool funded from the Validator staking rewards allocation; the chain pays no block rewards. The rate is a target, not a promise: what the pool cannot pay stays owed until it is funded, and the rate can be changed for the future through the timelock. Stakes are never used to pay rewards.</li>
            </ul>
          </div>
          <p class="pg-foot">Contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink> · API <code>GET /api/staking</code>, <code>GET /api/staking/operator/&lt;address&gt;</code>.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sk-empty { padding: 4px 26px 26px; color: var(--text-3); font-size: 14px; }
.sk-body { display: grid; gap: 18px; padding: 4px 26px 26px; }
.sk-body > * { min-width: 0; }
.sk-connect { display: flex; align-items: center; justify-content: space-between; gap: 16px 28px; flex-wrap: wrap; padding: 20px 22px; border-radius: 20px; background: var(--surface-2); }
.sk-connect p { margin: 0; max-width: 60ch; color: var(--text-2); font-size: 14.5px; line-height: 1.55; }
.sk-form { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr); gap: 16px 20px; }
.sk-form .field:nth-child(3), .sk-form .field:nth-child(4) { align-self: start; }
.sk-form .field input { height: 46px; }
.sk-go { display: flex; align-items: center; gap: 12px 20px; flex-wrap: wrap; padding-top: 18px; border-top: 1px solid var(--border); }
.sk-go .faint { font-size: 13.5px; }
.sk-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.sk-top { width: 200px; height: 42px; border-radius: 999px; padding-right: 16px; }
.sk-top input { font-size: 17px; padding: 0 12px; }
.sk-top em { font-size: 13px; }
.sk-relock { display: grid; gap: 10px; padding-top: 16px; border-top: 1px solid var(--border); }
.sk-relock > span { color: var(--text-2); font: 600 13px var(--font); }
.sk-me { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.sk-me > div { display: grid; align-content: start; gap: 6px; padding: 14px 16px; border-radius: 16px; background: var(--surface-2); min-width: 0; }
.sk-me span { color: var(--text-3); font: 600 12.5px var(--font); }
.sk-me b { font: 600 19px/1.2 var(--display); letter-spacing: -0.035em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sk-me b i { font: 500 12.5px var(--font); font-style: normal; letter-spacing: -0.01em; color: var(--text-3); }
.sk-me .pg-badge { font-size: 12.5px; letter-spacing: 0; }
.sk-me .pg-meter { margin-top: 4px; background: var(--border); }
.sk-p { margin: 0; color: var(--text-2); font-size: 14px; line-height: 1.55; }
.t-warn { color: var(--warn); }
@media (max-width: 900px) {
  .sk-form { grid-template-columns: minmax(0, 1fr); }
  .sk-me { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .sk-empty { padding: 0 18px 20px; }
  .sk-body { padding: 0 18px 20px; }
  .sk-connect { padding: 18px; }
  .sk-connect .pg-cta, .sk-go .pg-cta { width: 100%; }
  .sk-top { width: 100%; }
}
</style>
