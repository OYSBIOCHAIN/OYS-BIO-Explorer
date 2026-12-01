<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { encodeFunctionData, decodeFunctionResult } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, ensureChain, restoreAccount, sendTransaction, rpcCall, waitForReceipt, walletError } from '../lib/wallet.js';
import { SHOP_ABI, ERC20_ABI } from '../lib/mining-core.js';
import { isTestnet, sym, toast } from '../lib/store.js';
import { short, group, dateText } from '../lib/format.js';
import { createMiner, cores, rateText, bigText } from '../lib/miner.js';

const info = ref(null);
const recent = ref(null);
const error = ref('');
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
const S = computed(() => (info.value && info.value.symbol) || sym());
const store = (k, v) => {
  try {
    if (v === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, v);
  } catch {
    return null;
  }
  return null;
};

const address = ref(store('oys.mining.address') || '');
const threads = ref(Math.min(cores(), Number(store('oys.mining.threads')) || Math.max(1, cores() - 1)));
const valid = computed(() => /^0x[0-9a-fA-F]{40}$/.test(address.value.trim()) && !/^0x0{40}$/.test(address.value.trim()));
const found = reactive([]);
const session = reactive({ started: 0, solutions: 0, earned: 0, refused: 0 });
const tick = ref(0);

const miner = createMiner({
  onFound: (s) => submit(s),
  onError: (e) => toast(e.message),
});
const ms = miner.state;

async function load() {
  try {
    const [i, r] = await Promise.all([api('/mining'), api('/mining/recent')]);
    info.value = i;
    recent.value = r;
    error.value = '';
    if (ms.running) retarget();
  } catch (e) {
    if (!info.value) error.value = e.message;
  }
}

function base() {
  const w = info.value.work;
  return {
    base: { challenge: w.challenge, beneficiary: address.value.trim(), feeRecipient: info.value.relayer.address, feeBps: info.value.relayer.feeBps, target: w.target },
    meta: { epoch: w.epoch, beneficiary: address.value.trim(), feeRecipient: info.value.relayer.address, feeBps: info.value.relayer.feeBps },
  };
}
let current = '';
function retarget() {
  const w = info.value.work;
  const key = `${w.epoch}|${w.challenge}|${w.target}`;
  if (key === current) return;
  current = key;
  const j = base();
  miner.update(j.base, j.meta);
  if (held.length && w.epoch !== fullEpoch) release(w.epoch);
}
function start() {
  if (!valid.value || !info.value || !info.value.relayer) return;
  store('oys.mining.address', address.value.trim());
  const w = info.value.work;
  current = `${w.epoch}|${w.challenge}|${w.target}`;
  const j = base();
  miner.start(j.base, j.meta, threads.value);
  if (!session.started) session.started = Date.now();
}
function stop() {
  miner.stop();
  current = '';
}
watch(threads, (n) => {
  store('oys.mining.threads', String(n));
  miner.setThreads(n);
});
watch(address, () => {
  if (ms.running) stop();
});

// A full round refuses more solutions, but the contract still accepts them during the next round:
// they are held and sent as soon as the next round starts.
const held = [];
let fullEpoch = -1;
function release(epoch) {
  const keep = held.splice(0).filter((x) => x.s.epoch === epoch - 1);
  fullEpoch = -1;
  for (const x of keep) send(x.s, x.entry);
}
function submit(s) {
  const entry = reactive({ nonce: s.nonce, epoch: s.epoch, status: 'sending', tx: '', note: '', at: Date.now() });
  found.unshift(entry);
  if (found.length > 30) found.pop();
  return send(s, entry);
}
async function send(s, entry) {
  if (s.epoch === fullEpoch) {
    entry.status = 'held';
    entry.note = 'Round full: sent when the next round starts';
    if (held.length < 200) held.push({ s, entry });
    return;
  }
  entry.status = 'sending';
  try {
    const r = await post('/mining/submit', { epoch: s.epoch, beneficiary: s.beneficiary, feeRecipient: s.feeRecipient, feeBps: s.feeBps, nonce: s.nonce });
    entry.status = 'paid';
    entry.tx = r.txHash;
    session.solutions++;
    session.earned += Number(r.reward) * (1 - r.feeBps / 10000);
    entry.note = `${(Number(r.reward) * (1 - r.feeBps / 10000)).toLocaleString('en-US', { maximumFractionDigits: 4 })} ${S.value}`;
    loadAccount();
  } catch (e) {
    if (/free mining limit/i.test(e.message)) {
      stop();
      entry.status = 'refused';
      entry.note = e.message;
      loadAccount();
      return;
    }
    if (/round has paid all/i.test(e.message)) {
      fullEpoch = s.epoch;
      entry.status = 'held';
      entry.note = 'Round full: sent when the next round starts';
      if (held.length < 200) held.push({ s, entry });
      return;
    }
    entry.status = 'refused';
    entry.note = e.message;
    session.refused++;
    if (/old challenge|no longer available/.test(e.message)) load();
  }
}

async function useWallet() {
  try {
    address.value = await connect();
  } catch (e) {
    toast(walletError(e));
  }
}

