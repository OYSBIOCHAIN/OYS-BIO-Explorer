<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { encodeFunctionData, decodeFunctionResult, isAddress } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import RewardSplit from '../components/RewardSplit.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, ensureChain, restoreAccount, sendTransaction, rpcCall, waitForReceipt, walletError } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { shopMismatch } from '../lib/pins.js';
import { SHOP_ABI, ERC20_ABI } from '../lib/mining-core.js';
import { GHAI_PAGE, coins } from '../lib/ghai-core.js';
import { isTestnet, sym, toast } from '../lib/store.js';
import { everySeen, clearSeen } from '../lib/seen.js';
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
const valid = computed(() => isAddress(address.value.trim()) && !/^0x0{40}$/.test(address.value.trim()));
const found = reactive([]);
const session = reactive({ started: 0, solutions: 0, earned: 0, ghai: 0, refused: 0 });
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
    // solutions kept for the next round are sent then, also when the miner was stopped meanwhile
    else if (held.length && i.work && i.work.epoch !== fullEpoch) release(i.work.epoch);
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
  const all = held.splice(0);
  const keep = all.filter((x) => x.s.epoch === epoch - 1);
  for (const x of all) if (!keep.includes(x)) Object.assign(x.entry, { status: 'refused', note: 'Its round was over before it could be sent' });
  fullEpoch = -1;
  for (const x of keep) send(x.s, x.entry);
}
function submit(s) {
  const entry = reactive({ nonce: s.nonce, epoch: s.epoch, status: 'sending', tx: '', note: '', ghai: '', at: Date.now() });
  found.unshift(entry);
  if (found.length > 8) found.pop();
  return send(s, entry);
}
// The line or the explorer was busy: the solution is good until the end of the next round, so it is sent again.
const busy = (e) => (!e.status || [429, 502, 503, 504].includes(e.status)) && !/this hour|daily limit/i.test(e.message);
async function send(s, entry, tries = 0) {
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
    const got = r.arrives != null ? Number(r.arrives) : Number(r.reward) * (1 - r.feeBps / 10000);
    session.earned += got;
    session.ghai += r.split ? Number(r.split.toGhai) : 0;
    entry.note = `${got.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${S.value}`;
    entry.ghai = r.split ? `${coins(r.split.toGhai)} ${S.value}` : '';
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
    if (tries && e.status === 409 && /already/i.test(e.message)) {
      entry.status = 'paid';
      entry.note = '(taken at the first try)';
      session.solutions++;
      loadAccount();
      return;
    }
    const now = info.value?.work?.epoch ?? s.epoch;
    if (busy(e) && tries < 8 && now - s.epoch <= 1) {
      entry.status = 'held';
      entry.note = 'Not sent yet: trying again';
      setTimeout(() => send(s, entry, tries + 1), Math.min(5000 * 2 ** tries, 60_000));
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
  if (!info.value || !info.value.enabled || !isAddress(a)) {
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
// Since contract version 1.3.0 a part of every reward goes to GHAI. null: a contract without it, and the page is as it was. Every large
// figure is what the miner gets; the whole and the part of GHAI stand beside it (RewardSplit).
const ghai = computed(() => (info.value && info.value.ghai) || null);
const oneReward = computed(() => (info.value && info.value.work ? (info.value.work.split || { toAccount: info.value.work.reward, toGhai: 0, reward: info.value.work.reward }) : null));
// one solution of the address typed in, with its booster; without an address the plain reward
const next = computed(() => (ghai.value ? (account.value && account.value.next) || oneReward.value : null));
const ghaiShare = computed(() => (ghai.value ? Number(ghai.value.perSolution.toGhai) / Number(ghai.value.perSolution.reward) : 0));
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
    const n = await ensureChain();
    // shop, payment token and the amount approved must be the ones built into the page for this chain
    const bad = shopMismatch(n.chainId, shop, t.id, t.priceRaw);
    if (bad) throw new Error(bad);
    const price = BigInt(t.priceRaw);
    const bal = await readCall(shop.paymentToken, ERC20_ABI, 'balanceOf', [me]);
    if (bal < price) throw new Error(`Your wallet holds ${(Number(bal) / 10 ** shop.paymentDecimals).toLocaleString('en-US')} ${shop.paymentSymbol}; this booster costs ${t.price.toLocaleString('en-US')} ${shop.paymentSymbol}.${isTestnet() ? ' Get test tUSD from the faucet.' : ''}`);
    const allowance = await readCall(shop.paymentToken, ERC20_ABI, 'allowance', [me, shop.address]);
    if (allowance < price) {
      buyMsg.value = `Step 1 of 2: allow the booster shop to take ${t.price.toLocaleString('en-US')} ${shop.paymentSymbol}…`;
      const h = await sendTransaction({ to: shop.paymentToken, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [shop.address, price] }), expect: me });
      mustSucceed(await waitForReceipt(h), 'The approval failed on the chain. Nothing was bought.');
    }
    buyMsg.value = 'Step 2 of 2: buy the booster…';
    const h = await sendTransaction({ to: shop.address, data: encodeFunctionData({ abi: SHOP_ABI, functionName: 'buy', args: [BigInt(t.id), target] }), expect: me });
    mustSucceed(await waitForReceipt(h), 'The purchase failed on the chain. Nothing was bought. A weaker booster cannot be bought while a stronger one is running.');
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
  return { sols, coins: sols * Number(oneReward.value.toAccount) * myBoost.value * (1 - fee), ghai: sols * Number(oneReward.value.toGhai) * myBoost.value };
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
// the free limit counts whole rewards; the figures shown are the miner's part of it
const freeCapShown = computed(() => (ghai.value ? Number(ghai.value.freeDaily.toAccount) : freeCap.value));
const freeUsedShown = computed(() => (ghai.value && account.value && account.value.freeUsed ? Number(account.value.freeUsed.toAccount) : freeUsed.value));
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
  timer = everySeen(load, 6000, () => ms.running || held.length > 0);
  clock = setInterval(() => tick.value++, 1000);
  if (!address.value && (await restoreAccount())) address.value = wallet.account;
  loadAccount();
});
watch(address, () => loadAccount());
onBeforeUnmount(() => {
  clearSeen(timer);
  clearInterval(clock);
  miner.stop();
});
</script>

