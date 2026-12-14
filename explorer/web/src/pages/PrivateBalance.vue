<script setup>
// Off-chain transfers (testnet): a balance kept in OysBio's books instead of on the chain. Coins are paid in to one
// ordinary address of OysBio and paid out again with ordinary transactions, both visible in the explorer. What happens in
// between, a transfer from one account to another, is a request signed by the sender and written down by the service
// (private-balance/): no transaction is made, so there is nothing for an explorer to show.
//
// What this page does not leave to the server:
//   - the address coins are paid in to is built into the page (lib/pins.js), so an answer naming another one is refused;
//   - the wallet signs exactly what moves (who, to whom, how much, until when), so the server cannot move anything else;
//   - a signed request is kept until its answer arrives and only ever sent again as it is: it cannot be paid twice;
//   - the proof that a balance is counted in the published total is calculated here, and the coins behind it are read
//     through the visitor's own wallet.
// The session is kept in this tab's memory only and ends with the page.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { formatUnits, getAddress } from 'viem';
import { PageHead, Loading } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, sendTransaction, signTypedData, rpcCall, waitForReceipt, walletError } from '../lib/wallet.js';
import { isTestnet, sym } from '../lib/store.js';
import { short } from '../lib/format.js';
import { net, explorerHref } from '../lib/net.js';
import { pinMismatch } from '../lib/pins.js';
import { PURPOSE, typedData, transferMessage, withdrawalMessage, parseAmount, recipientProblem, checkProof } from '../lib/private-balance-core.js';

const API = '/private-balance';
const GWEI = 10n ** 9n;
const GAS_KEEP = 2n * 10n ** 15n;
const TABS = [['send', 'Send'], ['add', 'Add'], ['withdraw', 'Withdraw']];
const WAITS = [[0, 'No delay'], [3600, 'Within 1 hour'], [21600, 'Within 6 hours'], [84600, 'Within 1 day']];

const info = ref(null);
const reserves = ref(null);
const loadError = ref('');
const session = ref(null);
const me = ref(null);
const walletBal = ref(null);
const tab = ref('send');
const f = reactive({ amount: '', to: '', wait: 0 });
const busy = ref('');
const msg = ref('');
const done = ref(null);
const held = ref(null);
const adding = ref(null);
const proof = reactive({ busy: false, error: '', result: null });
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);

const S = computed(() => sym());
const on = computed(() => !!(info.value && info.value.available));
const lim = computed(() => {
  const l = (info.value && info.value.limits) || {};
  return Object.fromEntries(['minDeposit', 'minTransfer', 'minWithdraw', 'withdrawFee', 'dayOut', 'maxTotal'].map((k) => [k, BigInt(l[k] || 0)]));
});
const balance = computed(() => (me.value ? BigInt(me.value.balance) : 0n));
const dayLeft = computed(() => (me.value ? BigInt(me.value.dayLeft) : 0n));
const maxSend = computed(() => (balance.value < dayLeft.value ? balance.value : dayLeft.value));
const maxOut = computed(() => (maxSend.value > lim.value.withdrawFee ? maxSend.value - lim.value.withdrawFee : 0n));
const onWay = computed(() => (me.value ? me.value.activity.filter((a) => a.kind === 'withdrawal' && ['waiting', 'queued', 'sent'].includes(a.status)).reduce((s, a) => s + BigInt(a.amount), 0n) : 0n));

// amounts are shown whole: the books know 9 decimals; what the chain holds below that is cut, never rounded up
function fmt(v) {
  if (v == null) return '—';
  const [i, fr = ''] = formatUnits(BigInt(v), 18).split('.');
  const frac = fr.slice(0, 9).replace(/0+$/, '');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
}
const clock = (ts) => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// ---- what the service says, and the clock it goes by: a device whose clock is wrong would sign requests already over ----
let offset = 0;
const serverNow = () => Math.floor(Date.now() / 1000) + offset;
async function load() {
  try {
    const i = await api(`${API}/info`);
    const bad = i && i.available ? pinMismatch(i.chainId, 'privateBalance', i) : null;
    info.value = bad ? { available: false, reason: `This page does not use this service: ${bad}.` } : i;
    if (on.value) {
      offset = Number(i.time) - Math.floor(Date.now() / 1000);
      if (!Number.isFinite(offset) || Math.abs(offset) < 5) offset = 0;
      reserves.value = (await api(`${API}/reserves`)).snapshot;
    }
    loadError.value = '';
  } catch (e) {
    if (!info.value) loadError.value = e.message;
  }
}