// ---- booster
const account = ref(null);
const buying = ref(-1);
const buyMsg = ref('');
let accountSeq = 0;
async function loadAccount() {
  const a = address.value.trim();
  const seq = ++accountSeq;
  if (!info.value || !info.value.enabled || !/^0x[0-9a-fA-F]{40}$/.test(a)) {
    account.value = null;
    return;
  }
  try {
    const r = await api(`/mining/address/${a}`);
    if (seq === accountSeq) account.value = r;
  } catch {
    if (seq === accountSeq) account.value = null;
  }
}
const myBoost = computed(() => (account.value && account.value.boost ? account.value.boost.bps / 10000 : 1));
const daysText = (s) => (s >= 86400 ? `${Math.floor(s / 86400)} days` : `${Math.max(1, Math.round(s / 3600))} hours`);
async function readCall(to, abi, functionName, args) {
  const data = encodeFunctionData({ abi, functionName, args });
  return decodeFunctionResult({ abi, functionName, data: await rpcCall('eth_call', [{ to, data }, 'latest']) });
}
async function buy(t) {
  buyMsg.value = '';
  const shop = info.value.shop;
  const target = address.value.trim();
  if (!valid.value) {
    buyMsg.value = 'Enter the mining address that gets the booster first (in “Your miner” above).';
    return;
  }
  buying.value = t.id;
  try {
    const me = wallet.account || (await connect());
    await ensureChain();
    const price = BigInt(t.priceRaw);
    const bal = await readCall(shop.paymentToken, ERC20_ABI, 'balanceOf', [me]);
    if (bal < price) throw new Error(`Your wallet holds ${(Number(bal) / 10 ** shop.paymentDecimals).toLocaleString('en-US')} ${shop.paymentSymbol}; this booster costs ${t.price.toLocaleString('en-US')} ${shop.paymentSymbol}.${isTestnet() ? ' Get test tUSD from the faucet.' : ''}`);
    const allowance = await readCall(shop.paymentToken, ERC20_ABI, 'allowance', [me, shop.address]);
    if (allowance < price) {
      buyMsg.value = `Step 1 of 2: allow the booster shop to take ${t.price.toLocaleString('en-US')} ${shop.paymentSymbol}…`;
      const h = await sendTransaction({ to: shop.paymentToken, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [shop.address, price] }) });
      const r = await waitForReceipt(h);
      if (!r || r.status !== '0x1') throw new Error('The approval failed or is still pending.');
    }
    buyMsg.value = 'Step 2 of 2: buy the booster…';
    const h = await sendTransaction({ to: shop.address, data: encodeFunctionData({ abi: SHOP_ABI, functionName: 'buy', args: [BigInt(t.id), target] }) });
    const r = await waitForReceipt(h);
    if (!r || r.status !== '0x1') throw new Error('The purchase failed or is still pending. A weaker booster cannot be bought while a stronger one is running.');
    buyMsg.value = `Booster ${t.boostBps / 10000}x is active on ${short(target, 8, 6)} for ${t.days} days.`;
    await loadAccount();
  } catch (e) {
    buyMsg.value = walletError(e);
  } finally {
    buying.value = -1;
  }
}
const tiers = computed(() => (info.value && info.value.shop ? info.value.shop.tiers.filter((x) => x.active) : []));
const maxBoost = computed(() => Math.max(1.0001, ...tiers.value.map((t) => t.boostBps / 10000)));

// Expected rewards: at today's difficulty, but never more than this device's share of the fixed
// daily payout (the difficulty rises when miners find more than the target).
const perDay = computed(() => {
  if (!info.value || !ms.rate) return null;
  const p = info.value.params;
  const fee = info.value.relayer ? info.value.relayer.feeBps / 10000 : 0;
  const share = Math.min(1, ms.rate / Math.max(info.value.stats.hashrate, ms.rate));
  const capSols = (p.solutionsPerDay * Math.min(1, share * myBoost.value)) / myBoost.value;
  const sols = Math.min((ms.rate * 86400) / info.value.work.hashesPerSolution, capSols);
  return { sols, coins: sols * Number(info.value.work.reward) * myBoost.value * (1 - fee) };
});
const share = computed(() => {
  if (!info.value || !ms.rate) return null;
  const net = Math.max(info.value.stats.hashrate, ms.rate);
  return ms.rate / net;
});
const blocksLeft = computed(() => (info.value ? Math.max(0, info.value.work.lastBlock - info.value.work.head + 1) : 0));
const fmt = (v, d = 2) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
const freeCap = computed(() => (info.value && info.value.params ? Number(info.value.params.freeDailyCap || 0) : 0));
const freeUsed = computed(() => (account.value && account.value.freeLeftToday != null ? Math.max(0, freeCap.value - Number(account.value.freeLeftToday)) : null));
const roundShare = computed(() => (info.value ? Math.min(1, Number(info.value.work.solved) / Math.max(1, info.value.params.targetPerEpoch)) : 0));
const threadFill = computed(() => (cores() > 1 ? ((threads.value - 1) / (cores() - 1)) * 100 : 100));
const showAll = ref(false);
const latest = computed(() => (recent.value ? (showAll.value ? recent.value.items : recent.value.items.slice(0, 8)) : []));

// Countdown to the start block (mainnet before Network Launch).
const startAt = computed(() => (info.value && info.value.notStarted ? (info.value.startEstimate ? Date.parse(info.value.startEstimate) : Date.now() + info.value.startsInSeconds * 1000) : 0));
const countdown = computed(() => {
  tick.value;
  const s = Math.max(0, Math.floor((startAt.value - Date.now()) / 1000));
  return { days: Math.floor(s / 86400), hours: Math.floor((s % 86400) / 3600), minutes: Math.floor((s % 3600) / 60) };
});