<template>
  <div>
    <PageHead art="mining" :crumbs="['Mining']" title="Mining" quiet="in this browser tab."
      :sub="`Earn ${S} with your device's computing power. Every hash is a lottery ticket: the faster your device, the more rewards it wins.`" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.enabled" class="card pg-na"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'Mining is not running on this server' : 'Mining runs on the testnet for now' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'Mainnet mining opens at Network Launch, planned for 1 July 2027, after an external audit of the mining contract. The contract is audited internally; the external audit will be commissioned once funding is available. Try it now on the testnet: the rules are the same, the coins are test coins.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/mining`">Open testnet mining</a>
        </div>
      </section>

      <template v-else-if="info.notStarted">
        <div class="pg-deal" data-test="not-started">
          <section class="card pg-win mn-launch" aria-label="Start of mining">
            <div class="card-h"><h2>Starts at Network Launch</h2><span class="tag-r">Block {{ group(info.startBlock) }}</span></div>
            <div class="mn-when">
              <h3>Mining opens on {{ dateText(startAt / 1000) }}</h3>
              <p>The mining contract is deployed. Before block {{ group(info.startBlock) }} no solution is accepted and no {{ S }} is mined.</p>
              <p v-if="!isTestnet()" data-test="ghai-plan"><template v-if="!ghai"> From the Network Launch, 25% of every reward goes to <a :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a>, the health programme of the OysBio Foundation, and 75% to you.</template></p>
            </div>
            <div class="mn-count" aria-label="Time until mining starts">
              <div><b>{{ group(countdown.days) }}</b><span>days</span></div>
              <div><b>{{ String(countdown.hours).padStart(2, '0') }}</b><span>hours</span></div>
              <div><b>{{ String(countdown.minutes).padStart(2, '0') }}</b><span>minutes</span></div>
            </div>
          </section>
          <section class="card iv pg-act" aria-label="Try mining">
            <h2>Try it on the testnet first</h2>
            <p>The same rules and the same miner, with test coins that have no value.</p>
            <dl class="pg-rows">
              <div><dt>Free mining, per address</dt><dd>{{ ghai ? coins(ghai.freeDaily.toAccount) : fmt(info.params.freeDailyCap, 1) }} {{ S }} a day<RewardSplit v-if="ghai" :total="`${coins(ghai.freeDaily.reward)} ${S}`" :ghai="`${coins(ghai.freeDaily.toGhai)} ${S}`" /></dd></div>
              <div><dt>Per solution</dt><dd>{{ ghai ? coins(ghai.perSolution.toAccount) : fmt(info.params.baseReward, 2) }} {{ S }}, times your booster</dd></div>
              <div><dt>All miners together</dt><dd>{{ group(Math.round(ghai ? ghai.perDay.toAccount : info.params.rewardPerDay)) }} {{ S }} a day at most</dd></div>
              <div><dt>Runs</dt><dd>{{ info.params.durationDays > 36500 ? 'until the pool is used up' : `${fmt(info.params.durationDays / 365, 1)} years` }}</dd></div>
            </dl>
            <div class="pg-do"><a class="btn primary pg-cta" :href="`${testnetPath}/mining`">Open testnet mining</a></div>
          </section>
        </div>
        <div class="card pg-stats">
          <div class="pg-stat"><span>Block now</span><b>{{ group(info.head) }}</b><small>starts at {{ group(info.startBlock) }}</small></div>
          <div class="pg-stat"><span>Mining pool</span><b>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></b><small>filled from the Mining rewards allocation through its 48-hour public timelock</small></div>
          <div class="pg-stat"><span>Daily limit</span><b>{{ ghai ? coins(ghai.freeDaily.toAccount) : fmt(info.params.freeDailyCap, 1) }} <i>{{ S }}</i></b><small>per address without a booster; a booster removes it</small></div>
          <div class="pg-stat"><span>Contract</span><b class="mn-ct"><RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 6, 4) }}</RouterLink></b><small>read it on the explorer</small></div>
        </div>
      </template>

      <template v-else>
        <div v-if="info.paused" class="notice err"><b>Mining is paused.</b> The guardian paused the mining contract. Solutions are not paid until it is resumed.</div>

        <div class="pg-deal">
          <section class="card pg-win mn-console" :class="{ running: ms.running }" aria-label="Your miner">
            <div class="card-h"><h2>Your miner</h2><span v-if="ms.running" class="on-air"><i></i>Mining on {{ threads }} thread{{ threads > 1 ? 's' : '' }}</span><span v-else class="tag-r">Idle</span></div>
            <div class="mn-big"><span>Your hash rate</span><b data-test="rate">{{ rateText(ms.rate) }}</b><small>{{ share != null ? `about ${fmt(share * 100, 1)}% of the network` : 'start mining to measure' }}</small></div>
            <div class="mn-read">
              <div><span>Rewards this session</span><b data-test="earned">{{ fmt(session.earned, 4) }} <i>{{ S }}</i></b><small>{{ group(session.solutions) }} solution{{ session.solutions === 1 ? '' : 's' }} paid<RewardSplit v-if="ghai && session.ghai > 0" :ghai="`${coins(session.ghai)} ${S}`" /></small></div>
              <div><span>Expected per day</span><b>{{ perDay ? fmt(perDay.coins, 2) : '—' }} <i v-if="perDay">{{ S }}</i></b><small>{{ perDay ? `about ${fmt(perDay.sols, 1)} solutions a day` : 'at today’s difficulty' }}<RewardSplit v-if="ghai && perDay" :ghai="`${coins(perDay.ghai)} ${S}`" /></small></div>
              <div><span>Hashes this session</span><b>{{ bigText(ms.hashes) }}</b><small>tried by this device</small></div>
            </div>
            <div v-if="account && account.boost" data-test="boosted" class="mn-band"><span>Booster <b>{{ account.boost.bps / 10000 }}x</b> active on this address for {{ daysText(account.boost.secondsLeft) }} more</span><span>No daily limit</span></div>
            <div v-else-if="freeUsed != null && freeCap > 0" data-test="free-left" class="mn-band">
              <span>Free mining today: <b>{{ fmt(freeUsedShown, 2) }} of {{ fmt(freeCapShown, ghai ? 2 : 1) }} {{ S }}</b> used on this address</span><span>A booster removes the daily limit</span>
              <span class="pg-meter" aria-hidden="true"><i :style="{ width: `${Math.min(1, freeUsed / freeCap) * 100}%` }"></i></span>
            </div>
          </section>

          <section class="card iv pg-act mn-act" aria-label="Start mining">
            <label class="field">
              <span>Address that receives the rewards</span>
              <input v-model="address" data-test="address" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" :disabled="ms.running">
            </label>
            <button v-if="hasWallet() && !ms.running" class="btn mn-mine" type="button" @click="useWallet">Use my wallet</button>
            <label class="field mn-threads">
              <span>Threads <b>{{ threads }} of {{ cores() }}</b></span>
              <input v-model.number="threads" type="range" min="1" :max="cores()" step="1" :style="{ '--fill': `${threadFill}%` }">
            </label>
            <div v-if="next" class="mn-next" data-test="next-reward">
              <span>Each solution pays you{{ account && account.boost ? ', with your booster' : '' }}</span>
              <b>{{ coins(next.toAccount) }} <i>{{ S }}</i></b>
              <RewardSplit :total="`${coins(next.reward)} ${S}`" :ghai="`${coins(next.toGhai)} ${S}`" :share="ghaiShare" />
            </div>
            <p class="pg-small">Rewards are sent straight to your address. The OysBio relayer pays the gas and keeps {{ info.relayer ? info.relayer.feeBps / 100 : 0 }}% of {{ ghai ? 'your part' : 'each reward' }}; your address, the relayer and the fee are part of the hash, so no one can take your reward.</p>
            <div class="pg-do">
              <button v-if="!ms.running" data-test="start" class="btn primary pg-cta" type="button" :disabled="!valid || !info.relayer || info.paused" @click="start">Start mining</button>
              <button v-else data-test="stop" class="btn pg-cta" type="button" @click="stop">Stop</button>
              <p v-if="!info.relayer" class="pg-small mn-warn">This server has no relayer. Use the command-line miner with your own key.</p>
              <p class="pg-small">Mining keeps your processor busy: expect heat and battery use, and keep this tab open.</p>
            </div>
          </section>
        </div>

        <div v-if="isTestnet()" class="notice warn"><b>Testnet.</b> Rewards are test coins with no value. The mining contract is audited internally; an external audit will be commissioned once funding is available.</div>

        <section v-if="found.length" class="card">
          <div class="pg-h"><h2>This session</h2><span class="sub">{{ group(session.solutions) }} paid · {{ group(session.refused) }} refused</span></div>
          <div class="table-wrap rows"><table>
            <thead><tr><th>Solution</th><th>Result</th><th>Transaction</th></tr></thead>
            <tbody>
              <tr v-for="f in found" :key="f.nonce" data-test="found" :data-status="f.status">
                <td class="mono c-l">{{ short(f.nonce, 8, 6) }}</td>
                <td class="c-r" :class="{ 't-ok': f.status === 'paid', 't-bad': f.status === 'refused' }">{{ f.status === 'sending' ? 'Sending…' : f.status === 'paid' ? `Paid ${f.note}` : f.note }}<RewardSplit v-if="f.ghai" plain :ghai="f.ghai" /></td>
                <td class="c-w"><RouterLink v-if="f.tx" class="mono" :to="`/tx/${f.tx}`">{{ short(f.tx, 10, 6) }}</RouterLink></td>
              </tr>
            </tbody>
          </table></div>
        </section>

        <div class="card pg-stats">
          <div class="pg-stat"><span>Network hash rate</span><b>{{ rateText(info.stats.hashrate) }}</b><small>last hour</small></div>
          <div class="pg-stat"><span>Difficulty</span><b>{{ bigText(info.work.hashesPerSolution) }}</b><small>hashes per solution on average</small></div>
          <div class="pg-stat"><span>This round</span><b>{{ fmt(info.work.solved, 1) }} <i>/ {{ info.params.targetPerEpoch }}</i></b><span class="pg-meter" aria-hidden="true"><i :style="{ width: `${roundShare * 100}%` }"></i></span><small>{{ blocksLeft }} blocks left in round {{ group(info.work.epoch) }}</small></div>
          <div class="pg-stat"><span>Reward per solution</span><b>{{ fmt(oneReward.toAccount, 4) }} <i>{{ S }}</i></b><small v-if="!ghai">fixed until mining ends</small><RewardSplit v-else :total="`${coins(oneReward.reward)} ${S}`" :ghai="`${coins(oneReward.toGhai)} ${S}`" /></div>
          <div class="pg-stat"><span>Paid per day, all miners</span><b>{{ group(Math.round(ghai ? ghai.perDay.toAccount : info.params.rewardPerDay)) }} <i>{{ S }}</i></b><small v-if="!ghai">the same however many miners join</small><RewardSplit v-else :total="`${coins(ghai.perDay.reward)} ${S}`" :ghai="`${coins(ghai.perDay.toGhai)} ${S}`" /></div>
          <div class="pg-stat"><span>Mining pool</span><b>{{ fmt(info.pool.balance, 0) }} <i>{{ S }}</i></b><small>{{ info.params.durationDays > 36500 ? `about ${fmt(info.pool.daysLeft, 0)} days at the full daily rate; mining runs until it is used up` : info.ended ? 'mining has ended' : `ends at block ${group(info.params.endBlock)}, about ${fmt(info.params.durationDays / 365, 1)} years` }}</small></div>
          <div v-if="freeCap > 0" class="pg-stat" data-test="free-cap"><span>Free mining limit</span><b>{{ fmt(freeCapShown, ghai ? 2 : 1) }} <i>{{ S }}</i></b><RewardSplit v-if="ghai" :total="`${coins(ghai.freeDaily.reward)} ${S}`" :ghai="`${coins(ghai.freeDaily.toGhai)} ${S}`" /><small>per address per day; a booster removes it</small></div>
          <div v-else class="pg-stat"><span>Mining period</span><b>{{ info.params.durationDays > 36500 ? 'Until empty' : `${fmt(info.params.durationDays / 365, 1)} years` }}</b><small>{{ info.params.durationDays > 36500 ? 'runs until the mining pool is used up' : `ends at block ${group(info.params.endBlock)}` }}</small></div>
          <div class="pg-stat"><span>Miners, last 24 hours</span><b>{{ group(info.stats.miners24h) }}</b><small>{{ group(info.stats.solutions24h) }} {{ Number(info.stats.solutions24h) === 1 ? 'reward' : 'rewards' }} paid</small></div>
        </div>

        <section v-if="info.shop" class="card mn-shop">
          <div class="card-h"><h2>Boosters</h2><span class="sub">For {{ valid ? short(address.trim(), 8, 6) : 'the address in “Your miner”' }}</span></div>
          <p class="mn-lead">Multiply the rewards of your own mining for {{ tiers[0] ? tiers[0].days : 30 }} days, with no daily limit. Paid in {{ info.shop.paymentSymbol }}{{ isTestnet() ? ' (test dollars from the faucet)' : '' }}.</p>
          <div class="mn-tiers">
            <div v-for="t in tiers" :key="t.id" class="mn-tier" :class="{ on: account && account.boost && account.boost.bps === t.boostBps }">
              <b>{{ t.boostBps / 10000 }}<em>×</em></b>
              <span class="pg-meter" aria-hidden="true"><i :style="{ width: `${Math.max(8, ((t.boostBps / 10000 - 1) / (maxBoost - 1)) * 100)}%` }"></i></span>
              <strong>{{ t.price.toLocaleString('en-US') }} <i>{{ info.shop.paymentSymbol }}</i></strong>
              <small>{{ account && account.boost && account.boost.bps === t.boostBps ? 'Active now' : `for ${t.days} days` }}</small>
              <button class="btn" type="button" :data-test="`buy-${t.id}`" :disabled="buying >= 0 || info.shop.paused || !hasWallet()" @click="buy(t)">{{ buying === t.id ? 'Buying…' : account && account.boost && account.boost.bps === t.boostBps ? 'Extend' : 'Buy' }}</button>
            </div>
          </div>
          <p v-if="buyMsg" data-test="buy-msg" class="pg-msg mn-buymsg">{{ buyMsg }}</p>
          <p class="pg-cap">
            A booster multiplies the rewards of the solutions your own device finds. It pays nothing if you do not mine, and it does not make the pool pay more: boosted solutions count with their weight, so the difficulty rises for everyone. Buying the same booster again extends it; a stronger one replaces a weaker one. Payment goes to the OysBio treasury.
            A booster is not an investment and promises no return: what it earns depends on your hash rate, the hash rate of all miners and the price of {{ S }}.
          </p>
        </section>

        <div class="mn-grid">
          <section class="card">
            <div class="pg-h"><h2>Top miners</h2><span class="sub">last 24 hours · {{ info.stats.miners24h }} {{ Number(info.stats.miners24h) === 1 ? 'miner' : 'miners' }}</span></div>
            <p v-if="!recent || !recent.leaders.length" class="pg-empty"><b>No rewards in the last 24 hours</b>The first solution takes the top line.</p>
            <div v-else class="table-wrap rows pair"><table>
              <thead><tr><th>#</th><th>Miner</th><th class="r">Rewards</th><th class="r">Share</th><th class="r">Earned</th></tr></thead>
              <tbody>
                <tr v-for="(l, i) in recent.leaders" :key="l.address">
                  <td class="c-x"><span class="mono faint">{{ i + 1 }}</span></td>
                  <td class="c-l"><Addr :address="l.address" /></td>
                  <td class="r c-r" data-l="Rewards">{{ group(l.solutions) }}</td>
                  <td class="r c-l" data-l="Share">{{ fmt(l.share * 100, 1) }}%</td>
                  <td class="r c-r" data-l="Earned">{{ fmt(l.reward, 2) }} {{ S }}</td>
                </tr>
              </tbody>
            </table></div>
          </section>

          <section class="card">
            <div class="pg-h"><h2>Latest rewards</h2><span class="sub">{{ ghai ? coins(ghai.toAccounts) : fmt(info.pool.totalPaid, 2) }} {{ S }} paid in {{ group(info.pool.totalSolutions) }} {{ Number(info.pool.totalSolutions) === 1 ? 'reward' : 'rewards' }}</span></div>
            <div v-if="ghai" class="mn-ghai"><RewardSplit :total="`${coins(ghai.rewards)} ${S}`" :ghai="`${coins(ghai.toGhai)} ${S}`" /><span v-if="Number(ghai.waiting) > 0" data-test="ghai-waits">{{ coins(ghai.waiting) }} {{ S }} of it wait in the contract to be sent on</span></div>
            <p v-if="!recent || !recent.items.length" class="pg-empty"><b>No rewards yet</b>Every paid solution shows here.</p>
            <template v-else>
              <div class="table-wrap rows pair"><table>
                <thead><tr><th>Block</th><th>Miner</th><th class="r">Reward</th><th>Transaction</th></tr></thead>
                <tbody>
                  <tr v-for="x in latest" :key="x.tx">
                    <td class="c-r" data-l="Block"><RouterLink :to="`/block/${x.block}`">{{ group(x.block) }}</RouterLink></td>
                    <td class="c-l mn-who"><Addr :address="x.beneficiary" /></td>
                    <td class="r c-l" :title="x.relayed ? 'Sent by the relayer' : 'Sent from the miner’s own address'"><span class="mn-got">{{ fmt(x.reward, 4) }} {{ S }}<RewardSplit v-if="x.toGhai" plain :ghai="`${coins(x.toGhai)} ${S}`" /></span></td>
                    <td class="c-r"><RouterLink class="mono" :to="`/tx/${x.tx}`">{{ short(x.tx, 6, 4) }}</RouterLink></td>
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
              <li><b>A round starts</b>Every {{ info.params.epochSeconds / 60 }} minutes a new round starts with a new challenge taken from a block hash, so no one can mine ahead.</li>
              <li><b>You search</b>Your device tries nonces until <code>keccak256(challenge, your address, relayer, fee, nonce)</code> falls below the target. Each solution earns {{ fmt(oneReward.toAccount, 4) }} {{ S }} (times your booster).</li>
              <li><b>The pool pays</b>The network aims at {{ info.params.targetPerEpoch }} solutions per round (about {{ group(Math.round(info.params.solutionsPerDay)) }} a day, {{ group(Math.round(info.params.rewardPerDay)) }} {{ S }}{{ ghai ? ' with the part for GHAI' : '' }}) and pays at most {{ info.params.maxPerEpoch }}. When miners get faster or buy boosters the target gets harder, at most 4 times per round, so the daily payout stays the same and is shared by hash power.</li>
            </ol>
          </div>
          <div>
            <h3>Rules</h3>
            <ul>
              <li v-if="ghai">{{ ghai.shareBps / 100 }}% of every reward goes to <a :href="GHAI_PAGE" target="_blank" rel="noopener">GHAI</a>, the health programme of the OysBio Foundation. It is taken when the reward is paid, and the large figures here are what you get after it.</li>
              <li v-if="info.params.durationDays > 36500">Rewards come from the Mining rewards allocation: no new coins are created. All miners together get at most {{ group(Math.round(ghai ? ghai.perDay.toAccount : info.params.rewardPerDay)) }} {{ S }} a day, and mining runs until the pool is used up.</li>
              <li v-else>Rewards come from the Mining rewards allocation ({{ group(Math.round(Number(info.params.scheduledTotal))) }} {{ S }}): no new coins are created. The pool is spent evenly over {{ fmt(info.params.durationDays / 365, 1) }} years, then mining ends; anything left goes back to the treasury through the timelock.</li>
              <li v-if="freeCap > 0">Free mining pays an address at most {{ fmt(freeCapShown, ghai ? 2 : 1) }} {{ S }} per day (UTC), whatever its device. A booster removes this limit and multiplies the rewards.</li>
              <li>Mining does not make blocks and does not secure the chain: blocks are made by the validators. Mining is a fair way to hand out coins by work.</li>
              <li>Faster miner: the command-line miner (<code>node oysbio-miner.mjs <span class="nw">--address 0x…</span> <span class="nw">--threads 8</span></code>) uses all cores of a computer or server; see the <RouterLink to="/developers">developer docs</RouterLink>. Anyone may write a faster one, for example for graphics cards: the rules are public.</li>
            </ul>
          </div>
          <p class="pg-foot">Contract <RouterLink class="mono" :to="`/address/${info.address}`">{{ short(info.address, 8, 6) }}</RouterLink><template v-if="info.relayer"> · relayer <RouterLink class="mono" :to="`/address/${info.relayer.address}`">{{ short(info.relayer.address, 8, 6) }}</RouterLink></template> · API <code>GET /api/mining</code>, <code>POST /api/mining/submit</code>.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* before the start: the time left */