// ---- opening the balance: one signature, no transaction ----
const ids = () => ({ chainId: info.value.chainId, house: info.value.house });
async function unlock() {
  busy.value = 'Check your wallet…';
  try {
    const account = getAddress(await connect());
    await ensureChain();
    if ((await rpcCall('eth_getCode', [account, 'latest'])) !== '0x') throw new Error('This account is a contract (a smart wallet). A private balance needs an account with a key of its own.');
    const c = await post(`${API}/challenge`, { account });
    // the words the wallet shows are this page's, not the server's
    const message = { account, purpose: PURPOSE, nonce: c.nonce, expiresAt: String(c.expiresAt) };
    const signature = await signTypedData(typedData('SignIn', ids(), message));
    const s = await post(`${API}/login`, { account, nonce: c.nonce, signature });
    session.value = { account: account.toLowerCase(), token: s.token };
    await refreshMe();
    if (me.value && balance.value === 0n && !me.value.activity.length) tab.value = 'add';
    await refreshWallet();
  } catch (e) {
    lock();
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
function lock() {
  const s = session.value;
  session.value = null;
  me.value = null;
  walletBal.value = null;
  held.value = null;
  done.value = null;
  adding.value = null;
  Object.assign(proof, { busy: false, error: '', result: null });
  Object.assign(f, { amount: '', to: '', wait: 0 });
  msg.value = '';
  if (s) post(`${API}/logout`, { token: s.token }).catch(() => {});
}
async function refreshMe() {
  const s = session.value;
  if (!s) return;
  try {
    const r = await post(`${API}/me`, { token: s.token });
    // an answer that arrives after the balance was closed, or for another account, is not shown
    if (session.value !== s || r.account !== s.account) return;
    me.value = r;
    // a request whose answer was lost is in the book after all: nothing has to be sent again
    const h = held.value;
    if (h && !busy.value && r.activity.some((a) => a.ref && a.ref.toLowerCase() === h.body.message.nonce.toLowerCase())) finished(h);
  } catch (e) {
    if (e.status === 401 && session.value === s && !busy.value && !held.value) {
      lock();
      msg.value = 'Your balance was closed after an hour. Open it again.';
    }
  }
}
async function refreshWallet() {
  if (!session.value || !wallet.account) return;
  try {
    walletBal.value = BigInt(await rpcCall('eth_getBalance', [wallet.account, 'latest']));
  } catch {
    walletBal.value = null;
  }
}
watch(() => wallet.account, (a) => {
  if (session.value && a !== session.value.account) lock();
});

// ---- the form ----
function setTab(k) {
  if (busy.value || held.value) return;
  tab.value = k;
  Object.assign(f, { amount: '', to: '', wait: 0 });
  msg.value = '';
  done.value = null;
  if (k === 'add') refreshWallet();
}
watch(() => [f.amount, f.to, f.wait], () => {
  if (busy.value || held.value || !(f.amount || f.to)) return;
  msg.value = '';
  done.value = null;
});
const amount = computed(() => parseAmount(f.amount));
const toBad = computed(() => (tab.value === 'add' ? '' : recipientProblem(f.to, { self: session.value && session.value.account, house: info.value && info.value.house, allowSelf: tab.value === 'withdraw' })));
const toSelf = computed(() => !!(tab.value === 'withdraw' && !toBad.value && session.value && f.to.trim().toLowerCase() === session.value.account));
const addMax = computed(() => (walletBal.value != null && walletBal.value > GAS_KEEP ? ((walletBal.value - GAS_KEEP) / GWEI) * GWEI : 0n));
const top = computed(() => (tab.value === 'send' ? maxSend.value : tab.value === 'withdraw' ? maxOut.value : addMax.value));
const action = computed(() => {
  const no = (label) => ({ ok: false, label });
  if (!hasWallet()) return no('Install a wallet to open it');
  if (busy.value) return no(busy.value);
  if (!session.value) return { ok: true, label: 'Open my balance', run: 'unlock' };
  if (held.value) return { ok: true, label: 'Try again', run: 'again' };
  if (info.value.paused) return no('Paused at the moment');
  if (me.value && me.value.frozen) return no('This balance is on hold');
  const a = amount.value;
  if (tab.value === 'add') {
    if (!info.value.accepting) return no('No more coins are taken in right now');
    if (adding.value) return no('Waiting for your last one first');
    if (!f.amount) return no('Enter an amount');
    if (a == null) return no(f.amount.includes(',') ? 'Use a point: 1.5, not 1,5' : 'Use digits, at most 9 decimals');
    if (a < lim.value.minDeposit) return no(`At least ${fmt(lim.value.minDeposit)} ${S.value}`);
    if (walletBal.value != null && a > addMax.value) return no('Not enough in your wallet');
    return { ok: true, label: `Add ${fmt(a)} ${S.value}`, run: 'add' };
  }
  if (!balance.value) return { ok: true, label: 'Add coins first', run: 'toAdd' };
  if (!f.to.trim()) return no('Enter the address');
  if (toBad.value) return no('Check the address');
  if (!f.amount) return no('Enter an amount');
  if (a == null) return no(f.amount.includes(',') ? 'Use a point: 1.5, not 1,5' : 'Use digits, at most 9 decimals');
  const out = tab.value === 'withdraw';
  const min = out ? lim.value.minWithdraw : lim.value.minTransfer;
  if (a < min) return no(`At least ${fmt(min)} ${S.value}`);
  if (a > top.value) return no(a + (out ? lim.value.withdrawFee : 0n) <= balance.value ? `At most ${fmt(top.value)} ${S.value} today` : 'Not enough in your balance');
  return out ? { ok: true, label: `Withdraw ${fmt(a)} ${S.value}`, run: 'withdraw' } : { ok: true, label: `Send ${fmt(a)} ${S.value}`, run: 'send' };
});
async function go() {
  const a = action.value;
  if (!a.ok) return;
  msg.value = '';
  if (a.run === 'unlock') return unlock();
  if (a.run === 'toAdd') return setTab('add');
  if (a.run === 'again') return deliver();
  if (a.run === 'add') return add();
  return move(a.run);
}
// the wallet may have been switched to another account without telling the page
async function sameAccount() {
  const self = session.value.account;
  if ((await connect()) !== self) throw new Error('Your wallet uses another account now. Open its balance first.');
  return self;
}

// ---- a transfer or a withdrawal: signed once, delivered until the service answered ----
async function move(kind) {
  busy.value = 'Check your wallet…';
  done.value = null;
  const s = session.value;
  let request = null;
  try {
    const value = amount.value;
    const to = getAddress(f.to.trim());
    const self = await sameAccount();
    const t = serverNow();
    // a withdrawal with a delay leaves at a moment chosen here by chance, so it does not follow the click
    const notBefore = kind === 'withdraw' && f.wait ? t + 60 + randomBelow(f.wait - 60) : 0;
    const message = kind === 'send'
      ? transferMessage({ from: self, to, amount: value, now: t })
      : withdrawalMessage({ account: self, to, amount: value, fee: lim.value.withdrawFee, notBefore, now: t });
    const signature = await signTypedData(typedData(kind === 'send' ? 'PrivateTransfer' : 'Withdrawal', ids(), message));
    request = { kind, path: kind === 'send' ? '/transfer' : '/withdraw', body: { message, signature }, to, amount: value, notBefore };
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
  // closed while the wallet was open: the signed request is dropped, it was never sent
  if (!request || session.value !== s) return;
  held.value = request;
  await deliver();
}
function randomBelow(n) {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0] % n;
}
function finished(r) {
  held.value = null;
  done.value = r;
  msg.value = '';
  Object.assign(f, { amount: '', to: '', wait: 0 });
}
// Only an answer that says no (4xx) ends a request. No answer, or a service that is away, leaves it open: the same signed
// request goes out again, and the service answers a repeat with what it did the first time.
async function deliver() {
  const r = held.value;
  if (!r) return;
  busy.value = r.kind === 'send' ? 'Sending…' : 'Asking for the payout…';
  let last = null;
  try {
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((x) => setTimeout(x, 1500 * i));
      if (held.value !== r) return;
      try {
        await post(API + r.path, r.body);
        if (held.value !== r) return;
        finished(r);
        await refreshMe();
        return;
      } catch (e) {
        if (held.value !== r) return;
        last = e;
        if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
          held.value = null;
          msg.value = e.message;
          await refreshMe();
          return;
        }
      }
    }
    msg.value = `No clear answer yet${last && last.status ? ` (${last.message})` : ''}. Try again sends the same signed request, so it can never be paid twice.`;
  } finally {
    busy.value = '';
  }
}