let timer = 0;
let clock = 0;
onMounted(async () => {
  await load();
  timer = setInterval(load, 6000);
  clock = setInterval(() => tick.value++, 1000);
  if (!address.value && (await restoreAccount())) address.value = wallet.account;
  loadAccount();
});
watch(address, () => loadAccount());
onBeforeUnmount(() => {
  clearInterval(timer);
  clearInterval(clock);
  miner.stop();
});
</script>

<template>
  <div>
    <PageHead :crumbs="['Mining']" title="Mining"
      :sub="`Earn ${S} with your device's computing power. Every hash is a lottery ticket: the faster your device, the more rewards it wins.`" />
    <div class="wrap pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.enabled" class="card pg-na">
        <Icon name="zap" />
        <div>
          <h3>{{ isTestnet() ? 'Mining is not running on this server' : 'Mining runs on the testnet for now' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'Mainnet mining starts after the independent audit of the mining contract and the approval of the reward pool. Try it now on the testnet: the rules are the same, the coins are test coins.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/mining`">Open testnet mining</a>
        </div>
      </section>

      <section v-else-if="info.notStarted" class="mn-dark mn-launch" data-test="not-started">
        <div class="mn-launch-main">
          <span class="mn-eyebrow"><i></i>Starts at Network Launch</span>
          <h2>Mining opens on {{ dateText(startAt / 1000) }}</h2>
          <p>The mining contract is deployed. It starts at block {{ group(info.startBlock) }}; before that no solution is accepted and no {{ S }} is mined. Free mining pays up to {{ fmt(info.params.freeDailyCap, 1) }} {{ S }} per address per day; a booster removes the limit. At most {{ group(Math.round(info.params.rewardPerDay)) }} {{ S }} a day for all miners together, {{ fmt(info.params.baseReward, 1) }} {{ S }} per solution, {{ info.params.durationDays > 36500 ? 'until the pool is used up' : `for about ${fmt(info.params.durationDays / 365, 1)} years` }}. Mining pool now: {{ fmt(info.pool.balance, 0) }} {{ S }}; it is filled from the Mining rewards allocation through its 48-hour public timelock.</p>
          <div class="mn-count" aria-label="Time until mining starts">
            <div><b>{{ group(countdown.days) }}</b><span>days</span></div>
            <div><b>{{ String(countdown.hours).padStart(2, '0') }}</b><span>hours</span></div>
            <div><b>{{ String(countdown.minutes).padStart(2, '0') }}</b><span>minutes</span></div>
          </div>
          <a class="btn mn-lime" :href="`${testnetPath}/mining`"><Icon name="zap" />Try it on the testnet</a>
        </div>
        <dl class="mn-facts">
          <div><dt>Free mining</dt><dd>{{ fmt(info.params.freeDailyCap, 1) }} <i>{{ S }}</i></dd><small>per address per day, any device</small></div>
          <div><dt>Per solution</dt><dd>{{ fmt(info.params.baseReward, 2) }} <i>{{ S }}</i></dd><small>times your booster</small></div>
          <div><dt>All miners together</dt><dd>{{ group(Math.round(info.params.rewardPerDay)) }} <i>{{ S }}</i></dd><small>a day at most</small></div>
          <div><dt>Start block</dt><dd>{{ group(info.startBlock) }}</dd><small>now at block {{ group(info.head) }}</small></div>
          <div><dt>Runs</dt><dd>{{ info.params.durationDays > 36500 ? 'Until empty' : `${fmt(info.params.durationDays / 365, 1)} years` }}</dd><small>{{ info.params.durationDays > 36500 ? 'until the mining pool is used up' : 'then mining ends' }}</small></div>
          <div><dt>Mining pool</dt><dd>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></dd><small>filled through the 48-hour timelock</small></div>
        </dl>
      </section>

      <template v-else>
        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Rewards are test coins with no value. The mining contract has passed internal tests and review; the independent audit is still to come.</div>
        <div v-if="info.paused" class="notice err"><b>Mining is paused.</b> The guardian paused the mining contract. Solutions are not paid until it is resumed.</div>

        <section class="mn-dark mn-console" :class="{ running: ms.running }">
          <div class="mn-c-head">
            <h2><Icon name="zap" />Your miner</h2>
            <span class="mn-state"><i></i>{{ ms.running ? `Mining on ${threads} thread${threads > 1 ? 's' : ''}` : 'Idle' }}</span>
          </div>
          <div class="mn-read">
            <div class="mn-big"><span>Your hash rate</span><b data-test="rate">{{ rateText(ms.rate) }}</b><small>{{ share != null ? `about ${fmt(share * 100, 1)}% of the network` : 'start mining to measure' }}</small></div>
            <div><span>Rewards this session</span><b data-test="earned">{{ fmt(session.earned, 4) }} <i>{{ S }}</i></b><small>{{ group(session.solutions) }} solution{{ session.solutions === 1 ? '' : 's' }} paid</small></div>
            <div><span>Expected per day</span><b>{{ perDay ? fmt(perDay.coins, 2) : '—' }} <i v-if="perDay">{{ S }}</i></b><small>{{ perDay ? `about ${fmt(perDay.sols, 1)} solutions a day` : 'at today’s difficulty' }}</small></div>
            <div><span>Hashes this session</span><b>{{ bigText(ms.hashes) }}</b><small>tried by this device</small></div>
          </div>

          <div v-if="account && account.boost" data-test="boosted" class="mn-band mn-boosted"><Icon name="flame" /><span>Booster <b>{{ account.boost.bps / 10000 }}x</b> active on this address for {{ daysText(account.boost.secondsLeft) }} more: no daily limit.</span></div>
          <div v-else-if="freeUsed != null && freeCap > 0" data-test="free-left" class="mn-band mn-free">
            <div class="mn-free-top"><span>Free mining today: <b>{{ fmt(freeUsed, 2) }} of {{ fmt(freeCap, 1) }} {{ S }}</b> used on this address.</span><span>A booster removes the daily limit.</span></div>
            <span class="mn-bar" aria-hidden="true"><i :style="{ width: `${Math.min(1, freeUsed / freeCap) * 100}%` }"></i></span>
          </div>

          <div class="mn-controls">
            <label class="field mn-addr">
              <span>Address that receives the rewards</span>
              <div class="mn-row">
                <input v-model="address" data-test="address" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" :disabled="ms.running">
                <button v-if="hasWallet() && !ms.running" class="btn mn-ghost" type="button" @click="useWallet"><Icon name="wallet" />Use my wallet</button>
              </div>
            </label>
            <label class="field mn-threads">
              <span>Threads <b>{{ threads }}</b> of {{ cores() }}</span>
              <input v-model.number="threads" type="range" min="1" :max="cores()" step="1" :style="{ '--fill': `${threadFill}%` }">
            </label>
            <div class="mn-go">
              <button v-if="!ms.running" data-test="start" class="btn mn-lime" type="button" :disabled="!valid || !info.relayer || info.paused" @click="start"><Icon name="zap" />Start mining</button>
              <button v-else data-test="stop" class="btn mn-ghost" type="button" @click="stop"><Icon name="x" />Stop</button>
            </div>
          </div>
          <p v-if="!info.relayer" class="mn-warn">This server has no relayer. Use the command-line miner with your own key.</p>
          <p class="mn-fine">
            Rewards are sent straight to your address. The OysBio relayer pays the gas and keeps {{ info.relayer ? info.relayer.feeBps / 100 : 0 }}% of each reward; your address, the relayer and the fee are part of the hash, so no one can take your reward.
            Mining keeps your processor busy: expect heat and battery use, and keep this tab open. The real number varies: a solution is luck, and the difficulty follows all miners together.
          </p>
        </section>

        <section v-if="found.length" class="card">
          <div class="pg-h"><h2><Icon name="check" />This session</h2><span class="sub">{{ group(session.solutions) }} paid · {{ group(session.refused) }} refused</span></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Solution</th><th>Result</th><th>Transaction</th></tr></thead>
            <tbody>
              <tr v-for="f in found" :key="f.nonce" data-test="found" :data-status="f.status">
                <td class="mono">{{ short(f.nonce, 8, 6) }}</td>
                <td :class="{ 't-ok': f.status === 'paid', 't-bad': f.status === 'refused' }">{{ f.status === 'sending' ? 'Sending…' : f.status === 'paid' ? `Paid ${f.note}` : f.note }}</td>
                <td><RouterLink v-if="f.tx" class="mono" :to="`/tx/${f.tx}`">{{ short(f.tx, 10, 6) }}</RouterLink></td>
              </tr>
            </tbody>
          </table></div>
        </section>

        <div class="card pg-stats">
          <div class="pg-stat"><span>Network hash rate</span><b>{{ rateText(info.stats.hashrate) }}</b><small>last hour</small></div>
          <div class="pg-stat"><span>Difficulty</span><b>{{ bigText(info.work.hashesPerSolution) }}</b><small>hashes per solution on average</small></div>
          <div class="pg-stat"><span>This round</span><b>{{ fmt(info.work.solved, 1) }} <i>/ {{ info.params.targetPerEpoch }}</i></b><span class="pg-meter" aria-hidden="true"><i :style="{ width: `${roundShare * 100}%` }"></i></span><small>{{ blocksLeft }} blocks left · round {{ group(info.work.epoch) }}</small></div>
          <div class="pg-stat"><span>Reward per solution</span><b>{{ fmt(info.work.reward, 4) }} <i>{{ S }}</i></b><small>fixed until mining ends</small></div>
          <div class="pg-stat"><span>Paid per day, all miners</span><b>{{ group(Math.round(info.params.rewardPerDay)) }} <i>{{ S }}</i></b><small>the same however many miners join</small></div>
          <div class="pg-stat"><span>Mining pool</span><b>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></b><small>{{ info.params.durationDays > 36500 ? `about ${fmt(info.pool.daysLeft, 0)} days at the full daily rate; mining runs until it is used up` : info.ended ? 'mining has ended' : `ends at block ${group(info.params.endBlock)}, about ${fmt(info.params.durationDays / 365, 1)} years` }}</small></div>
          <div v-if="freeCap > 0" class="pg-stat" data-test="free-cap"><span>Free mining limit</span><b>{{ fmt(freeCap, 1) }} <i>{{ S }}</i></b><small>per address per day; a booster removes it</small></div>
          <div v-else class="pg-stat"><span>Mining period</span><b>{{ info.params.durationDays > 36500 ? 'Until empty' : `${fmt(info.params.durationDays / 365, 1)} years` }}</b><small>{{ info.params.durationDays > 36500 ? 'runs until the mining pool is used up' : `ends at block ${group(info.params.endBlock)}` }}</small></div>
          <div class="pg-stat"><span>Miners, last 24 hours</span><b>{{ group(info.stats.miners24h) }}</b><small>{{ group(info.stats.solutions24h) }} rewards paid</small></div>
        </div>

        <section v-if="info.shop" class="card mn-shop">
          <div class="pg-pick-h">
            <div>
              <h2><Icon name="flame" />Boosters</h2>
              <p>Multiply the rewards of your own mining for {{ tiers[0] ? tiers[0].days : 30 }} days, with no daily limit. Paid in {{ info.shop.paymentSymbol }}{{ isTestnet() ? ' (test dollars from the faucet)' : '' }}.</p>
            </div>
            <span class="pg-chip"><i></i>For {{ valid ? short(address.trim(), 8, 6) : 'the address in “Your miner”' }}</span>
          </div>
          <div class="mn-tiers">
            <div v-for="t in tiers" :key="t.id" class="mn-tier" :class="{ on: account && account.boost && account.boost.bps === t.boostBps }">
              <span class="mn-tier-k">{{ t.days }} days<em v-if="account && account.boost && account.boost.bps === t.boostBps">Active</em></span>
              <b>{{ t.boostBps / 10000 }}<em>×</em></b>
              <span class="mn-tier-bar" aria-hidden="true"><i :style="{ width: `${Math.max(8, ((t.boostBps / 10000 - 1) / (maxBoost - 1)) * 100)}%` }"></i></span>
              <strong>{{ t.price.toLocaleString('en-US') }} <i>{{ info.shop.paymentSymbol }}</i></strong>
              <button class="btn sm" :class="account && account.boost && account.boost.bps === t.boostBps ? 'mn-lime' : 'primary'" type="button" :data-test="`buy-${t.id}`" :disabled="buying >= 0 || info.shop.paused || !hasWallet()" @click="buy(t)">{{ buying === t.id ? 'Buying…' : account && account.boost && account.boost.bps === t.boostBps ? 'Extend' : 'Buy' }}</button>
            </div>
          </div>
          <p v-if="buyMsg" data-test="buy-msg" class="pg-msg">{{ buyMsg }}</p>
          <p class="mn-note">
            A booster multiplies the rewards of the solutions your own device finds. It pays nothing if you do not mine, and it does not make the pool pay more: boosted solutions count with their weight, so the difficulty rises for everyone. Buying the same booster again extends it; a stronger one replaces a weaker one. Payment goes to the OysBio treasury.
            A booster is not an investment and promises no return: what it earns depends on your hash rate, the hash rate of all miners and the price of {{ S }}.
          </p>
        </section>

        <div class="mn-grid">
          <section class="card">
            <div class="pg-h"><h2><Icon name="users" />Top miners</h2><span class="sub">last 24 hours · {{ info.stats.miners24h }} miners</span></div>
            <div v-if="!recent || !recent.leaders.length" class="mn-empty">No rewards yet in the last 24 hours. Be the first.</div>
            <div v-else class="table-wrap"><table>
              <thead><tr><th>#</th><th>Miner</th><th class="r">Rewards</th><th class="r">Share</th><th class="r">{{ S }}</th></tr></thead>
              <tbody>
                <tr v-for="(l, i) in recent.leaders" :key="l.address">
                  <td><span class="mn-rank" :class="{ top: i === 0 }">{{ i + 1 }}</span></td>
                  <td><Addr :address="l.address" /></td>
                  <td class="r">{{ group(l.solutions) }}</td>
                  <td class="r">{{ fmt(l.share * 100, 1) }}%</td>
                  <td class="r">{{ fmt(l.reward, 2) }}</td>
                </tr>
              </tbody>
            </table></div>
          </section>

          <section class="card">
            <div class="pg-h"><h2><Icon name="activity" />Latest rewards</h2><span class="sub">{{ fmt(info.pool.totalPaid, 2) }} {{ S }} paid in {{ group(info.pool.totalSolutions) }} rewards</span></div>
            <div v-if="!recent || !recent.items.length" class="mn-empty">No rewards yet.</div>
            <template v-else>
              <div class="table-wrap"><table>
                <thead><tr><th>Block</th><th>Miner</th><th class="r">Reward</th><th>Transaction</th></tr></thead>
                <tbody>
                  <tr v-for="x in latest" :key="x.tx">
                    <td><RouterLink :to="`/block/${x.block}`">{{ group(x.block) }}</RouterLink></td>
                    <td><Addr :address="x.beneficiary" /></td>
                    <td class="r" :title="x.relayed ? 'Sent by the relayer' : 'Sent from the miner’s own address'">{{ fmt(x.reward, 4) }} {{ S }}</td>
                    <td><RouterLink class="mono" :to="`/tx/${x.tx}`">{{ short(x.tx, 8, 6) }}</RouterLink></td>
                  </tr>
                </tbody>
              </table></div>
              <button v-if="recent.items.length > 8" class="mn-more" type="button" @click="showAll = !showAll">{{ showAll ? 'Show fewer' : `Show all ${recent.items.length}` }}</button>
            </template>
          </section>
        </div>

        <section class="card pg-help">
          <div>
            <h3>How mining works</h3>
            <ol>
              <li>Every {{ info.params.epochSeconds / 60 }} minutes a new round starts with a new challenge taken from a block hash, so no one can mine ahead.</li>
              <li>Your device tries nonces until <code>keccak256(challenge, your address, relayer, fee, nonce)</code> falls below the target. Each solution earns {{ fmt(info.work.reward, 4) }} {{ S }} (times your booster).</li>
              <li>The network aims at {{ info.params.targetPerEpoch }} solutions per round (about {{ group(Math.round(info.params.solutionsPerDay)) }} a day, {{ group(Math.round(info.params.rewardPerDay)) }} {{ S }}) and pays at most {{ info.params.maxPerEpoch }}. When miners get faster or buy boosters the target gets harder, at most 4 times per round, so the daily payout stays the same and is shared by hash power.</li>
            </ol>
          </div>
          <div>
            <h3>Rules</h3>
            <ul>
              <li v-if="info.params.durationDays > 36500">Rewards come from the Mining rewards allocation: no new coins are created. All miners together get at most {{ group(Math.round(info.params.rewardPerDay)) }} {{ S }} a day, and mining runs until the pool is used up.</li>
              <li v-else>Rewards come from the Mining rewards allocation ({{ group(Math.round(Number(info.params.scheduledTotal))) }} {{ S }}): no new coins are created. The pool is spent evenly over {{ fmt(info.params.durationDays / 365, 1) }} years, then mining ends; anything left goes back to the treasury through the timelock.</li>
              <li v-if="freeCap > 0">Free mining pays an address at most {{ fmt(freeCap, 1) }} {{ S }} per day (UTC), whatever its device. A booster removes this limit and multiplies the rewards.</li>
              <li>Mining does not make blocks and does not secure the chain: blocks are made by the validators. Mining is a fair way to hand out coins by work.</li>
              <li>Faster miner: the command-line miner (<code>node oysbio-miner.mjs --address 0x… --threads 8</code>) uses all cores of a computer or server; see the <RouterLink to="/developers">developer docs</RouterLink>. Anyone may write a faster one, for example for graphics cards: the rules are public.</li>
            </ul>
          </div>
          <p class="pg-foot">Contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink><template v-if="info.relayer"> · relayer <RouterLink class="mono" :to="`/address/${info.relayer.address}`">{{ short(info.relayer.address, 8, 6) }}</RouterLink></template> · API <code>GET /api/mining</code>, <code>POST /api/mining/submit</code>.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* The deep-green panels (miner console, launch card) follow the site's band. */
.mn-dark {
  position: relative; overflow: hidden; display: grid; gap: 26px; padding: 30px; border-radius: 30px; color: var(--on-band);
  background: radial-gradient(70% 120% at 0% 0%, rgba(255, 255, 255, .13), transparent 60%), linear-gradient(160deg, var(--band-1), var(--band-2));
  box-shadow: 0 30px 60px -36px rgba(9, 70, 67, .75);
}
.mn-dark > * { min-width: 0; }
.mn-lime { height: 50px; padding: 0 26px; border-radius: 999px; border: 1px solid var(--lime); background: var(--lime); color: var(--lime-ink); font: 600 15px var(--font); box-shadow: var(--gloss), 0 0 26px -8px rgba(185, 240, 85, .7); justify-content: center; }
.mn-lime:hover:not([disabled]) { background: var(--lime-hover); border-color: var(--lime-hover); color: var(--lime-ink); }
.mn-lime[disabled] { opacity: .45; cursor: not-allowed; box-shadow: none; }
.mn-ghost { height: 50px; padding: 0 20px; border-radius: 999px; border: 1.5px solid rgba(232, 246, 236, .32); background: rgba(4, 40, 37, .3); color: #ffffff; font: 600 14.5px var(--font); justify-content: center; }
.mn-ghost:hover { border-color: rgba(232, 246, 236, .6); background: rgba(4, 40, 37, .45); color: #ffffff; }

/* Launch card (before the start block). */
.mn-launch { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 32px 44px; padding: 40px; }
.mn-launch-main { display: grid; align-content: start; justify-items: start; gap: 18px; }
.mn-eyebrow { display: inline-flex; align-items: center; gap: 10px; color: var(--on-band-2); font: 600 12px/1.4 var(--font); letter-spacing: .16em; text-transform: uppercase; }
.mn-eyebrow i { width: 7px; height: 7px; border-radius: 50%; background: var(--lime); box-shadow: 0 0 0 4px rgba(185, 240, 85, .16); }
.mn-launch h2 { margin: 0; color: #ffffff; font: 600 clamp(30px, 3.6vw, 46px)/1.04 var(--display); letter-spacing: -0.045em; text-wrap: balance; }
.mn-launch-main p { margin: 0; max-width: 60ch; color: var(--on-band-2); font-size: 14.5px; line-height: 1.65; }
.mn-count { display: flex; gap: 10px; flex-wrap: wrap; }
.mn-count div { display: grid; justify-items: center; gap: 2px; min-width: 92px; padding: 14px 16px 12px; border-radius: 18px; border: 1px solid var(--glass-line); background: rgba(232, 246, 236, .06); }
.mn-count b { color: var(--lime); font: 600 38px/1 var(--display); letter-spacing: -0.05em; font-variant-numeric: tabular-nums; }
.mn-count span { color: var(--on-band-3); font: 600 12px var(--font); }
.mn-facts { align-self: center; margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-content: start; border-radius: 22px; border: 1px solid var(--glass-line); background: rgba(3, 30, 27, .28); overflow: hidden; }
.mn-facts > div { display: grid; align-content: start; gap: 4px; padding: 18px 20px; box-shadow: -1px 0 0 var(--glass-line), 0 -1px 0 var(--glass-line); min-width: 0; }
.mn-facts dt { color: var(--on-band-3); font: 600 12.5px var(--font); }
.mn-facts dd { margin: 0; color: #ffffff; font: 600 24px/1.15 var(--display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mn-facts dd i { font: 500 13px var(--font); font-style: normal; color: var(--on-band-3); }
.mn-facts small { color: var(--on-band-3); font-size: 12px; line-height: 1.4; }

/* Miner console. */
.mn-c-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.mn-c-head h2 { margin: 0; display: flex; align-items: center; gap: 10px; color: #ffffff; font: 600 22px/1.2 var(--display); letter-spacing: -0.035em; }
.mn-c-head h2 .icon { width: 20px; height: 20px; color: var(--lime); }
.mn-state { display: inline-flex; align-items: center; gap: 8px; height: 34px; padding: 0 15px 0 13px; border-radius: 999px; border: 1px solid var(--glass-line); background: rgba(232, 246, 236, .06); color: var(--on-band-2); font: 600 13px var(--font); }
.mn-state i { width: 8px; height: 8px; border-radius: 50%; background: var(--on-band-3); }
.mn-console.running .mn-state { border-color: rgba(185, 240, 85, .45); color: #ffffff; }
.mn-console.running .mn-state i { background: var(--lime); box-shadow: 0 0 0 4px rgba(185, 240, 85, .18); animation: mn-pulse 1.2s ease-in-out infinite; }
@keyframes mn-pulse { 50% { opacity: .35; } }
.mn-read { display: grid; grid-template-columns: minmax(0, 1.5fr) repeat(3, minmax(0, 1fr)); }
.mn-read > div { display: grid; align-content: start; gap: 6px; min-width: 0; padding: 0 24px; border-left: 1px solid var(--glass-line); }
.mn-read > div:first-child { padding-left: 0; border-left: 0; }
.mn-read span { color: var(--on-band-3); font: 600 13px var(--font); }
.mn-read b { color: #ffffff; font: 600 30px/1.05 var(--display); letter-spacing: -0.045em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mn-read b i { font: 500 14px var(--font); font-style: normal; letter-spacing: -0.01em; color: var(--on-band-3); }
.mn-read .mn-big b { color: var(--lime); font-size: 54px; line-height: .95; letter-spacing: -0.055em; }
.mn-read small { color: var(--on-band-3); font-size: 12.5px; line-height: 1.4; }
.mn-band { padding: 14px 18px; border-radius: 18px; border: 1px solid var(--glass-line); background: rgba(232, 246, 236, .06); font-size: 13.5px; color: var(--on-band-2); }
.mn-band b { color: #ffffff; font-weight: 600; }
.mn-boosted { display: flex; align-items: center; gap: 10px; border-color: rgba(185, 240, 85, .4); }
.mn-boosted .icon { flex: none; width: 18px; height: 18px; color: var(--lime); }
.mn-free { display: grid; gap: 10px; }
.mn-free-top { display: flex; justify-content: space-between; gap: 4px 16px; flex-wrap: wrap; }
.mn-free-top span:last-child { color: var(--on-band-3); }
.mn-bar { display: block; height: 6px; border-radius: 6px; background: rgba(232, 246, 236, .12); overflow: hidden; }
.mn-bar i { display: block; height: 100%; min-width: 4px; border-radius: 6px; background: var(--lime); transition: width .4s ease; }
.mn-controls { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr) auto; gap: 16px 24px; align-items: end; padding-top: 24px; border-top: 1px solid var(--glass-line); }
.mn-console .field > span { color: var(--on-band-2); font: 600 13px var(--font); }
.mn-console .field > span b { color: #ffffff; }
.mn-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.mn-row input { flex: 1 1 260px; min-width: 0; height: 50px; padding: 0 20px; border: 0; border-radius: 999px; background: #ffffff; color: #072e2b; font: 500 13.5px var(--mono); box-shadow: 0 18px 36px -26px rgba(0, 0, 0, .6); }
.mn-row input::placeholder { color: #5f786c; }
.mn-row input:focus { border: 0; box-shadow: 0 0 0 4px rgba(185, 240, 85, .35); }
.mn-row input:disabled { opacity: .8; }
.mn-console input[type='range'] { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; margin: 22px 0; padding: 0; border: 0; border-radius: 6px; background: linear-gradient(90deg, var(--lime) var(--fill, 50%), rgba(232, 246, 236, .16) var(--fill, 50%)); box-shadow: none; cursor: pointer; }
.mn-console input[type='range']:focus { box-shadow: none; }
.mn-console input[type='range']::-webkit-slider-thumb { -webkit-appearance: none; width: 22px; height: 22px; border-radius: 50%; border: 0; background: #ffffff; box-shadow: 0 0 0 5px rgba(185, 240, 85, .3), 0 4px 10px rgba(0, 0, 0, .35); }
.mn-console input[type='range']::-moz-range-thumb { width: 22px; height: 22px; border-radius: 50%; border: 0; background: #ffffff; box-shadow: 0 0 0 5px rgba(185, 240, 85, .3), 0 4px 10px rgba(0, 0, 0, .35); }
.mn-go .btn { min-width: 168px; }
.mn-warn { margin: 0; color: #ffc2b8; font-size: 13.5px; }
.mn-fine { margin: 0; max-width: 100ch; color: var(--on-band-3); font-size: 12.5px; line-height: 1.6; }

/* Boosters. */
.mn-shop { display: grid; gap: 22px; padding: 30px; }
.mn-shop > * { min-width: 0; }
.mn-shop h2 { display: flex; align-items: center; gap: 10px; }
.mn-shop h2 .icon { width: 20px; height: 20px; color: var(--teal); }
.mn-tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.mn-tier { display: grid; align-content: start; min-width: 0; padding: 18px 20px 20px; border-radius: 22px; border: 1px solid var(--border); background: var(--surface); transition: border-color .2s, transform .2s, box-shadow .2s; }
.mn-tier:hover:not(.on) { border-color: var(--border-strong); transform: translateY(-2px); box-shadow: var(--shadow-sm); }
.mn-tier-k { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-3); font: 600 12.5px var(--font); }
.mn-tier-k em { padding: 2px 9px; border-radius: 999px; background: var(--lime); color: var(--lime-ink); font: 700 11px var(--font); font-style: normal; }
.mn-tier b { margin-top: 12px; font: 600 46px/0.95 var(--display); letter-spacing: -0.055em; }
.mn-tier b em { margin-left: 3px; font: 500 30px var(--display); font-style: normal; color: var(--text-2); }
.mn-tier-bar { display: block; height: 4px; margin-top: 16px; border-radius: 4px; background: var(--surface-2); overflow: hidden; }
.mn-tier-bar i { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, var(--teal), var(--leaf)); }
.mn-tier strong { margin-top: 14px; font: 600 17px/1.2 var(--display); letter-spacing: -0.03em; }
.mn-tier strong i { font: 500 12.5px var(--font); font-style: normal; color: var(--text-3); }
.mn-tier .btn { margin-top: 14px; width: 100%; height: 38px; justify-content: center; }
.mn-tier.on { border-color: transparent; color: var(--on-band); background: radial-gradient(110% 90% at 0% 0%, rgba(255, 255, 255, .13), transparent 62%), linear-gradient(160deg, var(--band-1), var(--band-2)); box-shadow: 0 24px 44px -28px rgba(9, 70, 67, .85); }
.mn-tier.on .mn-tier-k, .mn-tier.on strong i { color: var(--on-band-3); }
.mn-tier.on b, .mn-tier.on b em { color: var(--lime); }
.mn-tier.on strong { color: #ffffff; }
.mn-tier.on .mn-tier-bar { background: rgba(232, 246, 236, .14); }
.mn-tier.on .mn-tier-bar i { background: var(--lime); }
.mn-tier.on .btn.mn-lime { height: 38px; font-size: 13.5px; }
.mn-note { margin: 0; color: var(--text-3); font-size: 13px; line-height: 1.6; }

/* Leaderboard and latest rewards. */
.mn-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 20px; align-items: start; }
.mn-empty { padding: 4px 26px 26px; color: var(--text-3); font-size: 14px; }
.mn-rank { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--surface-2); color: var(--text-2); font: 700 12px var(--font); }
.mn-rank.top { background: var(--chip-on); color: var(--chip-on-fg); }
.mn-more { display: block; width: 100%; padding: 14px; border: 0; border-top: 1px solid var(--border); background: none; color: var(--brand); font: 600 13.5px var(--font); cursor: pointer; border-radius: 0 0 24px 24px; }
.mn-more:hover { background: var(--surface-2); }
.t-ok { color: var(--ok); }
.t-bad { color: var(--bad); }

@media (max-width: 1100px) {
  .mn-read { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 22px; }
  .mn-read > div:nth-child(3) { padding-left: 0; border-left: 0; }
  .mn-controls { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .mn-addr { grid-column: 1 / -1; }
  .mn-go .btn { width: 100%; }
}
@media (max-width: 900px) {
  .mn-launch { grid-template-columns: minmax(0, 1fr); padding: 30px; }
  .mn-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .mn-dark { padding: 22px 18px; border-radius: 24px; gap: 20px; }
  .mn-launch { padding: 26px 18px; }
  .mn-read .mn-big b { font-size: 42px; }
  .mn-read b { font-size: 24px; }
  .mn-read > div { padding: 0 14px; }
  .mn-controls { grid-template-columns: minmax(0, 1fr); }
  .mn-row .btn { width: 100%; }
  .mn-count div { min-width: 0; flex: 1 1 0; }
  .mn-count b { font-size: 30px; }
  .mn-facts dd { font-size: 20px; }
  .mn-facts > div { padding: 14px 16px; }
  .mn-shop { padding: 22px 18px; }
  .mn-tiers { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .mn-tier { padding: 16px; }
  .mn-tier b { font-size: 38px; }
  .mn-empty { padding: 0 18px 20px; }
}
@media (prefers-reduced-motion: reduce) {
  .mn-console.running .mn-state i { animation: none; }
  .mn-tier, .mn-bar i { transition: none; }
  .mn-tier:hover:not(.on) { transform: none; }
}
</style>