.mn-when { padding: 30px 28px 0; }
.mn-when h3 { margin: 0; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); text-wrap: balance; }
.mn-when p { margin: 10px 0 0; max-width: 46ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.mn-count { display: grid; grid-template-columns: 1.35fr 1fr 1fr; margin-top: auto; padding-top: 34px; }
.mn-count div { display: grid; gap: 10px; padding: 22px 26px 26px; border-top: 1px solid var(--hair); border-left: 1px solid var(--hair); }
.mn-count div:first-child { padding-left: 28px; border-left: 0; }
.mn-count b { font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; }
.mn-count span { font-size: var(--fs-small); color: var(--t3); }
.mn-ct a { font-size: var(--fs-h3); letter-spacing: var(--ls-h3); border-bottom: 1px solid var(--link); }

/* the miner */
.mn-big { display: grid; gap: 6px; padding: 30px 28px 32px; margin-block: auto; }
.mn-big span, .mn-read span { font-size: var(--fs-small); color: var(--t3); }
.mn-big b { font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mn-big small { margin-top: 6px; font-size: var(--fs-small); color: var(--t2); }
.mn-read { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-top: 1px solid var(--hair); }
.mn-read > div { display: grid; align-content: start; gap: 6px; min-width: 0; padding: 18px 16px 20px 22px; border-left: 1px solid var(--hair); }
.mn-read > div:first-child { padding-left: 28px; border-left: 0; }
.mn-read b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mn-read b i { font: 500 var(--fs-mono) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.mn-read small { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.mn-band { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px 18px; padding: 15px 28px 18px; border-top: 1px solid var(--hair); font-size: var(--fs-small); color: var(--t2); }
.mn-band b { font-weight: 500; color: var(--t1); }
.mn-band > span:nth-child(2) { color: var(--t3); }
.mn-band .pg-meter { flex: 0 0 100%; margin: 6px 0 0; }
.mn-next { display: grid; gap: 4px; }
.mn-next > span:first-child { font-size: var(--fs-small); color: var(--t2); }
.mn-next b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.mn-next b i { font: 500 var(--fs-small) var(--font); font-style: normal; letter-spacing: 0; color: var(--t3); }
.mn-ghai { display: flex; flex-wrap: wrap; gap: 2px 18px; padding: 12px 26px; border-bottom: 1px solid var(--hair); font-size: var(--fs-small); color: var(--t3); }
.mn-got { display: block; }
.nw { white-space: nowrap; }
@media (min-width: 721px) { .mn-grid :is(th, td) { padding-inline: 9px; } }
.mn-mine { align-self: flex-start; height: 40px; margin-top: -6px; }
.mn-threads > span b { float: right; font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--t1); }
.mn-act input[type='range'] { -webkit-appearance: none; appearance: none; width: 100%; height: 40px; min-height: 0 !important; margin: -4px 0 -8px; padding: 0 !important; border: 0 !important; border-radius: 4px !important; background: linear-gradient(90deg, #072e2b var(--fill, 50%), #dbe4d4 var(--fill, 50%)) center / 100% 4px no-repeat !important; box-shadow: none; cursor: pointer; }
.mn-act input[type='range']::-webkit-slider-thumb { -webkit-appearance: none; width: 24px; height: 24px; border-radius: 50%; border: 6px solid #072e2b; background: #fff; box-shadow: 0 3px 8px rgba(7, 46, 43, .22); }
.mn-act input[type='range']::-moz-range-thumb { width: 12px; height: 12px; border-radius: 50%; border: 6px solid #072e2b; background: #fff; }
.mn-warn { color: var(--bad); }

/* boosters */
.mn-shop { overflow: hidden; }
.mn-lead { margin: 0; padding: 20px 26px; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.mn-tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); overflow: hidden; border-top: 1px solid var(--hair); }
.mn-tier { display: grid; align-content: start; min-width: 0; padding: 22px 24px 24px; box-shadow: -1px 0 0 var(--hair), 0 -1px 0 var(--hair); }
.mn-tier.on { background: rgba(232, 246, 236, .06); }
.mn-tier > b { font: 500 var(--fs-h2)/.95 var(--display); letter-spacing: var(--ls-h2); }
.mn-tier > b em { margin-left: 2px; font: 500 var(--fs-h3) var(--display); font-style: normal; color: var(--t3); }
.mn-tier .pg-meter { margin: 18px 0 16px; }
.mn-tier strong { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.mn-tier strong i { font: 500 var(--fs-mono) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.mn-tier small { margin-top: 3px; font-size: var(--fs-small); color: var(--t3); }
.mn-tier.on small { color: #d3f5e3; }
.mn-tier .btn { width: 100%; height: 42px; margin-top: 18px; justify-content: center; }
.mn-buymsg { margin: 0 24px 18px; }

.mn-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 9px; align-items: start; }
.mn-more { display: block; width: 100%; padding: 15px; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; border-radius: 0 0 29px 29px; transition: color .2s; }
.mn-more:hover { color: var(--t1); }
.t-ok { color: var(--ok); }
.t-bad { color: var(--bad); }
@media (max-width: 1100px) { .mn-grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 720px) {
  .mn-who { order: -1; }
  .mn-when { padding: 24px 18px 0; }
  .mn-when h3 { font-size: var(--fs-h3); }
  .mn-count { padding-top: 26px; }
  .mn-count div, .mn-count div:first-child { padding: 18px 10px 20px 18px; }
  .mn-big { padding: 24px 18px 26px; }
  .mn-read { grid-template-columns: minmax(0, 1fr); }
  .mn-read > div, .mn-read > div:first-child { grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; gap: 2px 14px; padding: 14px 18px; border-left: 0; border-top: 1px solid var(--hair); }
  .mn-read > div:first-child { border-top: 0; }
  .mn-read b { grid-row: 1 / span 2; grid-column: 2; align-self: center; font-size: var(--fs-h3); text-align: right; }
  .mn-band { padding: 14px 18px 16px; }
  .mn-ghai { padding: 12px 18px; }
  .mn-lead { padding: 18px; }
  .mn-tiers { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mn-tier { padding: 18px; }
  .mn-tier > b { font-size: var(--fs-h2); }
  .mn-buymsg { margin: 0 18px 16px; }
  .mn-grid { gap: 6px; }
}
.pg-small:is(.mn-warn, .mn-warn.mn-warn) { color: var(--bad); }
@media (min-width: 721px) and (max-width: 1000px) { .mn-tiers:has(> .mn-tier:nth-child(5):last-child) { grid-template-columns: repeat(5, minmax(0, 1fr)); } .mn-tier { padding-inline: 14px; } }
@media (max-width: 720px) {
  .mn-tier:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
</style>