// ---- adding: an ordinary transaction to the address built into this page ----
async function add() {
  busy.value = 'Check your wallet…';
  done.value = null;
  const s = session.value;
  try {
    const value = amount.value;
    await sameAccount();
    const hash = await sendTransaction({ to: info.value.house, value });
    f.amount = '';
    adding.value = { hash, amount: value, block: 0 };
    busy.value = 'Waiting for the block…';
    const r = await waitForReceipt(hash, { isStopped: () => session.value !== s });
    if (session.value !== s) return;
    if (!r) {
      adding.value = null;
      throw new Error('The transaction is not in a block yet. It is added to your balance once it is, also when this page is closed.');
    }
    if (r.status !== '0x1') {
      adding.value = null;
      throw new Error('The transaction failed. Only its gas fee was paid.');
    }
    adding.value = { ...adding.value, block: Number(r.blockNumber) };
    refreshWallet();
  } catch (e) {
    if (session.value === s) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const addSteps = computed(() => {
  const a = adding.value;
  if (!a || !a.block || !info.value) return 0;
  return Math.max(0, Math.min(info.value.confirmations, info.value.scanned - a.block + info.value.confirmations));
});

// ---- the proof of reserves ----
async function checkMine() {
  Object.assign(proof, { busy: true, error: '', result: null });
  const s = session.value;
  try {
    const p = await post(`${API}/proof`, { token: s.token });
    // the same snapshot everybody sees, or two people could be shown two totals
    const pub = (await api(`${API}/reserves`)).snapshot;
    reserves.value = pub;
    if (!pub || pub.root !== p.snapshot.root || pub.owed !== p.snapshot.owed || pub.block !== p.snapshot.block) throw new Error('A new count was made this moment. Check again.');
    const mine = checkProof(p, s.account);
    const tag = '0x' + Number(pub.block).toString(16);
    await ensureChain();
    const b = await rpcCall('eth_getBlockByNumber', [tag, false]);
    if (!b || b.hash !== pub.blockHash) throw new Error(`Block ${pub.block} of this count is not the one your wallet sees.`);
    const coins = BigInt(await rpcCall('eth_getBalance', [info.value.house, tag]));
    await refreshMe();
    if (session.value !== s) return;
    // With nothing moved since the count, it must be the balance itself. (A withdrawal can have left long after it was asked for.)
    const acts = me.value ? me.value.activity : [];
    const still = acts.length > 0 && acts.every((a) => a.at < pub.at - 120 && (a.kind !== 'withdrawal' || (['done', 'returned'].includes(a.status) && a.at < pub.at - 2 * 86400)));
    proof.result = {
      mine, owed: BigInt(pub.owed), coins, block: pub.block, at: pub.at, covered: coins >= BigInt(pub.owed),
      wrong: still && mine !== balance.value, later: mine === 0n && !acts.some((a) => a.at < pub.at - 120),
    };
  } catch (e) {
    if (session.value === s) proof.error = walletError(e);
  } finally {
    proof.busy = false;
  }
}

// ---- what is shown of the activity ----
const who = (a) => short(getAddress(a), 8, 6);
const LINES = {
  deposit: () => 'Added from your wallet',
  sent: (a) => `To ${who(a.to)}`,
  received: (a) => `From ${who(a.from)}`,
  withdrawal: (a) => `Withdrawn to ${who(a.to)}`,
};
const STATE = { waiting: 'Waits for its time', queued: 'Next in line', sent: 'On its way', returned: 'Given back' };
const plus = (a) => a.kind === 'deposit' || a.kind === 'received';
const moved = (a) => (a.kind === 'withdrawal' ? BigInt(a.amount) + BigInt(a.fee) : BigInt(a.amount));

let timer = null;
let tick = 0;
async function beat() {
  if (document.hidden) return;
  tick++;
  const moving = !!adding.value || onWay.value > 0n;
  if (moving || tick % 4 === 0) await load();
  if (session.value && (moving || tick % 2 === 0)) await refreshMe();
  const a = adding.value;
  if (a && a.block && me.value && me.value.activity.some((x) => x.tx && x.tx.toLowerCase() === a.hash.toLowerCase())) {
    adding.value = null;
    done.value = { kind: 'add', amount: a.amount };
    refreshWallet();
  }
}
onMounted(async () => {
  await Promise.all([load(), restoreAccount().catch(() => {})]);
  timer = setInterval(() => beat().catch(() => {}), 4000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  lock();
});
</script>

<template>
  <div>
    <PageHead :crumbs="['Off-chain transfers']" title="Off-chain transfers." quiet="Nothing to find in the explorer."
      sub="Pay coins in once, then send them to anyone with a signature. No transaction is made, so a transfer is in OysBio's books and nowhere on the chain." />
    <div class="wrap desk pg-wrap">
      <div v-if="loadError" class="notice err" data-test="pb-error"><b>This page could not load.</b> {{ loadError }}</div>
      <Loading v-else-if="!info" />
      <section v-else-if="!on" class="card pg-na" data-test="pb-closed">
        <div>
          <h3>{{ isTestnet() ? 'Not running here yet' : 'On the testnet only' }}</h3>
          <p v-if="isTestnet()">{{ info.reason || 'Come back later.' }}</p>
          <p v-else>Off-chain transfers are being tried with test coins. They come to Mainnet only after an independent audit.</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/private/balance`">Open it on the testnet</a>
        </div>
      </section>

      <template v-else>
        <p class="notice warn" data-test="pb-notice"><b>Testnet, and OysBio holds the coins.</b> While coins are in this balance they lie at an address of OysBio, and OysBio can see every transfer. Reviewed by OysBio only, no independent audit yet. Test coins, no value.</p>
        <p v-if="info.paused" class="notice err" data-test="pb-paused"><b>Paused.</b> The service stopped itself to check something. Balances are kept; nothing can be sent or withdrawn until it goes on.</p>
        <div class="pg-deal pb-open">
          <div class="pg-col">
            <section class="card pb-bal" aria-label="Private balance">
              <div class="card-h"><h2>Private balance</h2><button v-if="session" type="button" class="pb-link" data-test="pb-lock" @click="lock">Close</button><span v-else class="tag-r">Closed</span></div>
              <div class="pb-balb">
                <template v-if="me">
                  <b class="pb-num" data-test="pb-balance">{{ fmt(balance) }} <i>{{ S }}</i></b>
                  <p class="pb-sub"><span data-test="pb-day">Up to {{ fmt(dayLeft) }} {{ S }} more can leave today.</span><span v-if="onWay" data-test="pb-onway">{{ fmt(onWay) }} {{ S }} on the way out.</span></p>
                </template>
                <template v-else>
                  <b class="pb-num pb-hidden" aria-label="Hidden until you open it"><span aria-hidden="true">0,000.00 {{ S }}</span></b>
                  <p class="pb-sub">Open it with a signature from your wallet. That is not a transaction and costs nothing.</p>
                </template>
              </div>
            </section>

            <section v-if="me" class="card">
              <div class="card-h"><h2>Your book</h2><span class="tag-r">shown to you only</span></div>
              <p v-if="!me.activity.length" class="pg-empty" data-test="pb-empty"><b>Nothing here yet</b>Add coins from this wallet, or let somebody send you some.</p>
              <ul v-else class="pb-book" data-test="pb-book">
                <li v-for="(a, i) in me.activity" :key="(a.ref || a.tx || '') + a.kind + i" :data-kind="a.kind" :data-status="a.status">
                  <time>{{ clock(a.at) }}</time>
                  <div>
                    <b>{{ LINES[a.kind](a) }}</b>
                    <small v-if="a.kind === 'withdrawal'">
                      <template v-if="a.status !== 'done'">{{ STATE[a.status] }}<template v-if="a.status === 'waiting'">, {{ clock(a.notBefore) }}</template><template v-if="a.reason">: {{ a.reason }}</template></template>
                      <a v-if="a.tx && a.status !== 'returned'" :href="explorerHref(`/tx/${a.tx}`)" target="_blank" rel="noopener">transaction</a>
                    </small>
                    <small v-else-if="a.kind === 'deposit'"><a :href="explorerHref(`/tx/${a.tx}`)" target="_blank" rel="noopener">transaction</a></small>
                    <small v-else>no transaction</small>
                  </div>
                  <span class="pb-amt" :class="{ plus: plus(a), off: a.status === 'returned' }">{{ plus(a) ? '+' : '−' }}{{ fmt(moved(a)) }}</span>
                </li>
              </ul>
            </section>

            <section class="card">
              <div class="card-h"><h2>Who sees what</h2></div>
              <table class="pb-who">
                <thead><tr><th></th><th>In the explorer</th><th>At OysBio</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Add</th><td>Your address, the amount, the time</td><td>The same</td></tr>
                  <tr class="hot"><th scope="row">Send</th><td><b>Nothing</b></td><td>Sender, receiver, amount, time</td></tr>
                  <tr><th scope="row">Withdraw</th><td>The receiving address, the amount, the time</td><td>The same, and whose balance it left</td></tr>
                </tbody>
              </table>
              <p class="pg-cap">Adding 73.5 and withdrawing 73.5 an hour later tells everybody it was you. Use other amounts, a delay and an address you have not used before.</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>Is the money there?</h2><span v-if="reserves" class="tag-r">block {{ reserves.block.toLocaleString('en-US') }}</span></div>
              <div v-if="reserves" class="pb-res">
                <dl>
                  <div><dt>Coins at the address</dt><dd data-test="pb-coins">{{ fmt(reserves.held) }} {{ S }}</dd></div>
                  <div><dt>Owed to everybody</dt><dd data-test="pb-owed">{{ fmt(reserves.owed) }} {{ S }}</dd></div>
                </dl>
                <p>Every 10 minutes all balances are written into one fingerprint. Your device can check that your balance is in it, and your wallet that the coins are on the chain. That the total is right can only be checked by somebody who sees every balance; nobody from outside has done that yet.</p>
                <div class="pb-prove">
                  <button type="button" class="btn" :disabled="!session || proof.busy" data-test="pb-check" @click="checkMine">{{ proof.busy ? 'Checking…' : session ? 'Check my balance' : 'Open your balance to check it' }}</button>
                  <a :href="explorerHref(`/address/${info.house.toLowerCase()}`)" target="_blank" rel="noopener">The address in the explorer</a>
                </div>
                <div v-if="proof.result" class="pb-ok" :class="{ bad: !proof.result.covered || proof.result.wrong }" role="status" data-test="pb-proof">
                  <p v-if="proof.result.wrong"><b>The count has {{ fmt(proof.result.mine) }} {{ S }} of yours, your book has {{ fmt(balance) }}.</b> Nothing moved since {{ clock(proof.result.at) }}, so the two should be equal. Tell us.</p>
                  <p v-else-if="proof.result.mine > 0n"><b>{{ fmt(proof.result.mine) }} {{ S }} of yours is counted</b> in the book of {{ clock(proof.result.at) }}. What changed since then is in the next one.</p>
                  <p v-else-if="proof.result.later"><b>Your coins came after this count</b> of {{ clock(proof.result.at) }}. They are in the next one, in about 10 minutes.</p>
                  <p v-else><b>Nothing of yours is in this book.</b> If you had a balance at {{ clock(proof.result.at) }}, tell us.</p>
                  <p v-if="proof.result.covered"><b>The total is covered.</b> Your wallet reads {{ fmt(proof.result.coins) }} {{ S }} at the address in block {{ proof.result.block.toLocaleString('en-US') }}.</p>
                  <p v-else><b>The address holds less than is owed.</b> Do not add coins, and tell us.</p>
                </div>
                <p v-if="proof.error" class="pb-ok bad" role="status" data-test="pb-proof-error">{{ proof.error }}</p>
              </div>
              <p v-else class="pg-empty">The first count is made a few minutes after the start.</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>The rules</h2></div>
              <dl class="pb-rules">
                <div><dt>Send</dt><dd>free, at once, from {{ fmt(lim.minTransfer) }} {{ S }}; it cannot be undone</dd></div>
                <div><dt>Receive</dt><dd>nothing to set up: whoever has the key of the address opens this page and finds the coins</dd></div>
                <div><dt>Add</dt><dd>from {{ fmt(lim.minDeposit) }} {{ S }}, counted after {{ info.confirmations }} blocks, about a minute; less than that is lost to you, and so are coins sent from an exchange or a contract</dd></div>
                <div><dt>Withdraw</dt><dd>{{ fmt(lim.withdrawFee) }} {{ S }} for the gas, from {{ fmt(lim.minWithdraw) }} {{ S }}</dd></div>
                <div><dt>In 24 hours</dt><dd>{{ fmt(lim.dayOut) }} {{ S }} can leave one balance, in at most {{ info.limits.transfersPerDay }} transfers and {{ info.limits.withdrawalsPerDay }} withdrawals</dd></div>
              </dl>
            </section>
          </div>

          <section class="card iv pg-act pb-ticket" data-test="pb-form" aria-label="Move coins">
            <div class="pb-tabs" role="tablist" aria-label="What to do">
              <button v-for="[k, label] in TABS" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :disabled="!!busy || !!held" :data-test="`pb-tab-${k}`" @click="setTab(k)">{{ label }}</button>
            </div>
            <form class="pb-form" novalidate @submit.prevent="go">
              <label v-if="tab !== 'add'" class="pb-to">
                <span>{{ tab === 'send' ? 'To' : 'To this address on the chain' }}</span>
                <input v-model="f.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :disabled="!!busy || !!held || !session" data-test="pb-to">
                <small v-if="f.to && toBad" class="bad" data-test="pb-to-bad">{{ toBad }}</small>
                <small v-else-if="toSelf" data-test="pb-to-self">This is the account of this balance: anybody can connect the two.</small>
              </label>
              <div class="pb-leg">
                <div class="pb-row">
                  <span>{{ tab === 'add' ? 'From your wallet' : tab === 'send' ? 'Amount' : 'They receive' }}</span>
                  <span v-if="session" class="pb-max">up to <b class="mono">{{ fmt(top) }}</b><button v-if="top > 0n" type="button" class="pb-link" :disabled="!!busy || !!held" data-test="pb-max" @click="f.amount = formatUnits(top, 18)">Max</button></span>
                </div>
                <div class="pb-in">
                  <input v-model="f.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held || !session" data-test="pb-amount">
                  <b>{{ S }}</b>
                </div>
              </div>
              <label v-if="tab === 'withdraw'" class="pb-to">
                <span>When</span>
                <select v-model.number="f.wait" :disabled="!!busy || !!held || !session" data-test="pb-wait">
                  <option v-for="[v, t] in WAITS" :key="v" :value="v">{{ t }}</option>
                </select>
                <small v-if="f.wait">It leaves at a moment chosen by chance, so nobody sees when you asked. It cannot be called back.</small>
              </label>
              <dl v-if="session && tab === 'withdraw' && amount" class="pb-facts">
                <div><dt>Fee for the gas</dt><dd class="mono">{{ fmt(lim.withdrawFee) }} {{ S }}</dd></div>
                <div><dt>Leaves your balance</dt><dd class="mono" data-test="pb-total">{{ fmt(amount + lim.withdrawFee) }} {{ S }}</dd></div>
              </dl>
              <div v-if="adding" class="pb-way" role="status" data-test="pb-adding">
                <b>{{ fmt(adding.amount) }} {{ S }} on its way in</b>
                <span>{{ adding.block ? `block ${addSteps} of ${info.confirmations}` : 'waiting for the block' }}</span>
                <i><em :style="{ width: `${(addSteps / info.confirmations) * 100}%` }"></em></i>
                <a :href="explorerHref(`/tx/${adding.hash}`)" target="_blank" rel="noopener">transaction</a>
              </div>
              <div v-if="held && !busy" class="pb-held" role="status" data-test="pb-held">
                <b>{{ held.kind === 'send' ? 'Not confirmed yet' : 'Payout not confirmed yet' }}</b>
                {{ fmt(held.amount) }} {{ S }} to {{ short(held.to, 8, 6) }}
              </div>
              <button type="submit" class="btn primary pg-cta" :disabled="!action.ok" data-test="pb-go">{{ action.label }}</button>
              <p v-if="msg" class="pb-msg" role="alert" data-test="pb-msg">{{ msg }}</p>
              <div v-if="done" class="pb-done" role="status" data-test="pb-done">
                <template v-if="done.kind === 'send'"><b>{{ fmt(done.amount) }} {{ S }} sent to {{ short(done.to, 8, 6) }}</b><p>No transaction was made. Tell them to open this page with that address.</p></template>
                <template v-else-if="done.kind === 'withdraw'"><b>{{ fmt(done.amount) }} {{ S }} will go to {{ short(done.to, 8, 6) }}</b><p>{{ done.notBefore ? `It leaves ${clock(done.notBefore)} or shortly after.` : 'It leaves in a few seconds.' }} This page can be closed.</p></template>
                <template v-else><b>{{ fmt(done.amount) }} {{ S }} added</b><p>You can send it now.</p></template>
              </div>
            </form>
            <p class="pg-small pb-foot">
              <template v-if="tab === 'send'">You sign who gets how much. Nobody can change it, and nobody can take it back.</template>
              <template v-else-if="tab === 'add'">An ordinary transaction to <span class="mono">{{ short(info.house, 8, 6) }}</span>, visible in the explorer. Send from this page only: coins from an exchange or a contract cannot be matched to you.</template>
              <template v-else>An ordinary transaction from OysBio's address, visible in the explorer. It does not name you.</template>
            </p>
          </section>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pb-balb { display: grid; gap: 10px; padding: 34px 30px 32px; }
.pb-num { display: block; font: 500 clamp(40px, 5vw, 68px)/1 var(--display); letter-spacing: -.06em; font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.pb-num i { font: 500 .34em var(--mono); letter-spacing: 0; color: var(--t3); }
.pb-hidden span { display: inline-block; filter: blur(14px); user-select: none; opacity: .7; }
.pb-sub { display: flex; flex-wrap: wrap; gap: 0 .45em; margin: 0; max-width: 52ch; font-size: 15px; line-height: 1.6; color: var(--t2); }
.pb-link { border: 0; background: none; padding: 8px 6px; margin: -8px -6px; color: var(--t2); font: 500 13px var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.pb-link:hover { color: var(--t1); text-decoration-color: currentColor; }
.pb-link[disabled] { opacity: .5; cursor: not-allowed; }

/* the book: when, what, how much */
.pb-book { list-style: none; margin: 0; padding: 0; max-height: 560px; overflow: auto; }
.pb-book li { display: grid; grid-template-columns: 112px minmax(0, 1fr) auto; gap: 4px 18px; align-items: baseline; padding: 15px 26px; border-top: 1px solid var(--hair); }
.pb-book li:first-child { border-top: 0; }
.pb-book time { font: 400 12.5px var(--mono); color: var(--t3); }
.pb-book b { font: 500 15px var(--font); color: var(--t1); }
.pb-book small { display: block; margin-top: 2px; font-size: 13px; line-height: 1.5; color: var(--t3); }
.pb-book a, .pb-prove a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.pb-amt { font: 500 18px var(--display); letter-spacing: -.028em; font-variant-numeric: tabular-nums; color: var(--t2); }
.pb-amt.plus { color: var(--t1); }
.pb-amt.off { color: var(--t3); text-decoration: line-through; }

.pb-who { width: 100%; border-collapse: collapse; font-size: 14.5px; line-height: 1.55; }
.pb-who :is(th, td) { padding: 15px 26px 15px 0; text-align: left; vertical-align: top; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t2); font-weight: 400; white-space: normal; text-transform: none; letter-spacing: 0; }
.pb-who thead th { border-top: 0; font: 500 10.5px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.pb-who :is(th, td):first-child { width: 118px; padding-left: 26px; }
.pb-who tbody th { font: 500 14.5px/1.55 var(--font); color: var(--t1); }
.pb-who .hot b { font: 500 22px/1.1 var(--display); letter-spacing: -.035em; color: var(--t1); }

.pb-res { display: grid; gap: 18px; padding: 22px 26px 26px; }
.pb-res dl { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 26px; margin: 0; }
.pb-res dt { font-size: 13.5px; color: var(--t3); }
.pb-res dd { margin: 4px 0 0; font: 500 20px var(--display); letter-spacing: -.03em; font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.pb-res > p { margin: 0; max-width: 62ch; font-size: 14.5px; line-height: 1.62; color: var(--t2); }
.pb-prove { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px; font-size: 14px; }
.pb-ok { display: grid; gap: 8px; padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: 14.5px; line-height: 1.6; color: var(--t2); }
.pb-ok p { margin: 0; }
.pb-ok b { font-weight: 500; color: var(--t1); }
.pb-res > .pb-ok.bad { background: var(--bad-soft); color: var(--bad); }
.pb-ok.bad b { color: var(--bad); }

.pb-rules { margin: 0; padding: 4px 26px 8px; }
.pb-rules > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 14px 0; border-top: 1px solid var(--hair); font-size: 14.5px; line-height: 1.6; }
.pb-rules > div:first-child { border-top: 0; }
.pb-rules dt { color: var(--t3); }
.pb-rules dd { margin: 0; color: var(--t2); }

/* the ticket, on ivory */
.pb-ticket { align-self: start; position: sticky; top: 92px; gap: 0; }
.pb-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; margin: 0 0 20px; padding: 4px; border-radius: 999px; background: #eaf0e4; }
.pb-tabs button { height: 42px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 14.5px var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.pb-tabs button:hover { color: var(--t1); }
.pb-tabs button.on { background: #072e2b; color: #fff; }
.pb-tabs button[disabled] { cursor: default; }
.pb-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; width: 100%; max-width: none; margin: 0; }
.pb-to { display: grid; grid-template-columns: minmax(0, 1fr); gap: 7px; }
.pb-to > span { font: 500 10.5px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.pb-to :is(input, select) { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 13.5px var(--mono); }
.pb-to select { font: 500 14.5px var(--font); }
.pb-to :is(input, select):focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.pb-to :is(input, select)[disabled], .pb-in input[disabled] { opacity: .6; }
.pb-to small { font-size: 13px; line-height: 1.5; color: var(--t3); }
.pb-to small.bad { color: var(--bad); }
.pb-leg { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; box-shadow: inset 0 0 0 1px transparent; transition: box-shadow .2s; }
.pb-leg:focus-within { box-shadow: inset 0 0 0 1px var(--t1); }
.pb-row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; font-size: 13.5px; color: var(--t3); }
.pb-max { display: inline-flex; gap: 8px; align-items: baseline; }
.pb-max b { font-weight: 500; font-size: 12.5px; color: var(--t2); }
.pb-max .pb-link { color: var(--t1); font-size: 13.5px; }
.pb-in { display: flex; align-items: baseline; gap: 12px; margin-top: 8px; }
.pb-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--t1); font: 500 40px/1.15 var(--display); letter-spacing: -.055em; font-variant-numeric: tabular-nums; }
.pb-in input::placeholder { color: var(--t3); opacity: .45; }
.pb-in b { font: 500 15px var(--mono); color: var(--t3); }
.pb-facts { margin: 0; display: grid; font-size: 14px; }
.pb-facts div { display: flex; justify-content: space-between; gap: 14px; padding: 9px 0; border-top: 1px solid var(--hair); }
.pb-facts dt { color: var(--t3); }
.pb-facts dd { margin: 0; color: var(--t1); font-size: 13.5px; }
.pb-way { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; align-items: baseline; padding: 16px 18px; border-radius: 16px; background: #f1f5eb; font-size: 13.5px; color: var(--t3); }
.pb-way b { font: 500 14.5px var(--font); color: var(--t1); }
.pb-way i { grid-column: 1 / -1; height: 3px; border-radius: 3px; background: #dbe4d4; overflow: hidden; }
.pb-way em { display: block; height: 100%; background: #0c5f5a; transition: width .6s; }
.pb-way a { color: var(--t2); text-underline-offset: 3px; }
.pb-held { padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: 13.5px; line-height: 1.55; }
.pb-held b { display: block; font-weight: 500; }
.pb-msg { margin: 0; padding: 14px 18px; border-radius: 16px; background: var(--fill-2); color: var(--t1); font-size: 13.5px; line-height: 1.55; overflow-wrap: anywhere; }
.pb-done { padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: 13.5px; line-height: 1.55; color: var(--t2); }
.pb-done b { font: 500 15px var(--font); color: var(--t1); }
.pb-done p { margin: 3px 0 0; }
.pb-foot { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--hair); }

@media (max-width: 1020px) {
  .pb-open > .pg-col { display: contents; }
  .pb-open > .pg-col > * { order: 3; }
  .pb-open > .pg-col > .pb-bal { order: 1; }
  .pb-ticket { order: 2; position: static; }
}
@media (max-width: 720px) {
  .pb-balb { padding: 26px 18px 24px; }
  .pb-book li { grid-template-columns: minmax(0, 1fr) auto; padding: 14px 18px; }
  .pb-book time { grid-column: 1 / -1; }
  .pb-res { padding: 18px; }
  .pb-res dl { grid-template-columns: minmax(0, 1fr); }
  .pb-rules { padding: 2px 18px 6px; }
  .pb-rules > div { grid-template-columns: minmax(0, 1fr); gap: 3px; padding: 13px 0; }
  .pb-who :is(th, td) { padding: 13px 14px 13px 0; font-size: 14px; }
  .pb-who :is(th, td):first-child { width: 84px; padding-left: 18px; }
  .pb-leg { padding: 16px 16px 18px; }
  .pb-in input { font-size: 32px; }
}
/* the whole address stays visible on a phone: its last characters are what people compare */
@media (max-width: 440px) {
  .pb-to input { padding: 0 12px; font-size: 11.6px; letter-spacing: -.025em; }
}
</style>
