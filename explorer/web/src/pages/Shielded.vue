<script setup>
// Private transactions version 2: notes and zero-knowledge proofs. On the Testnet, and on the Mainnet as an optional trial with
// limits. The coins lie in the private vault of the chain; adding and withdrawing are visible there, what happens in between is a
// proof that the validators check without seeing who pays whom or how much.
//
// What this page does not leave to the server (lib/shielded-client.js):
//   - it shows only a state that a quorum of the validators signed; every page of the feed and of the list is checked against it;
//   - the keys come from one signature of a fixed text, asked for twice before anything is registered or added, and stay in this
//     tab;
//   - the proof is made here, in a worker; the service gets the order with its proof, nothing else;
//   - the private address of a 0x address comes from the list with its owner's signature.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRaw, watch } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { getAddress, stringToHex, toFunctionSelector } from 'viem';
import { PageHead, Loading } from '../components/Ui.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, sendTransaction, signTypedData, rpcCall, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { store, loadStats, isTestnet, sym, copy } from '../lib/store.js';
import { short } from '../lib/format.js';
import { net, apiBase, explorerHref } from '../lib/net.js';
import { post } from '../lib/api.js';
import * as c from '../lib/shielded-core.js';
import * as v1 from '../lib/private-tx-core.js';
import * as sc from '../lib/shielded-client.js';
import { SWITCH_DATE, late } from '../lib/private-switch.js';
import { v2, learnV2 } from '../lib/private-v2.js';
import { prove, stop as stopProver } from '../lib/shielded-prover.js';
import ChatNote from '../components/ChatNote.vue';
import { pqFromApi } from '../lib/pq-core.js';

// Two things can be done: put coins in, and send them on. Where a send arrives is a choice inside it: in the private balance of
// the receiver ('send'), or as ordinary coins in a wallet, paid by the vault in public ('withdraw').
const TABS = [['add', 'Add'], ['send', 'Send']];
const main = !isTestnet(); // the Mainnet: real coins, a trial
const GAS_KEEP = 2n * 10n ** 15n;
const CLOCK = 900;
const PRICE = c.LIMITS.price;

const info = ref(null);
const s = ref(null); // the newest state two validators signed
const loadError = ref('');
// { owner, number, listed, old, lost, address }: the balance is open; old: with the keys of an earlier registration; lost: and this wallet does not
// make the newest ones, so nothing may be paid to the own address from here
const me = ref(null);
const earlier = (n) => Array.from({ length: Math.min(n - 1, 40) }, (_, i) => n - 1 - i);
const view = reactive({ claimed: false, balance: 0n, notes: 0, history: [], reading: '', turn: 0 }); // turn: goes up with every reading; what is worked out from the notes is worked out again then
const waiting = ref(null); // { amount, nonce, blocked } in gwei, of the own address
const walletBal = ref(null);
const tab = ref('send');
const rows = ref([{ to: '', amount: '' }]);
const paste = reactive({ open: false, text: '', problem: '' });
const out = reactive({ to: '', amount: '' });
const addAmount = ref('');
const busy = ref('');
const msg = ref('');
const done = ref(null);
const held = ref(null); // an order with its proof whose answer is not known yet
const agreed = ref(false); // the Mainnet: the terms of the trial, before the first coins go in
const adding = ref(null); // { from, hash, amount (wei), block }
const loose = ref(null); // the account that gets no private address: its wallet signs the key text in two ways, or it is in a country where this is not offered
const looseWhy = ref('loose'); // 'loose' | 'region' | 'blocked'
const otherKeys = ref(null); // the list has other keys of this address: { number }
const pieces = ref(false); // the balance is in too many notes for this order
const proving = ref(null); // { stage, got, total, t0, seconds }
const head = ref(0);
const slow = ref(false); // the calculation of the registration is a long one today
let svc = null;
let keys = null, feed = null, dir = null, notes = null, offset = 0, openOut = [], openAt = 0, openReads = 0, waited = [];

const S = computed(() => sym());
const on = computed(() => !!(info.value && info.value.open && s.value));
// not offered in the country of the visitor (the Mainnet only): what is inside can be read and withdrawn, nothing else
const leaving = computed(() => info.value?.leaving === true); // the trial is over: the same for everybody
const refused = computed(() => info.value?.region?.allowed === false);
const refusal = computed(() => (leaving.value ? { title: 'The trial is over.', label: 'The trial is over', text: sc.trial.ended } : { title: 'Not offered where you are.', label: 'Not offered where you are', text: sc.trial.region }));
const tabs = computed(() => (refused.value ? [['withdraw', 'Withdraw']] : me.value?.old ? TABS.filter(([k]) => k !== 'add') : TABS));
const shown = computed(() => (tab.value === 'withdraw' && !refused.value ? 'send' : tab.value)); // the tab that the open form belongs to
const prefix = computed(() => (info.value ? c.NETWORKS[sc.CHAIN].prefix : 'oyst'));
// the limits of the vault for deposits, where it is a contract: { until, most, held } in seconds and gwei
const limits = computed(() => { const d = info.value?.deposits; return d ? { until: d.until, most: BigInt(d.most), held: d.held === null ? null : BigInt(d.held) } : null; });
const ended = computed(() => !!limits.value && Math.floor(Date.now() / 1000) + offset >= limits.value.until);
// an end more than twenty years away is none: a real end is announced before
const openEnd = computed(() => !!limits.value && limits.value.until - Date.now() / 1000 > 20 * 366 * 86_400);
const room = computed(() => (limits.value && limits.value.held !== null ? (limits.value.most > limits.value.held ? limits.value.most - limits.value.held : 0n) : null));
const endText = computed(() => (limits.value ? new Date(limits.value.until * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''));
// nine days after the end of the deposits: a full vault needs about 15 days to empty, and the trial is closed before the release
const outText = computed(() => (limits.value ? new Date((limits.value.until + 9 * 86_400) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''));
const lower = (a) => String(a || '').trim().toLowerCase();
const who = (a) => (/^0x/.test(a) ? short(getAddress(a), 8, 6) : short(a, 10, 6));
const fmt = (gwei) => sc.show(gwei);
const clock = (ts) => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const now = () => Math.floor(Date.now() / 1000) + offset;
// The end of an order: by the service's clock, but never more than 2 minutes past what this device's own clock allows.
// The time of /info is not signed, so a service that says it is later than it is gets no longer-lived order.
const deadlineFrom = (at) => Math.min(at + sc.validFor(info.value.limits.deadline), Math.floor(Date.now() / 1000) + sc.validFor(info.value.limits.deadline) + 120);
const gwei = (text) => sc.toGwei(v1.parseAmount(text));
// "1.500" is one and a half here and fifteen hundred in many countries: in a list nobody looks at each line, so such an amount is asked about
const grouped = (text) => /^([1-9]\d{0,2})[.,](\d{3})$/.exec(String(text).trim());
const unclear = (text) => { const m = grouped(text); return m ? `Write ${m[1]}${m[2]}, or ${m[1]}.${m[2]}0` : ''; };
const decimals = (text) => unclear(String(text).includes(',') ? text : '') || (String(text).includes(',') ? 'Use a point: 1.5, not 1,5' : 'Use digits, at most 9 decimals');
const MB = (n) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);

// ---- what the service says, checked ----
async function load() {
  try {
    const n = (store.stats || (await loadStats())).network;
    if (!sc.offered(n.chainId)) { info.value = { open: false }; return; }
    if (sc.CHAIN !== n.chainId || c.VAULT !== sc.NETWORK.vault) sc.useChain(n.chainId);
    svc ||= sc.service(`${apiBase()}/shielded`);
    const i = await svc.get('/info');
    learnV2(i);
    if (!i.open || !i.final) { info.value = { open: false }; loadError.value = ''; return; } // not open yet, or this explorer has no service behind it
    const d = Number(i.time) - Math.floor(Date.now() / 1000);
    if (i.chainId !== sc.CHAIN || lower(i.vault) !== c.VAULT) throw Object.assign(new Error('This is not the private service of this network. Nothing was sent to it.'), { code: 'service' });
    // with another time a service could get an order that it holds back until the deadline
    if (!Number.isFinite(d) || Math.abs(d) > CLOCK) throw Object.assign(new Error('The clock of this device and the one of the private service differ by more than 15 minutes. Let your device set its time by itself, then open this page again.'), { code: 'clock' });
    offset = Math.abs(d) > 5 ? Math.trunc(d) : 0;
    await fresh();
    info.value = i;
    loadError.value = '';
  } catch (e) {
    // before the start there may be no service yet that could answer: the page says when it starts, not that something is wrong
    if (!main && !v2.open && SWITCH_DATE && !late() && !['service', 'clock', 'statement'].includes(e.code)) { info.value = { open: false }; loadError.value = ''; return; }
    if (!info.value || ['service', 'clock', 'statement'].includes(e.code)) { info.value = null; s.value = null; loadError.value = e.message; }
  }
}
// A full page never changes, so the browser keeps it. When what was read does not fit the signatures, the next try asks the service itself.
const asked = { page: false, directory: false };
const read = (kind) => (n) => svc.bytes(`/${kind}/${n}`, asked[kind]);
const unfit = (e) => { if (e.code === 'feed') asked.page = true; if (e.code === 'list') asked.directory = true; };
const checked = (p) => p.catch((e) => { unfit(e); throw e; });
// Never back to an older state than the one that was shown: an answer that was overtaken on its way, or a service that shows old ones again.
// `top` outlives a failed loading, and two states for one step end it for this page: the next good answer does not make that right again.
// The browser keeps the last step it has seen: after a new load an older state is not taken for the latest one either.
let top = null, forked = false;
const kept = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* a browser that keeps nothing */ } };
const seenKey = () => `oysbio-private-seen-${sc.CHAIN}-${c.VAULT}`;
function newer(n) {
  if (!top) {
    const [seq, at] = (kept(seenKey()) || '').split('/').map(Number);
    if (n.seq < seq && n.at < at - 120) throw Object.assign(new Error('The private service shows an older state than this browser has seen before. Nothing can be sent from here. Load the page again in a few minutes.'), { code: 'statement' });
  }
  if (top && n.seq === top.seq && n.head !== top.head) forked = true;
  if (forked) throw Object.assign(new Error('Two different states were signed for the same step. Nothing can be sent from here. Please tell OysBio.'), { code: 'statement' });
  if (!top || n.seq > top.seq) { top = n; keep(seenKey(), `${n.seq}/${n.at}`); }
  return (s.value = top);
}
// A state is taken only when the anchor contract on the chain has the same step at its place (sc.checkAnchor), in a final block.
// The chain is read through the explorer of the network (POST /call), the host this page comes from or its sister host; where the
// explorer does not take the call (the wallet's own page) or answers for another block, from the public node of the network.
// While the step is on its way to the chain (seconds), the page keeps the state it already shows.
const chainCall = async (method, params) => {
  try {
    const r = await post('/call', { to: params[0].to, data: params[0].data, tag: params[1] });
    if (r && typeof r.result === 'string' && r.tag === params[1]) return r.result;
  } catch { /* below */ }
  return sc.rpcAt(sc.NETWORK.rpc, method, params);
};
async function fresh() {
  const n = sc.checkStatement(await svc.get('/statement'));
  for (let i = 0; ; i++) {
    if ((await sc.checkAnchor(n, { call: chainCall })) === 'ok') return newer(n);
    if (top) return top;
    if (i >= 4) throw Object.assign(new Error('The newest state of the private service is on its way to the chain. Try again in a moment.'), { code: 'busy' });
    await new Promise((r) => setTimeout(r, 2500));
  }
}
// The key that opens the record of a transfer. The page knows the ones OysBio has announced; with another one nothing is sealed before the user has
// read about it and said so, once in this browser.
const keyTaken = ref(''), keyKept = () => `oysbio-private-key-${sc.CHAIN}`;
const otherKey = computed(() => { const K = s.value?.key?.K; return !!K && !(sc.KNOWN_KEYS[sc.CHAIN] || []).includes(K) && keyTaken.value !== K && kept(keyKept()) !== K; });
function takeKey() { keyTaken.value = s.value.key.K; keep(keyKept(), keyTaken.value); }
// One reading of the feed and of the list after the other, each with one signed state for both: two at once would each read the same pages, and the
// later one might put an older state in the place of a newer one.
let line = Promise.resolve(), inLineNow = 0;
function inLine(work) {
  inLineNow++;
  const p = line.then(work).finally(() => { inLineNow--; });
  line = p.catch(() => {});
  return p;
}
const readList = () => inLine(async () => { const state = await fresh(); dir = await checked((dir || new sc.Directory()).update(state, read('directory'))); });

// for a hybrid account the OysBio Wallet signs, on a site, only
// the fixed key text of the private balance (from app.oys.bio). The orders of this page (the registration and the withdrawal of a
// waiting balance, both typed data, and the claim-back text) stay refused, so the page says so and sends them to the wallet's own
// Private page instead of asking for a signature that cannot come.
// Inside the wallet this same file is that Private page (wallet/sync-private.mjs copies it; build-private.mjs gives it the
// wallet's own lib/wallet.js, whose orders the wallet signs itself for its own page): there nothing is refused and no notice is
// shown. The wallet build is told apart by the extension page it runs in, and by its wallet object (unlocked, exists), which the
// explorer's wallet object does not have.
const IN_WALLET = (typeof location !== 'undefined' && location.protocol === 'chrome-extension:') || ('unlocked' in wallet && 'exists' in wallet);
const myPq = ref(null);
const hybrid = computed(() => !IN_WALLET && !!(myPq.value && myPq.value.active && myPq.value.enrolled && wallet.account && myPq.value.address.toLowerCase() === wallet.account.toLowerCase()));
watch(() => wallet.account, async (a) => {
  myPq.value = null;
  if (!a || IN_WALLET) return;
  let j = null;
  try { const r = await fetch(`${apiBase()}/pq-account/${a}`); j = r.ok ? await r.json() : null; } catch {}
  if (wallet.account === a) myPq.value = pqFromApi(j, a);
}, { immediate: true });
const HYBRID_ORDER = 'This wallet is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44). The wallet does not sign this request for a site. Do it in the OysBio Wallet: open its Private page.';
const hybridStop = () => Object.assign(new Error(HYBRID_ORDER), { code: 'hybrid' });
// ---- opening: the keys, the registration, the notes ----
async function ownKey() { // a contract cannot sign the text, and its coins belong to nobody here
  const account = await connect();
  await ensureChain();
  if (!/^0x0*$/.test((await rpcCall('eth_getCode', [account, 'latest'])) || '0x')) throw new Error('This account is a contract (a smart wallet). A private balance needs an account with a key of its own.');
  return account;
}
const readWaiting = (a) => svc.get(`/waiting/${a}`).then((w) => ({ amount: BigInt(w.amount), nonce: w.nonce, blocked: !!w.blocked }));
const LOOSE = () => Object.assign(new Error(sc.LOOSE), { code: 'loose' });
// old: the keys of an earlier registration of this address (a number below the listed one). What was paid to them still belongs to them: they
// read, send and withdraw. Nothing is registered or added with them.
async function open(again = false, old = 0) {
  const renew = again === true, lost = !!old && (!!otherKeys.value || me.value?.lost === true);
  busy.value = 'Check your wallet…';
  msg.value = '';
  loose.value = null;
  otherKeys.value = null;
  waiting.value = null;
  try {
    const account = await ownKey();
    await readList();
    const listed = dir.find(account);
    if (old && !(listed && old < listed.number)) throw new Error('This address was not registered that often.');
    const number = old || (renew ? (listed ? listed.number + 1 : 1) : listed ? listed.number : 1);
    // what waits under the address (version 1, or coins added before a registration) becomes private with the registration; a wallet that
    // is refused below can still take it out
    if (!listed || renew) waiting.value = await readWaiting(account);
    // the first time the text is signed twice: a wallet that signs it in two ways is refused here, before anything is registered
    // or added. The keys of a registered wallet are compared with the list; when they differ, one more signature tells which case
    // it is.
    const twice = !listed || renew;
    if (twice && refused.value) throw Object.assign(new Error(refusal.value.text), { code: 'region' }); // nothing is signed; what waits can be taken out
    let asked = 0;
    const sign = (text) => {
      asked += 1;
      busy.value = twice ? `Sign the fixed text in your wallet (${asked} of 2)…` : 'Sign the fixed text in your wallet…';
      return rpcCall('personal_sign', [stringToHex(text), account]);
    };
    const k = await sc.openKeys({ owner: account, sign, number, twice });
    if (listed && !renew && !old && listed.pk !== k.pk) {
      busy.value = 'Sign the fixed text once more…';
      const again2 = await sc.openKeys({ owner: account, sign: (text) => rpcCall('personal_sign', [stringToHex(text), account]), number, twice: false });
      if (!sc.sameKeys(again2, k)) throw LOOSE();
      otherKeys.value = { number };
      throw Object.assign(new Error('other keys'), { code: 'other' });
    }
    if (wallet.account !== account) throw new Error('Your wallet uses another account now. Open it again.');
    keys = k;
    if (twice) {
      if (waiting.value?.blocked) throw Object.assign(new Error('blocked'), { code: 'blocked' });
      await register(account);
    }
    waiting.value = null; // with the registration it became a private piece: the history shows it
    me.value = { owner: account, number: keys.number, listed: listed && !renew ? listed.number : keys.number, old: !!old, lost, address: c.addressText(keys, sc.CHAIN) };
    Object.assign(view, { claimed: false, balance: 0n, notes: 0, history: [] }); // what other keys of this address have shown
    if (!tabs.value.some(([x]) => x === shown.value)) setTab('withdraw');
    notes = new sc.Wallet(keys);
    await refresh(true);
    refreshWallet();
    if (view.balance === 0n && tab.value !== 'add' && !refused.value && !old) setTab('add'); // nothing to send yet
    await ownBlocked(account);
    if (cut.value?.owner === account && !refused.value) {
      const x = cut.value;
      cut.value = null;
      if (tab.value !== 'send') setTab('send');
      fill(x.list);
      Object.assign(run, { on: false, stop: false, over: false, wallets: x.wallets, v: x.v, sends: x.sends });
      await nextTick(); // a changed form clears the message first
    }
    if (dropped?.owner === account && now() < dropped.over) msg.value = `Your last transfer was not confirmed when you closed this balance. It can still be carried out until ${clock(dropped.over)}: look at your history then, before you send it again.`;
  } catch (e) {
    const w = waiting.value;
    unfit(e);
    close(true);
    if (['loose', 'region', 'blocked'].includes(e.code)) { loose.value = wallet.account; looseWhy.value = e.code; waiting.value = w; }
    else if (e.code !== 'other') msg.value = walletError(e);
  } finally {
    busy.value = '';
    view.reading = '';
  }
}
// What somebody on the list of blocked addresses has added waits under the address in public, and can only go back to it. The list is public, so
// the service is asked about an address only when it is on it.
async function ownBlocked(account) {
  const { list } = await svc.get('/blocked').catch(() => ({ list: [] }));
  if (list.includes(account) && me.value?.owner === account) waiting.value = await readWaiting(account).catch(() => null);
}
// A refused wallet takes out what waits under its address with a signed withdraw order of version 1, back to the same address.
const WAIT_FEE = v1.LIMITS.withdrawFee;
// the withdrawal fee in force now
const cutNow = computed(() => c.cutRule(sc.CHAIN, now()) || c.CUT[sc.CHAIN]);
const waitMin = computed(() => BigInt(info.value?.limits?.minWaitingWithdrawal ?? 10n ** 8n) * v1.GWEI);
const waitOut = computed(() => (waiting.value && waiting.value.amount * v1.GWEI >= waitMin.value + WAIT_FEE ? waiting.value.amount * v1.GWEI - WAIT_FEE : 0n));
async function takeOut() {
  const from = loose.value || me.value?.owner, amount = waitOut.value, here = () => from === (loose.value || me.value?.owner);
  busy.value = 'Sign the withdrawal in your wallet…';
  msg.value = '';
  try {
    if ((await connect()) !== from) throw new Error('Your wallet uses another account now.');
    if (hybrid.value) throw hybridStop();
    const order = v1.withdrawOrder({ from, to: from, amount, nonce: waiting.value.nonce, now: now() });
    const signature = await signTypedData(JSON.stringify(v1.walletRequest(order, sc.CHAIN)));
    busy.value = 'Asking for the payout…';
    const a = await svc.post('/withdraw', { order, signature });
    waited.push(a.order);
    if (!here()) return;
    waiting.value = await readWaiting(from).catch(() => null);
    done.value = { waited: amount, to: from };
  } catch (e) {
    if (here()) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// A balance of version 1 goes back to its own address, for a wallet that has no private address and does not want one (or is refused). What
// the wallet signs is claimText; the amount stands in the public list of withdrawals afterwards, and nowhere before.
async function takeBack() {
  busy.value = 'Check your wallet…';
  msg.value = '';
  done.value = null;
  let from = null;
  try {
    from = await ownKey();
    if (hybrid.value) throw hybridStop();
    const until = deadlineFrom(now());
    busy.value = 'Sign the text in your wallet…';
    const signature = await rpcCall('personal_sign', [stringToHex(sc.claimBackText(until)), from]);
    if (wallet.account !== from) throw new Error('Your wallet uses another account now. Nothing was sent.');
    busy.value = 'Asking for the payout…';
    await svc.post('/claim', sc.claimBackBody(from, until, signature));
    const v = sc.claimedBack(await openList(true).catch(() => []), from, waited);
    if (wallet.account === from) done.value = { back: true, v, to: from };
    await load();
  } catch (e) {
    if (!from || wallet.account === from) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// the withdrawals on their way, all of them; with more than one page not more often than every half minute
async function openList(again = false) {
  if (!again && openOut.length > 500 && Math.abs(now() - openAt) < 30) return openOut;
  const all = [], at = now();
  for (let more = true; more;) { const r = await svc.get(`/withdrawals?from=${all.length}&limit=500`); all.push(...r.list); more = r.list.length === 500 && all.length < r.count; }
  openAt = at;
  openReads++;
  return (openOut = all);
}
async function register(account) {
  if (hybrid.value) throw hybridStop();
  busy.value = 'Sign the registration in your wallet…';
  const entry = sc.registrationEntry(keys, now());
  const signature = await signTypedData(JSON.stringify(c.registrationData(entry, sc.CHAIN)));
  try {
    for (let again = 0, asks = null; ; again++) {
      const bits = sc.workBits(asks ?? await svc.get('/info')); // as much as the service asks for now: more on a day with many registrations
      slow.value = sc.longWork(bits);
      busy.value = slow.value ? 'A longer calculation…' : 'A small calculation (about a second)…';
      const nonce = await sc.work(entry, { bits, onProgress: (x) => { busy.value = `${slow.value ? 'A longer' : 'A small'} calculation… ${Math.round(x * 100)}%`; } });
      busy.value = 'Registering your private address…';
      try { await svc.post('/register', sc.registrationBody(entry, signature, nonce)); break; } catch (e) { if (e.code !== 'work' || again === 2) throw e; asks = e.bits ? { limits: { workBits: e.bits } } : null; } // the day filled up in the meantime
    }
  } finally { slow.value = false; }
  for (let i = 0; i < 40; i++) { // it counts once two validators have signed the step
    await readList();
    if (dir.find(account)?.pk === keys.pk) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('The registration is not signed by the validators yet. Open your balance again in a minute.');
}
function close(keep = false) {
  if (held.value && me.value) dropped = { owner: me.value.owner, over: held.value.deadline + 120, at: held.value.at, ids: [...held.value.ids], told: sayOf(held.value) };
  // what is left of a list that is being paid waits in this tab for the same owner: the wallet can lock itself in the middle of it
  if (keep !== true && me.value && tab.value === 'send' && (run.on || run.sends) && !run.over) cut.value = { owner: me.value.owner, list: [...rows.value, ...queue.value].map(({ to, amount }) => ({ to, amount })), wallets: run.wallets, v: run.v, sends: run.sends };
  keys = null;
  notes = null;
  me.value = null;
  Object.assign(view, { claimed: false, balance: 0n, notes: 0, history: [], reading: '' });
  waiting.value = null;
  walletBal.value = null;
  held.value = null;
  done.value = null;
  proving.value = null;
  pieces.value = false;
  msg.value = '';
  stopProver(); // the worker had the spending key of the last order
  if (keep === true) return;
  waited = [];
  tab.value = refused.value ? 'withdraw' : 'send'; // another account starts at the beginning
  adding.value = null;
  agreed.value = false;
  loose.value = null;
  otherKeys.value = null;
  clearForm();
}
// An order that is not confirmed yet is forgotten with the balance, and can still be carried out: the page asks first, and says so when the same
// balance is opened again.
const closeNow = () => {
  const ask = held.value ? 'A private transfer is not confirmed yet, and it can still be carried out. Close the balance all the same?'
    : (run.on || run.sends) && !run.over ? 'A list is not paid completely yet. What is left of it waits on this page until you open this balance again. Close it all the same?' : '';
  if (!ask || window.confirm(ask)) close();
};
let dropped = null; // { owner, over, at, ids, told }: until when that can happen, when it was made, whom it pays, and what it says
const cut = ref(null); // the rest of a list that was cut off: { owner, list, wallets, v, sends }
// what an order says, to find it again in the history
const saying = (kind, list) => [kind, ...list.map((l) => `${l.to}/${l.v}`).sort()].join();
const sayOf = (h) => saying(h.kind, h.kind === 'withdraw' ? [{ to: h.to, v: h.out }] : h.pay);
const KIND = { withdrawal: 'withdraw', combined: 'combine', sent: 'send' };
const inHistory = ({ at, told }) => view.history.some((e) => e.kind in KIND && e.time >= at - 900 && saying(KIND[e.kind], e.kind === 'withdrawal' ? [e] : e.lines) === told);
function clearForm() {
  rows.value = [{ to: '', amount: '' }];
  Object.assign(paste, { open: false, text: '', problem: '' });
  Object.assign(out, { to: '', amount: '' });
  addAmount.value = '';
  queue.value = [];
  left.value = [];
  again.value = false;
  Object.assign(run, { on: false, stop: false, over: false, wallets: 0, v: 0n, sends: 0 });
}
// the newest signed state, the pages that are new, the notes in them. Returns that state: another one may stand in `s` a moment later
const refresh = (first = false) => inLine(() => readAll(first));
async function readAll(first) {
  const k = keys;
  if (!k) return;
  let state;
  for (let again = false; ; again = true) { // what does not fit may come from what the browser has kept: asked of the service itself once more
    try {
      state = await fresh();
      feed = await checked((feed || new sc.Feed()).update(state, read('page'), (a, b) => { if (first && b > 1) view.reading = `Reading the transfers: page ${a} of ${b}`; }));
      if (keys !== k) return;
      await checked(dir.update(state, read('directory')));
      break;
    } catch (e) { if (again || keys !== k || !['feed', 'list'].includes(e.code)) throw e; }
  }
  if (keys !== k) return; // closed meanwhile
  await notes.scan(feed, (a, b) => { if (first && b > 1) view.reading = `Looking for your coins: page ${a} of ${b}`; });
  if (keys !== k) return;
  // a withdrawal that is not in the list was paid, when the list is newer than the withdrawal: of a younger one the page says that it does not know
  let until = Infinity;
  if (notes.sent.some((x) => x.out > 0n)) { const had = openReads; await openList().catch(() => {}); if (openReads === had) until = openAt - 10; }
  if (keys !== k) return;
  Object.assign(view, { claimed: notes.claimed, balance: notes.balance, notes: notes.unspent.length, history: sc.historyOf(notes, dir, { open: openOut, until }), turn: view.turn + 1 });
  return state;
}
async function refreshWallet() {
  const account = me.value ? me.value.owner : wallet.account;
  if (!account) return;
  // read through the wallet: on another network it would be the balance there
  try {
    const [on, own, wei] = await Promise.all([rpcCall('eth_chainId'), network(), rpcCall('eth_getBalance', [account, 'latest'])]);
    walletBal.value = Number(on) === Number(own.chainId) ? BigInt(wei) : null;
  } catch { walletBal.value = null; }
}
watch(() => wallet.account, (a) => {
  if (me.value ? a !== me.value.owner : adding.value ? a !== adding.value.from : loose.value || otherKeys.value) close();
  else if (!me.value) { walletBal.value = null; if (done.value?.back) done.value = null; }
});
async function sameAccount() { // the same account, on this network: the addresses and the block numbers are read through the wallet
  if ((await connect()) !== me.value.owner) throw new Error('Your wallet uses another account now. Open its balance first.');
  await ensureChain();
  if (wallet.account !== me.value?.owner) throw new Error('Your wallet uses another account now. Open its balance first.');
  return me.value.owner;
}

watch(refused, (yes) => { if (yes && !held.value && !proving.value) tab.value = 'withdraw'; });

// ---- the form ----
function pickTab(k) { // a click on the tab that is open takes nothing away
  if (k !== shown.value) setTab(k); else if (k !== tab.value) setWay(k);
}
function setTab(k) {
  if (held.value || proving.value) return;
  // a list stays while its owner adds coins for it
  const list = k !== 'withdraw' && tab.value !== 'withdraw' && many.value ? [...rows.value, ...queue.value] : null, so = { ...run }, apart = left.value, yes = again.value;
  tab.value = k;
  clearForm();
  if (list) { fill(list); Object.assign(run, so); left.value = apart; again.value = yes; }
  msg.value = '';
  done.value = null;
  pieces.value = false;
  if (k === 'add') refreshWallet();
}
// the other way for the same receiver and the same amount
function setWay(k) {
  if (busy.value || held.value || proving.value || tab.value === k) return;
  const { to, amount } = tab.value === 'withdraw' ? out : rows.value[0];
  setTab(k);
  if (k === 'withdraw') Object.assign(out, { to, amount }); else rows.value = [{ to, amount }];
}
// back to the wallet that this balance belongs to: that is always in public
function toMe() {
  if (busy.value || held.value || !me.value) return;
  setWay('withdraw');
  out.to = getAddress(me.value.owner);
}
const plain = (g) => v1.formatAmount(g * v1.GWEI); // as somebody would type it
// How much the contract of the vault lets out right now; more than that is paid in parts. The Testnet has no such number to ask for.
const ROOM_OUT = toFunctionSelector('outflowRoom()');
const outRoom = ref(null);
async function readOutRoom() {
  if (!main) return;
  try { outRoom.value = BigInt(await rpcCall('eth_call', [{ to: c.VAULT, data: ROOM_OUT }, 'latest'])) / v1.GWEI; } catch { outRoom.value = null; }
}
watch([tab, me], () => { if (tab.value === 'withdraw' && me.value) readOutRoom(); }); // also where withdrawing is the only tab, and nobody clicks on it
const leaves = (v) => {
  if (info.value?.pause) return `The vault is paused on the chain until about ${clock(info.value.pause.until)}: it is paid after that.`;
  if (info.value?.waits) return 'One validator is away: it is paid when all of them answer again.';
  if (outRoom.value !== null && v > outRoom.value) return `The vault pays it in parts: at most ${fmt(outRoom.value)} ${S.value} can leave it at the moment, the rest over the next days.`;
  return 'It leaves the vault in about a minute, or later when many others are in front.';
};
const touched = () => { if (busy.value || held.value) return; msg.value = ''; done.value = null; pieces.value = false; };
watch([rows, out, addAmount], touched, { deep: true });

const many = computed(() => rows.value.length + queue.value.length > 1);
const self = computed(() => (me.value && keys ? (me.value.old ? { pk: keys.pk, owner: null } : keys) : null)); // earlier keys may pay their own address: that goes to the newest ones
// A list may be longer than one order can pay: the first wallets of it are in `rows`, the others wait in `queue` and follow in the next orders.
const queue = ref([]);
const left = ref([]); // lines that were taken out of the list, because they cannot be paid: { to, amount, why }
const run = reactive({ on: false, stop: false, over: false, wallets: 0, v: 0n, sends: 0 }); // what was paid of this list so far
const LIST = 1000; // lines of one list
const everybody = computed(() => {
  const seen = new Map();
  view.turn;
  return (queue.value.length ? [...rows.value, ...queue.value] : rows.value).map((r, i) => {
    const t = r.to.trim(), amount = gwei(r.amount);
    let to = null, bad = '', code = '';
    if (t && me.value && dir) {
      try { to = sc.recipient(t, dir, { self: self.value }); } catch (e) { bad = e.message; code = e.code; }
      if (to && me.value.lost && to.pk === dir.find(me.value.owner)?.pk) { to = null; bad = 'This wallet does not make the newest keys of this address: coins sent to it could not be opened with it.'; }
    }
    const id = to ? String(to.pk) : lower(t);
    if (!bad && t && seen.has(id)) bad = `The same receiver as on line ${seen.get(id) + 1}.`;
    if (t && !seen.has(id)) seen.set(id, i);
    if (!bad && String(r.amount).trim() && (amount === null || amount <= 0n)) bad = amount === null ? `${decimals(r.amount)}.` : 'An amount above 0.';
    if (!bad && many.value && unclear(r.amount)) bad = `${String(r.amount).trim()} can be read in two ways. ${unclear(r.amount)}.`;
    return { to, amount, bad, code, blank: !t && !String(r.amount).trim(), ready: !bad && !!to && amount !== null && amount > 0n };
  });
});
const lines = computed(() => everybody.value.slice(0, rows.value.length)); // of the next order
const problems = computed(() => everybody.value.filter((l) => l.bad).length);
// Wallets of a list that got the same amount from here in the last seven days: most likely the same file again, after a list that was cut off.
const again = ref(false); // the user has said that they are to be paid once more
const before = computed(() => {
  const m = new Map(), from = now() - 7 * 86_400;
  for (const e of view.history) if (e.kind === 'sent' && e.time > from) for (const l of e.lines) for (const k of [`${l.id}/${l.v}`, `${l.to}/${l.v}`]) if (!m.has(k)) m.set(k, e.time);
  return m;
});
const twice = computed(() => (many.value && !again.value ? everybody.value.map((l) => (l.ready ? before.value.get(`${l.to.pk}/${l.amount}`) ?? (l.to.address && before.value.get(`${l.to.address}/${l.amount}`)) ?? 0 : 0) || 0) : []));
const twiceN = computed(() => twice.value.filter(Boolean).length);
const total = computed(() => everybody.value.reduce((n, l) => n + (l.amount || 0n), 0n));
// the wallet has no private balance, or is the own one: it can be paid in public only
const onlyPublic = computed(() => tab.value === 'send' && !many.value && !!lines.value[0].bad && (lines.value[0].code === 'unknown' || lower(rows.value[0].to) === me.value?.owner));
const sends = computed(() => 1 + Math.ceil(queue.value.length / sc.MOST));
// what the order will cost: the circuit for 31 receivers also serves one receiver when the coins lie in three or four pieces, and costs more
const planned = (pay, o) => {
  view.turn;
  if (!me.value || !notes) return { fee: pay.length > 1 ? PRICE.L : PRICE.S };
  try { return { fee: sc.plan(notes.unspent, { pay, out: o, at: now() }).fee }; } catch (e) { return { fee: c.priceOf(pay.length > 1 || e.code === 'pieces' ? 'L' : 'S', o, sc.CHAIN, now()), code: e.code }; }
};
const sendPlan = computed(() => planned(rows.value.length > sc.MOST ? [] : lines.value.map((l) => ({ v: l.amount || 0n })), 0n));
const outPlan = computed(() => planned([], gwei(out.amount) || 0n));
const outCut = computed(() => c.cutOf(gwei(out.amount) || 0n, sc.CHAIN, now())); // the part for the fee vault of the chain; it is in outPlan.fee
const fee = computed(() => (queue.value.length ? PRICE.L * BigInt(sends.value - 1) + (queue.value.length % sc.MOST === 1 ? PRICE.S : PRICE.L) : sendPlan.value.fee));
const upTo = computed(() => { view.turn; return me.value && notes ? sc.mostAtOnce(notes.unspent) : 0n; }); // in one go, to one receiver
const outUpTo = computed(() => { view.turn; return me.value && notes ? sc.mostOut(notes.unspent, { at: now() }) : 0n; }); // the same for a withdrawal, which also pays its part to the fee vault
const inParts = computed(() => upTo.value > 0n && view.balance - upTo.value > PRICE.L);
const addRow = () => { if (rows.value.length < sc.MOST) rows.value.push({ to: '', amount: '' }); };
const dropRow = (i) => fill([...rows.value, ...queue.value].filter((_, j) => j !== i));
function useList() {
  let reason = false; // a file that this page has written, with why a line was left out
  const text = paste.text.split(/\r?\n/).map((l) => l.replace(/["\uFEFF]/g, '').trim()).filter((l) => /[^\s,;]/.test(l));
  if (text.length && !/^(0x|oyst?1)/i.test(text[0]) && /addr|wallet|recipient|alamat|penerima|tujuan/i.test(text[0])) reason = /\breason\b/i.test(text.shift());
  paste.problem = '';
  if (!text.length) { paste.problem = 'There is no address in this list.'; return; }
  // Columns are parted by ; or a tab where there is one: a comma in the amount then stays in the amount, and the line says that it needs a point.
  const add = text.map((l) => { const [to, ...rest] = l.split(/[;\t]/.test(l) ? /[;\t]/ : /[\s,]+/).map((x) => x.trim()).filter(Boolean); return { to: to || '', amount: reason ? rest[0] ?? '' : rest.join(' ') }; });
  const before = [...rows.value, ...queue.value].filter((r) => r.to.trim() || String(r.amount).trim());
  if (before.length + add.length > LIST) { paste.problem = `At most ${LIST.toLocaleString('en-US')} wallets in one list; this would be ${(before.length + add.length).toLocaleString('en-US')}.`; return; }
  again.value = false;
  fill([...before, ...add]);
  Object.assign(paste, { open: false, text: '', problem: '' });
}
// the first wallets of a list into the next order, the others behind them
function fill(list) {
  rows.value = list.length ? list.slice(0, sc.MOST) : [{ to: '', amount: '' }];
  queue.value = list.slice(sc.MOST);
}
async function readFile(ev) {
  const f = ev.target.files?.[0];
  ev.target.value = ''; // the same file can be chosen again
  if (!f || busy.value || held.value) return;
  Object.assign(paste, { text: '', problem: '' });
  if (f.size > 1_000_000) { Object.assign(paste, { open: true, problem: 'This file is larger than 1 MB.' }); return; }
  // nothing else starts while the file is read, and it goes nowhere else than into the form it was chosen for
  const k = keys, t = tab.value;
  busy.value = 'Reading the file…';
  const text = await f.text().catch(() => '');
  busy.value = '';
  if (keys !== k || tab.value !== t || held.value || proving.value) return;
  if (/[\0\uFFFD]/.test(text) || !/(0x[0-9a-f]{40}|oyst?1[0-9a-z]{20})/i.test(text)) { Object.assign(paste, { open: true, problem: `There is no address in ${f.name}. Save it as CSV or text, with one wallet and one amount on each line.` }); return; }
  paste.text = text;
  useList();
  if (paste.problem) paste.open = true;
}
// what cannot be paid leaves the list; it can be taken along as a file
function dropBad() {
  const list = [...rows.value, ...queue.value], bad = everybody.value.map((l) => l.bad);
  left.value.push(...list.map((r, i) => ({ ...r, why: bad[i] })).filter((r) => r.why));
  fill(list.filter((r, i) => !bad[i]));
}
function dropTwice() {
  const list = [...rows.value, ...queue.value], at = twice.value;
  left.value.push(...list.map((r, i) => ({ ...r, why: at[i] ? `paid on ${clock(at[i])}` : '' })).filter((r) => r.why));
  fill(list.filter((r, i) => !at[i]));
}
const csv = (rows) => rows.map((r) => r.map((v) => `"${String(v).replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`).join(',')).join('\n'); // a spreadsheet takes = + - @ for a formula
function save(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
const saveLeft = () => save('not-paid.csv', csv([['address', 'amount', 'reason'], ...left.value.map((r) => [r.to, r.amount, r.why])]));
const saveRest = (list) => save('not-paid-yet.csv', csv([['address', 'amount'], ...list.map((r) => [r.to, r.amount])]));
const saveExample = () => save('private-list.csv', `address,amount\n0x1111111111111111111111111111111111111111,1.5\n0x2222222222222222222222222222222222222222,20`);

const outBad = computed(() => (out.to.trim() ? v1.recipientProblem(out.to) : ''));
const outSelf = computed(() => !outBad.value && !!out.to.trim() && me.value && lower(out.to) === me.value.owner);
const outSame = computed(() => { const a = gwei(out.amount); return !!a && view.history.some((x) => x.kind === 'added' && x.v === a); });
const addMax = computed(() => (walletBal.value !== null && walletBal.value > GAS_KEEP ? ((walletBal.value - GAS_KEEP) / v1.GWEI) * v1.GWEI : 0n));
const MIN_ADD = v1.LIMITS.minDeposit; // wei: less is credited to nobody
const action = computed(() => {
  const no = (label) => ({ ok: false, label });
  if (!hasWallet()) return no('Install a wallet to open it');
  if (busy.value) return no(busy.value);
  if (held.value) return { ok: true, label: 'Ask again', run: deliver };
  if (loose.value) return no(looseWhy.value === 'region' ? refusal.value.label : 'Not with this wallet');
  if (otherKeys.value && refused.value) return no(refusal.value.label);
  if (otherKeys.value) return { ok: true, label: 'Register new keys', run: () => open(true) };
  if (!me.value) return { ok: true, label: 'Open my private balance', run: open };
  if (info.value.state === 'stopped') return no('Stopped: nothing can be sent or added');
  if (info.value.state === 'paused' && tab.value !== 'add') return no('Paused at the moment');
  if (info.value.state === 'waiting' && tab.value !== 'add') return no('Waiting for the validators');
  if (tab.value === 'add') {
    const a = v1.parseAmount(addAmount.value);
    if (adding.value) return no('Waiting for your last one first');
    if (ended.value) return no('Deposits have ended');
    if (info.value.pause) return no('The vault is paused at the moment');
    if (room.value !== null && room.value * v1.GWEI < MIN_ADD) return no('The vault is full at the moment');
    if (!addAmount.value) return no('Enter an amount');
    if (a === null) return no(decimals(addAmount.value));
    if (a < MIN_ADD) return no(`At least ${v1.formatAmount(MIN_ADD)} ${S.value}`);
    if (room.value !== null && a / v1.GWEI > room.value) return no(`At most ${fmt(room.value)} ${S.value} at the moment`);
    if (walletBal.value !== null && a > addMax.value) return no('Not enough in your wallet');
    if (main && !agreed.value) return no('Read and tick the box above');
    return { ok: true, label: `Add ${fmt(a / v1.GWEI)} ${S.value}`, run: add };
  }
  if (pieces.value && !refused.value) return { ok: true, label: 'Combine the pieces first', run: () => move('combine') };
  if (!view.balance) return refused.value ? no('There is nothing to withdraw') : me.value.old ? no('There is nothing under these keys') : { ok: true, label: 'Add coins first', run: () => setTab('add') };
  if (tab.value === 'withdraw') {
    const a = gwei(out.amount);
    if (!out.to.trim()) return no('Enter the address');
    if (outBad.value) return no('Check the address');
    if (!out.amount) return no('Enter an amount');
    if (a === null) return no(decimals(out.amount));
    if (a < c.LIMITS.minWithdraw) return no(`At least ${fmt(c.LIMITS.minWithdraw)} ${S.value}`);
    if (outPlan.value.code === 'balance') return no('Not enough in your private balance');
    if (outPlan.value.code === 'pieces' && refused.value) return no(`At most ${fmt(outUpTo.value)} ${S.value} in one go`);
    return { ok: true, label: `Withdraw ${fmt(a)} ${S.value}`, run: () => move('withdraw') };
  }
  if (!many.value) {
    const [r] = rows.value, [l] = lines.value;
    if (!r.to.trim()) return no('Enter the address');
    if (onlyPublic.value) return no('Choose how it arrives');
    if (l.bad && !l.to) return no('Check the address');
    if (!r.amount) return no('Enter an amount');
    if (l.amount === null) return no(decimals(r.amount));
    if (l.bad) return no(l.bad);
  } else {
    if (problems.value) return no(problems.value === 1 ? 'One line needs a look' : `${problems.value} lines need a look`);
    if (!everybody.value.every((l) => l.ready)) return no('Fill in every line');
    if (twiceN.value) return no(twiceN.value === 1 ? 'One wallet was paid already' : `${twiceN.value.toLocaleString('en-US')} wallets were paid already`);
  }
  if (sendPlan.value.code === 'balance' || (queue.value.length && total.value + fee.value > view.balance)) return no('Not enough in your private balance');
  return { ok: true, label: many.value ? `Send ${fmt(total.value)} ${S.value} to ${everybody.value.length} wallets` : `Send ${fmt(total.value)} ${S.value}`, run: sendAll };
});
// The whole list, one order after the other. It stops at the first one that is not clearly done: what was not paid is still in the form.
async function sendAll() {
  if (run.over) Object.assign(run, { over: false, wallets: 0, v: 0n, sends: 0 });
  Object.assign(run, { on: true, stop: false });
  const k = keys;
  try {
    for (;;) {
      done.value = null;
      await move('send');
      if (keys !== k || held.value || msg.value || done.value?.kind !== 'send' || run.over || run.stop) break;
      if (!everybody.value.every((l) => l.ready)) break;
    }
  } finally { run.on = false; }
}
// An order was carried out: what it paid leaves the form, and the next wallets of the list take its place.
function paid(h) {
  if (h.kind === 'combine') return; // the form waits for the pieces
  if (h.kind !== 'send') { clearForm(); return; }
  // exactly the lines this order has paid leave the form, wherever they stand now
  const gone = new Set(h.rows.map(toRaw)), rest = [...rows.value, ...queue.value].filter((r) => !gone.has(toRaw(r)) && (r.to.trim() || String(r.amount).trim())), kept = left.value, yes = again.value, so = { on: run.on, stop: run.stop, over: !rest.length, wallets: run.wallets + h.pay.length, v: run.v + h.pay.reduce((t, p) => t + p.v, 0n), sends: run.sends + 1 };
  clearForm();
  if (rest.length) fill(rest);
  left.value = kept;
  again.value = yes;
  Object.assign(run, so);
}
async function go() {
  if (!action.value.ok) return;
  msg.value = '';
  done.value = null;
  await action.value.run();
}

// ---- an order: built and proven here, handed over until it is clear what happened to it ----
async function move(kind) {
  const k = keys;
  busy.value = 'Reading the latest transfers…';
  pieces.value = false;
  try {
    await sameAccount();
    await refresh();
    if (otherKey.value) throw new Error('The disclosure key is not one that this page knows. Read the note about it at the top first. Nothing was sent.');
    if (now() - s.value.at > sc.STALE) throw new Error('The last state that the validators signed is more than 3 hours old, so this page may not show the latest one. Nothing was sent. Try again later.');
    const key = { ...s.value.key }; // the one that was looked at just now, also when a newer state comes in before the order is built
    if (kind === 'send') { // the list of private addresses and the history were read again: each line has to be right with them
      if (!everybody.value.every((l) => l.ready) || twiceN.value) throw new Error('Something about a receiver has changed while the latest transfers were read. Look at the form again. Nothing was sent.');
      if (dropped?.owner === k.owner && now() < dropped.over && !inHistory(dropped) && lines.value.some((l) => dropped.ids.includes(String(l.to.pk)))) throw new Error(`Your last transfer to the same wallet was not confirmed when this balance was closed. It can still be carried out until ${clock(dropped.over)}. Wait until then, so that nobody is paid twice. Nothing was sent.`);
    }
    const paying = kind === 'send' ? [...rows.value] : [], pay = kind === 'send' ? lines.value.map((l) => ({ ...l.to, v: l.amount })) : [];
    const outV = kind === 'withdraw' ? gwei(out.amount) : 0n, to = kind === 'withdraw' ? lower(out.to) : null;
    if (to && !/^0x0*$/.test((await rpcCall('eth_getCode', [to, 'latest'])) || '0x')) throw new Error('A withdrawal cannot go to a contract: it would not notice the coins. Use an address with its own key.');
    let p;
    const at = now();
    try { p = kind === 'combine' ? sc.planCombine(notes.unspent) : sc.plan(notes.unspent, { pay, out: outV, at }); } catch (e) { if (e.code === 'pieces' && kind !== 'combine') pieces.value = true; throw e; }
    const built = c.buildOrder({ keys: k, K: c.readDisclosureKey(key.K), root: feed.tree.root(), spend: p.spend.map((x) => ({ ...x, path: feed.path(x.pos) })), pay, out: outV, to, deadline: deadlineFrom(at), shape: p.shape, at });
    if (built.order.key !== key.tag) throw new Error('The disclosure key was replaced. Load the page again.');
    busy.value = 'Making the proof…';
    proving.value = { stage: 'download', got: 0, total: 0, t0: 0, seconds: 0, shape: p.shape };
    const { proof, ms } = await prove(p.shape, built.input, (m) => {
      if (!proving.value) return;
      if (m.progress === 'download') Object.assign(proving.value, { stage: 'download', got: m.got, total: m.total, name: m.name });
      else Object.assign(proving.value, { stage: 'prove', t0: performance.now() });
    }, info.value?.circuits?.[p.shape]);
    if (keys !== k) return;
    proving.value = null;
    const text = sc.toBase64url(c.encodeOrder(c.withProof(built.order, proof)));
    held.value = { text, kind, at, rows: paying, ids: pay.map((x) => String(x.pk)), pay: pay.map((x) => ({ to: x.address ?? c.addressText(x, sc.CHAIN), v: x.v })), out: outV, to, fee: p.fee, ms, deadline: built.order.deadline, spend: p.spend.map((x) => x.pos), tries: 0, again: false };
  } catch (e) {
    proving.value = null;
    if (keys === k) msg.value = e.code === 'pieces' && kind !== 'combine' ? `${e.message} One transfer to yourself puts up to four pieces together, for ${fmt(PRICE.L)} ${S.value}.` : walletError(e);
  } finally {
    busy.value = '';
  }
  if (held.value && !held.value.again) await deliver();
}
// "final" is only what the service says. An order is done when a state that stands on the anchor contract (fresh) holds it: its
// coins are spent there and the history shows it. A service with a second ledger can answer "final" for the other one, and that
// state is refused.
const CONFIRM = { tries: 12, pause: 1500 };
async function onTheChain(h) {
  let why = null;
  for (let i = 0; held.value === h; i++) {
    const seen = await refresh().then((x) => x ?? null, (e) => { why = e; return null; });
    if (held.value !== h) break;
    if (seen && !h.spend.some((pos) => notes.unspent.some((x) => x.pos === pos)) && inHistory({ at: h.at, told: sayOf(h) })) return { ok: true };
    if (i >= CONFIRM.tries || why?.code === 'statement') break;
    await new Promise((r) => setTimeout(r, CONFIRM.pause));
  }
  return { ok: false, why };
}
async function deliver() {
  const h = held.value;
  busy.value = h.kind === 'withdraw' ? 'Asking for the payout…' : 'Sending…';
  const t0 = performance.now(), said = busy.value;
  // while many orders wait, the service asks for a small calculation first: for the same order, with the same proof
  const onWork = (x) => { if (held.value === h) busy.value = `Many transfers wait: a small calculation… ${Math.round(x * 100)}%`; };
  const hand = async () => { h.tries++; const a = await sc.sendOrder(svc, h.text, { bits: info.value?.limits?.orderWorkBits ?? 0, kept: h, onWork }); if (held.value === h) busy.value = said; return a; };
  try {
    let a = await hand();
    for (let i = 0; a.state !== 'final' && i < 10; i++) { await new Promise((r) => setTimeout(r, 1500)); a = await hand(); }
    if (held.value !== h) return;
    h.again = true;
    if (a.state === 'final') {
      busy.value = 'Checking it on the chain…';
      const seen = await onTheChain(h);
      if (held.value !== h) return;
      if (!seen.ok) { msg.value = `${seen.why?.code === 'statement' ? seen.why.message : 'The private service says that this is done, but the state on the chain does not show it yet.'} It is not confirmed. Ask again sends the same order: its coins can be spent only once.`; return; }
      held.value = null;
      paid(h);
      if (h.kind === 'withdraw') readOutRoom();
      done.value = { ...h, seconds: (performance.now() - t0) / 1000 };
      await nextTick(); // a changed form clears the message, but not while this is busy
    } else msg.value = 'It is not signed by enough validators yet. Ask again sends the same order: its coins can be spent only once.';
  } catch (e) {
    if (held.value !== h) return;
    h.again = true;
    if (e.code === 'busy' || e.code === 'offline' || e.code === 'unknown' || e.code === 'waiting') { msg.value = `${e.message} Ask again sends the same order: its coins can be spent only once.`; return; }
    // an answer that says nothing about an earlier try of the same order: the feed shows whether its coins are spent
    if (!sc.settled(e.code, h.tries)) {
      const seen = await refresh().then((x) => x ?? null, () => null);
      if (held.value !== h) return;
      const over = h.deadline + 120, spent = !!seen && h.spend.some((pos) => !notes.unspent.some((x) => x.pos === pos));
      // "Nothing was sent" needs a signed state from after the deadline in which the coins are still there. On a quiet day there is none for a long
      // time: then the service has to say that no step of its ledger is waiting for a signature.
      const quiet = async () => { const i = await svc.get('/info').catch(() => null); return !!i && i.final === i.steps && i.final === seen.seq; };
      // spent, but by something else: the same balance is open on another device
      if (spent && !inHistory({ at: h.at, told: sayOf(h) })) { held.value = null; msg.value = 'The coins for this order were spent by another transfer, perhaps from another device. This order cannot be carried out any more: nothing of it was sent.'; }
      else if (spent) { held.value = null; paid(h); await nextTick(); msg.value = 'The coins of this order are spent now: the history shows it.'; } // a changed form clears the message first
      else if (seen && seen.at > over) { held.value = null; msg.value = 'The time of this order is over and its coins are still in your balance. Nothing was sent.'; }
      else if (seen && now() > over && await quiet() && held.value === h) { held.value = null; msg.value = 'The time of this order is over, its coins are still in your balance, and the service says that it was not carried out.'; }
      else if (held.value === h) msg.value = `${e.message} Whether the first try has arrived is not known yet. Ask again later: after ${clock(over)} this order cannot be carried out any more.`;
      return;
    }
    held.value = null; // refused: nothing of it was carried out
    msg.value = e.code === 'root' || e.code === 'spent' ? `${e.message} Nothing was sent.` : `${e.message}${/Nothing was sent/.test(e.message) ? '' : ' Nothing was sent.'}`;
    await refresh().catch(() => {});
  } finally {
    busy.value = '';
  }
}

// ---- adding: an ordinary transaction to the vault from a wallet whose private address is in the list ----
async function add() {
  const value = v1.parseAmount(addAmount.value);
  let from = null;
  const gone = () => wallet.account !== from;
  busy.value = 'Check your wallet…';
  try {
    from = await sameAccount();
    // what is added goes to the newest keys of the address: they must be the ones that are open here (another device may have registered new ones)
    busy.value = 'Reading the latest transfers…';
    await refresh();
    busy.value = 'Check your wallet…';
    if (gone() || !keys) throw new Error('Your wallet uses another account now. Open its balance first.');
    if (dir.find(from)?.pk !== keys.pk) throw new Error('Newer keys were registered for this address. Close your balance and open it again before you add coins. Nothing was sent.');
    if (info.value.pause || ended.value) throw new Error('The vault does not take deposits at the moment. Nothing was sent.');
    const hash = await sendTransaction({ to: c.VAULT, value, expect: from });
    if (gone()) throw new Error('Your wallet uses another account now. If it sent the coins, they belong to the private balance of the account that sent them.');
    addAmount.value = '';
    adding.value = { from, hash, amount: value, block: 0, had: view.balance };
    busy.value = 'Waiting for the block…';
    const rc = await waitForReceipt(hash, { isStopped: gone });
    if (gone() || adding.value?.hash !== hash) return; // another account, or the balance was closed meanwhile: the coins come all the same
    if (!rc) { adding.value = null; throw new Error('The transaction is not in a block yet. It comes to your private balance once it is, also when this page is closed.'); }
    if (rc.status !== '0x1') { adding.value = null; throw new Error('The transaction failed. Only its gas fee was paid.'); }
    adding.value = { ...adding.value, block: Number(rc.blockNumber) };
    refreshWallet();
  } catch (e) {
    if (!from || !gone()) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const addSteps = computed(() => (adding.value && adding.value.block && info.value ? Math.max(0, Math.min(info.value.confirmations, head.value - adding.value.block)) : 0));

// ---- what is shown ----
const TITLE = {
  received: (e) => (e.from ? `From ${who(e.from)}` : 'From an unknown sender'),
  added: () => 'Added from your wallet',
  waiting: () => 'What waited under your address',
  claim: () => 'From version 1',
  sent: (e) => (e.lines.length > 1 ? `To ${e.lines.length} wallets` : `To ${who(e.lines[0].to)}`),
  withdrawal: (e) => `Withdrawal to ${who(e.to)}`,
  combined: () => 'Pieces put together',
};
const title = (e) => { try { return TITLE[e.kind](e); } catch { return 'An entry that cannot be read'; } };
const plus = (e) => ['received', 'added', 'waiting', 'claim'].includes(e.kind);
const moved = (e) => (plus(e) ? e.v : e.v + (e.fee ?? 0n));
const day = computed(() => (s.value ? s.value.day.used : 0));
const fromV1 = computed(() => sc.fromV1(info.value));
// every registration gets one entry from version 1: the balance, or nothing. Until it is there, the owner is told that something may come.
const expecting = computed(() => !!me.value && fromV1.value && !view.claimed && !view.reading);
const perSigner = computed(() => info.value?.limits?.openWithdrawalsPerSigner ?? 5);
const proveText = computed(() => {
  const p = proving.value;
  if (!p) return '';
  if (p.stage === 'download') return p.total ? `Loading the circuit: ${MB(p.got)} of ${MB(p.total)} MB` : 'Loading the circuit…';
  return `Making the proof on this device… ${p.seconds} s`;
});

let timer = null, beats = 0;
async function beat() {
  if (document.hidden) return;
  beats++;
  if (proving.value && proving.value.stage === 'prove') proving.value.seconds = Math.floor((performance.now() - proving.value.t0) / 1000);
  if (beats % 2) return;
  if (adding.value) head.value = Number(await rpcCall('eth_blockNumber', []).catch(() => head.value));
  if (beats % 10 === 0 && !busy.value) await load();
  const moving = !!adding.value || view.history.some((x) => x.kind === 'withdrawal' && !x.paid);
  if (me.value && !busy.value && !held.value && !proving.value && !inLineNow && (moving || beats % (expecting.value ? 4 : 8) === 0)) await refresh().catch(() => {});
  const a = adding.value;
  if (a && a.block && me.value && view.history.some((x) => x.kind === 'added' && lower(x.tx) === lower(a.hash))) {
    adding.value = null;
    done.value = { added: a.amount };
    refreshWallet();
  }
}
// An order on its way, or a proof that is being made, is lost with the page: the browser asks first.
const unfinished = () => !!held.value || !!proving.value || run.on;
const asks = (e) => { if (unfinished()) { e.preventDefault(); e.returnValue = ''; } };
onBeforeRouteLeave(() => !unfinished() || window.confirm('A private transfer is not confirmed yet. Leave the page all the same? Whether it was carried out is seen in your history the next time you open it.'));
onMounted(async () => {
  window.addEventListener('beforeunload', asks);
  await Promise.all([load(), restoreAccount().catch(() => {})]);
  timer = setInterval(() => beat().catch(() => {}), 1000);
});
onBeforeUnmount(() => { window.removeEventListener('beforeunload', asks); clearInterval(timer); close(); });
</script>

<template>
  <div>
    <PageHead art="private" :crumbs="['Private transfers']" title="Private transfers." quiet="Proven, not shown."
      :sub="`Pay ${S} from a private balance with a zero-knowledge proof made on your device. The validators check the proof; they do not see who pays whom or how much.`" />
    <div class="wrap desk pg-wrap">
      <div v-if="loadError" class="notice err" data-test="sh-error"><b>This page could not load.</b> {{ loadError }}</div>
      <Loading v-else-if="!info" />
      <section v-else-if="!on" class="card pg-na" data-test="sh-closed"><Spot k="lock" />
        <div>
          <template v-if="main">
            <h3>Not open at the moment</h3>
            <p>Private transfers are an optional trial next to the chain. They are always open with test coins on the testnet.</p>
            <p data-test="sh-closed-holders">{{ sc.trial.closed }}</p>
          </template>
          <template v-else-if="SWITCH_DATE">
            <h3 data-test="sh-starts">{{ late() ? 'Not open yet' : `Starts on ${SWITCH_DATE}` }}</h3>
            <p v-if="late()">The start was planned for {{ SWITCH_DATE }}. Come back a little later. Every balance of version 1 is kept.</p>
            <p v-else>Until then private transactions run as version 1, which is paused at least 20 minutes before the start. Every balance of version 1 moves over, and only its own address can take it.</p>
            <RouterLink class="btn primary" to="/private" data-test="sh-to-v1">Open version 1</RouterLink>
          </template>
          <template v-else>
            <h3>Not running here yet</h3>
            <p>Come back later.</p>
          </template>
        </div>
      </section>

      <template v-else>
        <p v-if="!main" class="notice warn" data-test="sh-notice"><b>Testnet, test coins without value.</b> {{ sc.TEXTS.privacy }} {{ sc.TEXTS.audit }}</p>
        <p v-else class="notice warn" data-test="sh-notice"><b>{{ sc.trial.title }}</b> <template v-if="limits">{{ sc.trial[openEnd ? 'open' : 'text']({ most: fmt(limits.most), end: endText, out: outText }) }}{{ ' ' }}</template>{{ sc.TEXTS.privacy }} {{ sc.TEXTS.audit }}</p>
        <p v-if="hybrid" class="notice warn" role="note" data-test="sh-hybrid"><b>Hybrid account.</b> This wallet is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44). On a site the OysBio Wallet signs only the key text of the private balance, and only for app.oys.bio, so the balance opens there. A first registration, the withdrawal of a waiting balance and taking a balance back to this address are orders the wallet does not sign for a site: do them in the OysBio Wallet's own Private page. Before enrolling another account, withdraw its private balance first.</p>
        <p v-if="otherKey" class="notice err" data-test="sh-key-new"><b>Another disclosure key.</b> New transfers would be sealed to key number {{ s.key.n }}, tag <span class="mono">{{ s.key.tag }}</span>, which this page does not know. Whoever holds its secret can open them. OysBio announces a new key on oys.bio/announcements: if you find nothing there, do not send. <button type="button" class="sh-link" data-test="sh-key-ok" @click="takeKey">I have read it there, use this key</button></p>
        <p v-if="cut && !me" class="notice warn" role="status" data-test="sh-cut"><b>Your list was cut off.</b> {{ cut.wallets.toLocaleString('en-US') }} {{ cut.wallets === 1 ? 'wallet is' : 'wallets are' }} paid, {{ cut.list.length.toLocaleString('en-US') }} {{ cut.list.length === 1 ? 'is' : 'are' }} left. The rest waits on this page: open the balance of {{ who(cut.owner) }} again to go on. <button type="button" class="sh-link" data-test="sh-cut-save" @click="saveRest(cut.list)">Save the rest as a file</button></p>
        <p v-if="refused" class="notice err" data-test="sh-region"><b>{{ refusal.title }}</b> {{ refusal.text }}</p>
        <p v-if="info.state === 'stopped'" class="notice err" data-test="sh-stopped"><b>Stopped.</b> The validators have seen something that does not fit, and nothing moves until an operator has looked at it. Your balance can be read. Do not add coins.</p>
        <p v-else-if="info.state === 'paused'" class="notice err" data-test="sh-paused"><b>Paused.</b> Balances are kept and can be read. Sending and withdrawing go on when the validators have finished their check.</p>
        <p v-else-if="info.state === 'waiting'" class="notice warn" data-test="sh-waiting"><b>Waiting for the validators.</b> More than one has to sign everything, and at the moment that does not work. Sending and withdrawing go on as soon as it does.</p>
        <p v-if="info.limited && info.state === 'open'" class="notice warn" data-test="sh-limited"><b>Withdrawals are slower at the moment.</b> A validator is away. Until it is back, less leaves the vault each day for everybody together, and a large withdrawal is paid in parts. Private transfers are not touched by it.</p>
        <p v-if="info.waits && info.state === 'open'" class="notice warn" data-test="sh-waits"><b>Withdrawals wait at the moment.</b> Every validator has to sign what leaves the vault, and one of them is away. They are paid when it is back. Private transfers are not touched by it.</p>
        <p v-if="info.pause" class="notice warn" data-test="sh-vault-paused"><b>The vault is paused on the chain.</b> Nothing can leave it or be added until about {{ clock(info.pause.until) }}. Withdrawals wait and are paid after that.</p>
        <div class="pg-deal sh-open">
          <div class="pg-col">
            <section class="card sh-bal" aria-label="Private balance">
              <div class="card-h"><h2>Private balance</h2><button v-if="me" type="button" class="sh-link" data-test="sh-lock" @click="closeNow">Close</button><span v-else class="tag-r">Closed</span></div>
              <div class="sh-balb">
                <template v-if="me">
                  <b class="sh-num" data-test="sh-balance">{{ fmt(view.balance) }} <i>{{ S }}</i></b>
                  <p class="sh-sub">Of <span class="mono">{{ who(me.owner) }}</span>, in {{ view.notes === 1 ? 'one piece' : `${view.notes} pieces` }}, found with keys that only your wallet can make.</p>
                  <p v-if="expecting" class="sh-sub" role="status" data-test="sh-expecting">If this address had a balance in version 1, it arrives here by itself, usually within a minute.</p>
                  <template v-if="me.old">
                    <p class="sh-sub" data-test="sh-old">These are the keys of registration {{ me.number }} of {{ me.listed }}. <template v-if="me.lost">This wallet does not make the newest keys of {{ who(me.owner) }}: withdraw the coins, or send them to another wallet.</template><template v-else>Send the coins to your own address, {{ who(me.owner) }}, to bring them to your newest keys, or withdraw them.</template></p>
                    <p v-if="!me.lost" class="sh-sub sh-addr"><button type="button" class="sh-link" :disabled="!!busy || !!held || !!proving" data-test="sh-newest" @click="open()">Open the newest keys</button></p>
                  </template>
                  <template v-else>
                    <p class="sh-sub sh-addr">Your private address <button type="button" class="sh-link mono" title="Copy" data-test="sh-address" @click="copy(me.address)">{{ short(me.address, 12, 8) }}</button></p>
                    <p v-if="me.number > 1" class="sh-sub sh-addr" data-test="sh-earlier">This address was registered {{ me.number }} times. Coins of before: <button v-for="n in earlier(me.number)" :key="n" type="button" class="sh-link" :disabled="!!busy || !!held || !!proving" :data-test="`sh-earlier-${n}`" @click="open(false, n)">open keys {{ n }}</button></p>
                  </template>
                </template>
                <template v-else>
                  <b class="sh-num sh-hidden" aria-label="Hidden until you open it"><span aria-hidden="true">0,000.00 {{ S }}</span></b>
                  <p class="sh-sub" data-test="sh-key-note">{{ sc.TEXTS.key }} The first time your wallet is asked twice, to see that it signs the same way each time, then once to register your private address. They cost nothing and move nothing.</p>
                </template>
                <p v-if="view.reading" class="sh-sub" role="status" data-test="sh-reading">{{ view.reading }}</p>
              </div>
            </section>

            <section v-if="me" class="card">
              <div class="card-h"><h2>History</h2><span class="tag-r">read on this device</span></div>
              <p v-if="!view.history.length" class="pg-empty" data-test="sh-empty"><Spot k="empty" /><b>Nothing here yet</b>Add coins from this wallet, or let somebody send you some.</p>
              <ul v-else class="sh-book" data-test="sh-book">
                <li v-for="e in view.history" :key="`${e.kind}${e.pos}`" :data-kind="e.kind">
                  <time>{{ clock(e.time) }}</time>
                  <div>
                    <b>{{ title(e) }}</b>
                    <details v-if="e.kind === 'sent' && e.lines.length > 1" class="sh-list">
                      <summary>Show them</summary>
                      <ol><li v-for="l in e.lines" :key="l.to"><span class="mono">{{ who(l.to) }}</span><span class="mono">{{ fmt(l.v) }}</span></li></ol>
                    </details>
                    <small>
                      <a v-if="e.kind === 'added'" :href="explorerHref(`/tx/${e.tx}`)" target="_blank" rel="noopener">transaction</a>
                      <span v-else-if="e.kind === 'withdrawal'">{{ e.paid ? 'paid out by the vault, says the service; the payout is public on the chain' : e.paid === null ? 'asked for; whether it is paid cannot be read now' : 'on its way out' }}</span>
                      <span v-else-if="['received', 'waiting', 'claim'].includes(e.kind)">no transaction</span>
                      <span v-if="e.by">moved here by {{ who(e.by) }}</span>
                      <span v-if="e.fee">price {{ fmt(e.fee) }}</span>
                    </small>
                  </div>
                  <span class="sh-amt" :class="{ plus: plus(e), off: !e.v }">{{ e.v ? `${plus(e) ? '+' : '−'}${fmt(moved(e))}` : `−${fmt(e.fee)}` }}</span>
                </li>
              </ul>
            </section>

            <section class="card" data-test="sh-signed">
              <div class="card-h"><h2>What the validators signed</h2><span class="tag-r">step {{ s.seq.toLocaleString('en-US') }}</span></div>
              <div class="sh-res">
                <dl>
                  <div><dt>In private balances</dt><dd data-test="sh-pool">{{ fmt(s.money.pool) }} {{ S }}</dd></div>
                  <div><dt>Entries in the feed</dt><dd>{{ s.feed.entries.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Private addresses</dt><dd>{{ s.registrations.count.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Used of today's limit</dt><dd>{{ day.toLocaleString('en-US') }} of 100,000</dd></div>
                </dl>
                <p>Signed by the validators at {{ clock(s.at) }}. Your device checks those signatures and every page it reads against them, so the service cannot show it other transfers. It reads the whole feed, so the service does not learn which coins are yours.</p>
              </div>
            </section>
          </div>

          <section class="card iv pg-act sh-ticket" data-test="sh-form" aria-label="Move coins">
            <div v-if="me" class="sh-tabs" role="tablist" aria-label="What to do">
              <button v-for="[k, label] in tabs" :key="k" type="button" role="tab" :aria-selected="shown === k" :class="{ on: shown === k }" :disabled="!!busy || !!held || !!proving" :data-test="`sh-tab-${k}`" @click="pickTab(k)">{{ label }}</button>
            </div>
            <!-- closed: what can be done here, and what everybody can see of it -->
            <div v-else class="sh-acts" data-test="sh-acts">
              <h2>{{ refused ? 'Open it to withdraw' : 'How it works' }}</h2>
              <dl>
                <div v-if="!refused"><dt>Add</dt><dd>{{ S }} from your wallet into your private balance.<small>Public: your address and the amount</small></dd></div>
                <div v-if="!refused"><dt>Send</dt><dd>To another private balance: one wallet, or a whole list from a file.<small class="hid">Not public: only the receiver sees who sent it and how much</small></dd></div>
                <div><dt>{{ refused ? 'Withdraw' : 'Take out' }}</dt><dd>To any wallet, also your own, as ordinary {{ S }}<template v-if="!refused">: in Send, choose Their wallet</template>. It costs 5% of the amount.<small>Public: the receiving address and the amount</small></dd></div>
              </dl>
            </div>
            <form class="sh-form" novalidate @submit.prevent="go">
              <template v-if="me && tab === 'send' && !many">
                <div class="sh-to">
                  <span class="sh-toh"><label for="sh-to">To</label><button type="button" class="sh-link" :disabled="!!busy || !!held" data-test="sh-to-me" @click="toMe">My own wallet</button></span>
                  <input id="sh-to" v-model="rows[0].to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" :placeholder="`0x… or ${prefix}1…`" maxlength="140" :disabled="!!busy || !!held" data-test="sh-to">
                  <small v-if="lines[0].bad && rows[0].to" :class="{ bad: !onlyPublic }" data-test="sh-to-bad">{{ lines[0].bad }}</small>
                </div>
              </template>

              <template v-else-if="me && tab === 'send'">
                <div class="sh-lines-h"><b data-test="sh-count">{{ everybody.length.toLocaleString('en-US') }} wallets</b><span>{{ queue.length ? `${sends} sends, one after the other` : 'one proof for all' }}</span></div>
                <ol class="sh-lines" data-test="sh-lines">
                  <li v-for="(r, i) in rows" :key="i" :class="{ bad: lines[i].bad }">
                    <i>{{ i + 1 }}</i>
                    <input v-model="r.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" :placeholder="`0x… or ${prefix}1…`" maxlength="140" :aria-label="`Address ${i + 1}`" :disabled="!!busy || !!held" :data-test="`sh-line-to-${i}`" @keydown.enter.prevent>
                    <input v-model="r.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount ${i + 1}`" :disabled="!!busy || !!held" :data-test="`sh-line-amount-${i}`" @keydown.enter.prevent>
                    <button type="button" :aria-label="`Remove line ${i + 1}`" :disabled="!!busy || !!held" @click="dropRow(i)">×</button>
                    <small v-if="lines[i].bad" :data-test="`sh-line-bad-${i}`">{{ lines[i].bad }}</small>
                  </li>
                  <li v-if="queue.length" class="sh-rest" data-test="sh-rest">and {{ queue.length.toLocaleString('en-US') }} more, after these</li>
                </ol>
                <div v-if="problems" class="sh-out">
                  <button type="button" class="sh-link" :disabled="!!busy || !!held" data-test="sh-drop-bad" @click="dropBad">Leave out the {{ problems === 1 ? 'line' : `${problems.toLocaleString('en-US')} lines` }} that cannot be paid</button>
                </div>
                <div v-else-if="twiceN" class="sh-twice" role="alert" data-test="sh-twice">
                  <p><b>{{ twiceN === 1 ? 'One of these wallets' : `${twiceN.toLocaleString('en-US')} of these wallets` }} already got the same amount from you</b>, the last time on {{ clock(Math.max(...twice)) }}. Is this the same list again?</p>
                  <div><button type="button" class="btn sm" :disabled="!!busy || !!held" data-test="sh-twice-drop" @click="dropTwice">Leave {{ twiceN === 1 ? 'it' : 'them' }} out</button><button type="button" class="btn sm" :disabled="!!busy || !!held" data-test="sh-twice-again" @click="again = true">Pay {{ twiceN === 1 ? 'it' : 'them' }} again</button></div>
                </div>
              </template>
              <p v-if="me && tab === 'send' && left.length" class="sh-public" data-test="sh-left-out">{{ left.length === 1 ? 'One line was' : `${left.length.toLocaleString('en-US')} lines were` }} left out. <button type="button" class="sh-link" data-test="sh-save-left" @click="saveLeft">Save them as a file</button></p>

              <div v-if="me && tab === 'send'" class="sh-more-w">
                <label class="sh-link sh-file" :class="{ off: !!busy || !!held }">Upload a list<input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" :disabled="!!busy || !!held" data-test="sh-file" @change="readFile"></label>
                <button type="button" class="sh-link" :disabled="!!busy || !!held" data-test="sh-paste" @click="paste.open = !paste.open">{{ paste.open ? 'Close the list' : 'Paste a list' }}</button>
                <button type="button" class="sh-link" :disabled="!!busy || !!held || rows.length >= sc.MOST" data-test="sh-add-row" @click="addRow">Add a wallet</button>
              </div>
              <div v-if="me && tab === 'send' && paste.open" class="sh-paste">
                <textarea v-model="paste.text" rows="5" spellcheck="false" aria-label="One wallet and amount on each line" :placeholder="`0x1111…1111, 1.5\n${prefix}1…, 20`" data-test="sh-paste-text" />
                <div><button type="button" class="btn sm" :disabled="!paste.text.trim() || !!busy || !!held" data-test="sh-paste-use" @click="useList">Use this list</button><button type="button" class="btn sm" data-test="sh-example" @click="saveExample">Example file</button></div>
                <small v-if="paste.problem" class="bad" role="alert" data-test="sh-paste-bad">{{ paste.problem }}</small>
                <small v-else class="sh-hint">One wallet and one amount on each line, up to {{ LIST.toLocaleString('en-US') }} lines. From Excel: save as CSV.</small>
              </div>
              <div v-if="me && tab === 'send' && !many" class="sh-leg">
                <div class="sh-row"><span>Amount</span><span class="sh-max">up to <button type="button" class="sh-link mono" title="Use all of it" :disabled="!!busy || !!held || !upTo" data-test="sh-max" @click="rows[0].amount = plain(upTo)">{{ fmt(upTo) }}</button>{{ inParts ? ' in one go' : '' }}</span></div>
                <div class="sh-in"><input v-model="rows[0].amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="sh-amount"><b>{{ S }}</b></div>
              </div>

              <div v-if="me && tab === 'add'" class="sh-leg">
                <div class="sh-row"><span>From your wallet</span><span v-if="walletBal !== null" class="sh-max">up to <button type="button" class="sh-link mono" title="Use all of it" :disabled="!!busy || !addMax" data-test="sh-add-max" @click="addAmount = v1.formatAmount(addMax)">{{ fmt(addMax / v1.GWEI) }}</button></span></div>
                <div class="sh-in"><input v-model="addAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !me" data-test="sh-add-amount"><b>{{ S }}</b></div>
              </div>
              <small v-if="me && tab === 'add'" class="sh-hint" data-test="sh-add-first">From {{ v1.formatAmount(MIN_ADD) }} {{ S }}, without a fee. Taking coins out again costs 5% of the amount and {{ fmt(PRICE.S) }} {{ S }}.<template v-if="room !== null && !ended"> Room in the vault: {{ fmt(room) }} {{ S }}.</template></small>
              <label v-if="me && tab === 'add' && main" class="sh-agree" data-test="sh-agree"><input v-model="agreed" type="checkbox" :disabled="!!busy"><span>I know that this is an optional trial, audited internally only (an external audit will be commissioned once funding is available), <template v-if="openEnd">that OysBio can end it and I then have to withdraw,</template><template v-else>that deposits end on {{ endText }}, that I have to withdraw by {{ outText }},</template> that a withdrawal costs 5% of its amount, and that I add only what I can do without.</span></label>
              <div v-if="adding" class="sh-way" role="status" data-test="sh-adding">
                <b>{{ fmt(adding.amount / v1.GWEI) }} {{ S }} on its way in</b>
                <span>{{ adding.block ? `block ${addSteps} of ${info.confirmations}` : 'waiting for the block' }}</span>
                <i><em :style="{ width: `${(addSteps / info.confirmations) * 100}%` }"></em></i>
                <a :href="explorerHref(`/tx/${adding.hash}`)" target="_blank" rel="noopener">transaction</a>
              </div>

              <template v-if="me && tab === 'withdraw'">
                <div class="sh-to">
                  <span class="sh-toh"><label for="sh-out-to">To</label><button type="button" class="sh-link" :disabled="!!busy || !!held" @click="toMe">My own wallet</button></span>
                  <input id="sh-out-to" v-model="out.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :disabled="!!busy || !!held" data-test="sh-out-to">
                  <small v-if="outBad" class="bad">{{ outBad }}</small>
                  <small v-else-if="outSelf" data-test="sh-out-self">This is the wallet of this balance: anybody can connect the two.</small>
                  <small v-else>Not an exchange: it may not notice coins that come from the vault.</small>
                </div>
                <div class="sh-leg">
                  <div class="sh-row"><span>They receive</span><span class="sh-max">up to <button type="button" class="sh-link mono" title="Use all of it" :disabled="!!busy || !!held || !outUpTo" data-test="sh-out-max" @click="out.amount = plain(outUpTo)">{{ fmt(outUpTo) }}</button>{{ inParts ? ' in one go' : '' }}</span></div>
                  <div class="sh-in"><input v-model="out.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="sh-out-amount"><b>{{ S }}</b></div>
                </div>
                <small v-if="outSame" class="sh-hint" data-test="sh-out-same">The same amount as one of your deposits: anybody can connect the two. Another amount, or a later time, connects less.</small>
                <small v-if="me && inParts" class="sh-hint" data-test="sh-out-parts">Your balance is in {{ view.notes }} pieces, and one withdrawal can spend four. {{ refused ? 'The rest can follow in the next one.' : 'The rest can follow in the next one, or put the pieces together first.' }}</small>
                <small v-if="main && outRoom !== null" class="sh-hint" data-test="sh-out-room">Up to {{ fmt(outRoom) }} {{ S }} can leave the vault at the moment, for everybody together. More is paid in parts over the next days.</small>
              </template>

              <!-- where it arrives: one choice for both ways of sending -->
              <fieldset v-if="me && !refused && shown === 'send' && !many" class="sh-ways" :disabled="!!busy || !!held || !!proving">
                <legend>It arrives in</legend>
                <label :class="{ on: tab === 'send', no: onlyPublic }"><input type="radio" name="sh-way" :checked="tab === 'send'" data-test="sh-way-private" @change="setWay('send')"><b>Their private balance</b><span>Only the receiver sees it</span></label>
                <label :class="{ on: tab === 'withdraw' }"><input type="radio" name="sh-way" :checked="tab === 'withdraw'" data-test="sh-way-public" @change="setWay('withdraw')"><b>Their wallet</b><span>Address and amount are public, 5% fee</span></label>
              </fieldset>
              <p v-if="me && tab === 'withdraw'" class="sh-public" data-test="sh-out-public"><b>A withdrawal is public.</b> Everybody can read the address and the amount on the chain.</p>
              <dl v-if="tab === 'send' && me && total > 0n && !onlyPublic" class="sh-facts" data-test="sh-sum">
                <div><dt>{{ many ? 'Together' : 'They receive' }}</dt><dd class="mono" data-test="sh-total">{{ fmt(total) }} {{ S }}</dd></div>
                <div><dt>Price</dt><dd class="mono" data-test="sh-fee">{{ fmt(fee) }} {{ S }}</dd></div>
                <div><dt>Left in your balance</dt><dd class="mono" data-test="sh-left">{{ (queue.length || sendPlan.code !== 'balance') && total + fee <= view.balance ? `${fmt(view.balance - total - fee)} ${S}` : 'not enough' }}</dd></div>
              </dl>

              <template v-if="me && tab === 'withdraw'">
                <dl v-if="gwei(out.amount)" class="sh-facts">
                  <div v-if="outCut"><dt>Fee, 5%</dt><dd class="mono" data-test="sh-out-cut">{{ fmt(outCut) }} {{ S }}</dd></div>
                  <div><dt>Price</dt><dd class="mono" data-test="sh-out-fee">{{ fmt(outPlan.fee - outCut) }} {{ S }}</dd></div>
                  <div><dt>Leaves your balance</dt><dd class="mono" data-test="sh-out-total">{{ fmt(gwei(out.amount) + outPlan.fee) }} {{ S }}</dd></div>
                </dl>
              </template>

              <div v-if="proving" class="sh-way" role="status" data-test="sh-proving">
                <b>{{ proveText }}</b>
                <span>{{ run.on && (queue.length || run.sends) ? `send ${run.sends + 1} of ${run.sends + sends}` : proving.shape === 'L' ? 'the larger circuit, up to 31 wallets' : 'one wallet' }}</span>
                <i><em :style="{ width: proving.stage === 'download' ? `${proving.total ? (proving.got / proving.total) * 100 : 0}%` : '100%' }" :class="{ busy: proving.stage === 'prove' }"></em></i>
              </div>
              <div v-if="held && !busy" class="sh-held" role="status" data-test="sh-held"><b>Not confirmed yet</b>{{ held.kind === 'withdraw' ? `${fmt(held.out)} ${S} to ${who(held.to)}` : held.kind === 'combine' ? 'Pieces put together' : `${fmt(held.pay.reduce((t, p) => t + p.v, 0n))} ${S} to ${held.pay.length > 1 ? `${held.pay.length} wallets` : who(held.pay[0].to)}` }}</div>
              <p v-if="me && !run.on && run.sends && !run.over" class="sh-public" data-test="sh-run-left">{{ run.wallets.toLocaleString('en-US') }} {{ run.wallets === 1 ? 'wallet' : 'wallets' }} of this list {{ run.wallets === 1 ? 'is' : 'are' }} paid. The others are still in the form. <button type="button" class="sh-link" data-test="sh-save-rest" @click="saveRest([...rows, ...queue])">Save them as a file</button></p>
              <button type="submit" class="btn primary pg-cta" :disabled="!action.ok" data-test="sh-go">{{ action.label }}</button>
              <p v-if="run.on && (queue.length || (run.sends && !run.over))" class="sh-public" role="status" data-test="sh-run">{{ run.wallets.toLocaleString('en-US') }} of {{ (run.wallets + everybody.length).toLocaleString('en-US') }} wallets paid. Keep this page open. <button v-if="queue.length" type="button" class="sh-link" :disabled="run.stop" data-test="sh-stop" @click="run.stop = true">{{ run.stop ? 'Stops after this send' : 'Stop after this send' }}</button></p>
              <small v-if="slow" class="sh-hint" role="status" data-test="sh-slow">Many wallets opened a private balance today, so this takes longer: up to some minutes on a phone. Keep this page open.</small>
              <p v-if="msg" class="sh-msg" role="alert" data-test="sh-msg">{{ msg }}</p>
              <div v-if="loose && !busy" class="sh-held" role="alert" data-test="sh-loose">
                <template v-if="looseWhy === 'blocked'">
                  <b>This address is on the public list of blocked addresses</b>
                  <p>It cannot get a private address. What waits under it can only go back to it. <strong>Do not add coins with this wallet.</strong></p>
                </template>
                <template v-else-if="looseWhy === 'region'">
                  <b>{{ refusal.label }}</b>
                  <p>This address has no private balance, and none can be opened from here. <strong>Nothing was signed or registered. Do not send coins to the vault.</strong></p>
                </template>
                <template v-else>
                  <b>This wallet cannot hold a private balance here</b>
                  <p>It signed the same text in two different ways, so the keys of this visit would not open what is paid to it later. Use a wallet with an ordinary key.</p>
                  <p><strong>Nothing was registered, and do not add coins with this wallet.</strong></p>
                </template>
                <p v-if="fromV1" data-test="sh-loose-v1">A balance of version 1 can still go back to this address, in public: see below.</p>
                <p v-if="waiting?.amount && !waitOut" data-test="sh-wait-small">{{ fmt(waiting.amount) }} {{ S }} waits under this address. The smallest withdrawal of it is {{ v1.formatAmount(waitMin) }} {{ S }}, plus the fee.</p>
                <template v-if="waitOut">
                  <p data-test="sh-wait-amount">{{ fmt(waiting.amount) }} {{ S }} waits under this address. It can go back to the same address on the chain, less a fee of {{ v1.formatAmount(WAIT_FEE) }} {{ S }}; everybody can read the address and the amount on the chain.</p>
                  <div><button type="button" class="btn sm" :disabled="!!busy" data-test="sh-wait-out" @click="takeOut">Withdraw {{ v1.formatAmount(waitOut) }} {{ S }} to this address</button></div>
                </template>
              </div>
              <div v-if="otherKeys && !busy" class="sh-held" role="alert" data-test="sh-other-keys">
                <b>Other keys are registered for this address</b>
                <p>This wallet makes other keys than the ones in the list (number {{ otherKeys.number }}). Coins paid to the registered keys cannot be opened with it.<template v-if="!refused"> New keys can be registered: what comes later goes to them. The coins of before are not lost by that: the wallet that made the registered keys can still open them here.</template></p>
                <p v-if="otherKeys.number > 1" data-test="sh-other-earlier">Keys of an earlier registration: <button v-for="n in earlier(otherKeys.number)" :key="n" type="button" class="sh-link" :data-test="`sh-other-earlier-${n}`" @click="open(false, n)">open keys {{ n }}</button></p>
              </div>
              <div v-if="me && waiting?.blocked && waitOut && !busy" class="sh-held" data-test="sh-blocked">
                <b>{{ fmt(waiting.amount) }} {{ S }} waits under this address</b>
                <p>The address is on the public list of blocked addresses, so this did not become private. It can go back to the same address on the chain, less a fee of {{ v1.formatAmount(WAIT_FEE) }} {{ S }}.</p>
                <div><button type="button" class="btn sm" data-test="sh-blocked-out" @click="takeOut">Withdraw {{ v1.formatAmount(waitOut) }} {{ S }} to this address</button></div>
              </div>
              <div v-if="done" class="sh-done" role="status" data-test="sh-done"><Spot k="done" sm />
                <template v-if="done.waited"><b>{{ v1.formatAmount(done.waited) }} {{ S }} will go back to {{ who(done.to) }}</b><p>The private service has taken it in. It is done when the coins are at this address: the payout is a public payment on the chain. {{ leaves(done.waited / v1.GWEI) }}</p></template>
                <template v-else-if="done.back && done.v"><b>{{ fmt(done.v) }} {{ S }} from version 1 goes back to {{ who(done.to) }}</b><p>This withdrawal is public: everybody can read the address and the amount on the chain. The private service has taken it in, and it is done when the coins are at this address. {{ leaves(done.v) }}</p></template>
                <template v-else-if="done.back"><b>The balance of version 1 of {{ who(done.to) }} is taken</b><p>The private service says that it is not on its way out any more: it was paid to this address, which the chain shows, or it became a private piece of it.</p></template>
                <template v-else-if="done.added"><b>{{ fmt(done.added / v1.GWEI) }} {{ S }} added</b><p>It is a private piece of your balance now.</p></template>
                <template v-else-if="done.kind === 'withdraw'"><b>{{ fmt(done.out) }} {{ S }} will go to {{ who(done.to) }}</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device, signed by the validators in {{ done.seconds.toFixed(1) }} s. {{ leaves(done.out) }} This page can be closed.</p></template>
                <template v-else-if="done.kind === 'combine'"><b>Pieces put together</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device.</p></template>
                <template v-else-if="run.sends > 1 || queue.length"><b>{{ fmt(run.v) }} {{ S }} sent to {{ run.wallets.toLocaleString('en-US') }} wallets</b><p>{{ run.sends === 1 ? 'One send' : `${run.sends} sends` }}, each with a proof made on this device and signed by the validators. No transaction was made.<template v-if="queue.length || !run.over"> {{ everybody.length.toLocaleString('en-US') }} wallets are still in the list.</template></p></template>
                <template v-else><b>{{ fmt(done.pay.reduce((t, p) => t + p.v, 0n)) }} {{ S }} sent to {{ done.pay.length > 1 ? `${done.pay.length} wallets` : who(done.pay[0].to) }}</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device, signed by the validators in {{ done.seconds.toFixed(1) }} s. No transaction was made: the receiver finds it when they open this page.</p></template>
                <ChatNote v-if="done.pay && done.pay.length === 1 && /^0x[0-9a-fA-F]{40}$/.test(done.pay[0].to) && !queue.length" :to="done.pay[0].to" :amount="fmt(done.pay[0].v)" :symbol="S" />
              </div>
              <details v-if="!me && fromV1 && !done?.back" class="sh-v1" data-test="sh-v1">
                <summary data-test="sh-v1-open">A balance of version 1?</summary>
                <p>Open your private balance and it arrives there by itself, without its amount in public. If you do not want a private address, the whole balance can go back to its own address on the chain.</p>
                <p><strong>This withdrawal is public:</strong> everybody sees the address and the amount. The page cannot tell you the amount before you sign. It shows it when the service has answered.</p>
                <div><button type="button" class="btn sm" :disabled="!!busy || info.state !== 'open'" data-test="sh-v1-back" @click="takeBack">Withdraw it to its own address</button></div>
              </details>
            </form>
            <p v-if="me" class="pg-small sh-foot">
              <template v-if="tab === 'send'">The receiver has opened this page once; their private address works too. Nobody can change the transfer, and nobody can take it back.</template>
              <template v-else-if="tab === 'add'">An ordinary transaction to the vault <span class="mono">{{ short(c.VAULT, 8, 6) }}</span>, public on the chain. Add from this page, with a wallet that has its own key: coins that come from an exchange or a contract belong to no balance.</template>
              <template v-else>Paid out by the vault. It does not say whose private balance it came from.</template>
            </p>
          </section>
        </div>

        <!-- What stands behind it, in two columns under the balance and the form. -->
        <div class="sh-more">
          <div class="pg-col">
            <section class="card">
              <div class="card-h"><h2>Who can see what</h2></div>
              <table class="sh-who">
                <thead><tr><th></th><th>On the public chain</th><th>At the validators</th></tr></thead>
                <tbody>
                  <tr class="hot"><th scope="row">Send</th><td><b>Nothing</b></td><td>A proof, one-time numbers and sealed notes: not who, not to whom, not how much</td></tr>
                  <tr><th scope="row">Balance</th><td>Nothing</td><td>Nothing</td></tr>
                  <tr><th scope="row">Add</th><td>Your address, the amount, the time</td><td>The same</td></tr>
                  <tr><th scope="row">Withdraw</th><td>The receiving address, the amount, the time</td><td>The same</td></tr>
                </tbody>
              </table>
              <p class="pg-cap">The receiver of a transfer sees your address and the amount. The public feed shows when a transfer was made and whether it was for one wallet or for a list. Adding and withdrawing are visible on the chain with their amounts. The same amount going in and out soon after can be connected by anybody: use other amounts, another address and some time in between. That an address has a private address is public. The server that takes your order sees your internet address and the time, as with every web page.</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>What to trust</h2></div>
              <dl class="sh-rules">
                <div><dt>Review</dt><dd>{{ sc.TEXTS.audit }} The internal audit covers the circuits and the code.</dd></div>
                <div><dt>Setup</dt><dd><span data-test="sh-setup">{{ sc.TEXTS.setup }}</span> {{ sc.TEXTS.setupHow }} <a :href="sc.SETUP_TRANSCRIPT" target="_blank" rel="noopener" data-test="sh-transcript">Transcript of the setup</a></dd></div>
                <div><dt>Validators</dt><dd>Every transfer needs the signatures of most validators, and each checks every proof itself. All validators are run by OysBio{{ main ? '' : ' on the testnet' }}. They cannot see your transfers or spend your private coins with a key of yours, but together they could stop the service or refuse a transfer{{ main ? ', and together they control the vault' : '' }}.</dd></div>
                <div v-if="main"><dt>The vault</dt><dd data-test="sh-vault">{{ sc.trial.vault }} <a :href="explorerHref(`/address/${c.VAULT}`)" target="_blank" rel="noopener">The vault in the explorer</a></dd></div>
                <div><dt>Your key</dt><dd>{{ sc.TEXTS.key }} The page does not keep it: it is gone when you leave the page.</dd></div>
              </dl>
            </section>
          </div>
          <div class="pg-col">
            <section class="card" data-test="sh-disclosure">
              <div class="card-h"><h2>The disclosure key</h2><span class="tag-r mono sh-tag">{{ s.key.tag }}</span></div>
              <dl class="sh-rules">
                <div><dt>What it is</dt><dd>Every transfer carries a record of who paid whom and how much, sealed to one public key. The proof shows that the record is right. An offline disclosure key can open a single transfer when the law requires it.</dd></div>
                <div><dt>Who holds it</dt><dd data-test="sh-holders">{{ main ? sc.trial.holders : sc.TEXTS.holders }}</dd></div>
                <div><dt>This key</dt><dd>Key number {{ s.key.n }}, tag <span class="mono">{{ s.key.tag }}</span>. Your device checks that each transfer you make is sealed to this key and to no other.</dd></div>
              </dl>
            </section>

            <section class="card">
              <div class="card-h"><h2>The rules</h2></div>
              <dl class="sh-rules">
                <div><dt>Optional</dt><dd data-test="sh-optional">{{ sc.TEXTS.optional }}</dd></div>
                <div><dt>Send</dt><dd>Any amount above 0 to a wallet that has opened this page once, or to a private address ({{ prefix }}1…). One wallet costs {{ fmt(PRICE.S) }} {{ S }}, or {{ fmt(PRICE.L) }} {{ S }} when the amount needs three or four pieces of your balance; up to {{ sc.MOST }} wallets in one go {{ fmt(PRICE.L) }} {{ S }}; all of them are paid or none. A longer list, up to {{ LIST.toLocaleString('en-US') }} wallets, goes out in several sends, one after the other. It cannot be undone. 100,000 private transfers a day for everybody together; a send to many wallets counts as 31, and the last 20,000 are kept for withdrawals of at most two pieces. When many transfers wait, your device does a small calculation first.</dd></div>
                <div><dt>Receive</dt><dd>Open this page once with your wallet. Somebody who has never opened it cannot be paid privately.</dd></div>
                <div><dt>Add</dt><dd>From {{ v1.formatAmount(MIN_ADD) }} {{ S }}, from a wallet whose private address is registered. Counted after {{ info.confirmations }} blocks, about a minute.<template v-if="limits"> The vault takes deposits <template v-if="!openEnd">until {{ endText }} and </template>as long as it holds less than {{ fmt(limits.most) }} {{ S }}<template v-if="limits.held !== null">; now it holds {{ fmt(limits.held) }} {{ S }}</template>.</template></dd></div>
                <div><dt>Withdraw</dt><dd>From {{ fmt(c.LIMITS.minWithdraw) }} {{ S }}, for {{ Number(cutNow.per10000) / 100 }}% of the amount and the price of a transfer, to an address that is not a contract. The {{ Number(cutNow.per10000) / 100 }}% go to <a :href="explorerHref(`/address/${cutNow.to}`)" target="_blank" rel="noopener" data-test="sh-fee-vault">the fee vault of the chain</a>; a transfer between private balances does not pay them, because its price is public and would show the amount. Paid by the vault in about a minute, or in parts when the limit {{ main ? 'of the vault' : 'of the chain' }} for 24 hours is used up.<template v-if="openEnd"> The trial has no fixed end. Its end is announced on oys.bio/announcements before deposits stop, and withdrawing goes on after that: emptying a full vault takes about 15 days.</template><template v-else-if="limits"> Withdraw by {{ outText }}: emptying a full vault takes about 15 days, and the trial is closed at the end of that month.</template> Coins that wait under an address without a private address can go back to it from {{ v1.formatAmount(waitMin) }} {{ S }}, for a fee of {{ v1.formatAmount(WAIT_FEE) }} {{ S }}, at most {{ perSigner }} times at once.</dd></div>
                <div v-if="fromV1"><dt>Version 1</dt><dd>A balance of version 1 becomes a private piece of its address when that address opens this page. Nobody but the validators sees its amount, or that there was one. Or it goes back to the same address on the chain, in public, before you open the balance. Nobody else can take it.</dd></div>
              </dl>
            </section>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sh-balb { display: grid; gap: 10px; padding: 34px 30px 32px; }
.sh-num { display: block; font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.sh-num i { font: 500 .34em var(--mono); letter-spacing: 0; color: var(--t3); }
.sh-hidden span { display: inline-block; filter: blur(14px); user-select: none; opacity: .7; }
.sh-sub { margin: 0; max-width: 56ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.sh-addr { display: flex; flex-wrap: wrap; gap: 0 12px; align-items: baseline; }
.sh-link { border: 0; background: none; padding: 8px 6px; margin: -8px -6px; color: var(--t2); font: 500 var(--fs-small) var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.sh-link.mono { font-family: var(--mono); font-size: var(--fs-mono); }
.sh-link:hover { color: var(--t1); text-decoration-color: currentColor; }
.sh-link[disabled] { opacity: .5; cursor: not-allowed; }

.sh-book { list-style: none; margin: 0; padding: 0; max-height: 620px; overflow: auto; }
.sh-book > li { display: grid; grid-template-columns: 112px minmax(0, 1fr) auto; gap: 4px 18px; align-items: baseline; padding: 15px 26px; border-top: 1px solid var(--hair); }
.sh-book > li:first-child { border-top: 0; }
.sh-book time { font: 400 var(--fs-mono) var(--mono); color: var(--t3); }
.sh-book b { font: 500 var(--fs-body) var(--font); color: var(--t1); }
.sh-book small { display: flex; flex-wrap: wrap; gap: 0 14px; margin-top: 2px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.sh-rules a { color: var(--t1); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.sh-book a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.sh-amt { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; color: var(--t2); }
.sh-amt.plus { color: var(--t1); }
.sh-amt.off { font-size: var(--fs-body); color: var(--t3); }
.sh-list { margin: 3px 0; font-size: var(--fs-small); color: var(--t2); }
.sh-list summary { width: max-content; cursor: pointer; color: var(--t3); }
.sh-list ol { list-style: none; margin: 8px 0 6px; padding: 0; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
.sh-list li { display: flex; justify-content: space-between; gap: 14px; max-width: 360px; font-size: var(--fs-small); }

.sh-who { width: 100%; border-collapse: collapse; font-size: var(--fs-small); line-height: var(--lh-small); }
.sh-who :is(th, td) { padding: 15px 26px 15px 0; text-align: left; vertical-align: top; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t2); font-weight: 400; white-space: normal; text-transform: none; letter-spacing: 0; }
.sh-who thead th { border-top: 0; font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.sh-who :is(th, td):first-child { width: 118px; padding-left: 26px; }
.sh-who tbody th { font: 500 var(--fs-small)/var(--lh-small) var(--font); color: var(--t1); }
html.night .sh-tag { text-transform: none; } /* a value of the chain is written as it is */
.sh-who .hot b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }

.sh-res { display: grid; gap: 18px; padding: 22px 26px 26px; }
.sh-res dl { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 26px; margin: 0; }
.sh-res dt { font-size: var(--fs-small); color: var(--t3); }
.sh-res dd { margin: 4px 0 0; font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.sh-res > p { margin: 0; max-width: 62ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }

.sh-rules { margin: 0; padding: 4px 26px 8px; }
.sh-rules > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 14px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); }
.sh-rules > div:first-child { border-top: 0; }
.sh-rules dt { color: var(--t3); }
.sh-rules dd { margin: 0; color: var(--t2); }

.sh-ticket { align-self: start; position: sticky; top: 92px; gap: 0; }
.sh-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; margin: 0 0 20px; padding: 4px; border-radius: 999px; background: #eaf0e4; }
.sh-tabs button { height: 42px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.sh-tabs button:hover { color: var(--t1); }
.sh-tabs button.on { background: #072e2b; color: #fff; }
.sh-tabs button[disabled] { cursor: default; }
.sh-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; width: 100%; max-width: none; margin: 0; }
/* closed: what the page can do, one row each, with what everybody can see of it */
.sh-acts { margin: 0 0 20px; }
.sh-acts h2 { margin: 0 0 14px; font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); color: var(--t1); }
.sh-acts dl { margin: 0; }
.sh-acts dl > div { display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 4px 18px; padding: 15px 0; border-top: 1px solid var(--hair); }
.sh-acts dt { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.sh-acts dd { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.sh-acts small { display: block; margin-top: 4px; font-size: var(--fs-small); color: var(--t3); }
.sh-acts small.hid { color: #0c5f5a; font-weight: 500; }
.sh-toh { display: flex; justify-content: space-between; align-items: baseline; }
.sh-toh .sh-link { letter-spacing: 0; text-transform: none; }
/* where a send arrives: two choices side by side, the chosen one with a full line */
.sh-ways { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; min-width: 0; margin: 0; padding: 0; border: 0; }
.sh-ways legend { padding: 0; margin-bottom: 8px; font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.sh-ways label { position: relative; display: grid; align-content: start; gap: 3px; padding: 14px 16px 15px; border-radius: 16px; background: #fff; box-shadow: inset 0 0 0 1px var(--border-strong); cursor: pointer; transition: box-shadow .2s, background-color .2s; }
.sh-ways label:hover { box-shadow: inset 0 0 0 1px var(--t2); }
.sh-ways label.on { background: #f1f5eb; box-shadow: inset 0 0 0 2px #072e2b; }
.sh-ways label.on.no { background: #fff; box-shadow: inset 0 0 0 1px var(--border-strong); opacity: .6; }
.sh-ways input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.sh-ways label:has(input:focus-visible) { outline: 2px solid #072e2b; outline-offset: 2px; }
.sh-ways b { font: 500 var(--fs-small)/var(--lh-small) var(--font); color: var(--t1); }
.sh-ways span { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.sh-file { position: relative; display: inline-block; overflow: hidden; }
.sh-file input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 0; }
.sh-file:has(input:focus-visible) { outline: 2px solid #072e2b; outline-offset: -2px; border-radius: 6px; }
.sh-file.off { opacity: .5; }
.sh-twice { display: grid; gap: 10px; padding: 14px 16px; border-radius: 15px; background: #fff6df; box-shadow: inset 0 0 0 1px #e8c878; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.sh-twice p { margin: 0; }
.sh-twice b { color: var(--t1); font-weight: 600; }
.sh-twice div { display: flex; flex-wrap: wrap; gap: 8px; }
.sh-public { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.sh-public b { color: var(--t1); }
.sh-more { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.sh-more > * { min-width: 0; }
@media (max-width: 960px) { .sh-more { grid-template-columns: minmax(0, 1fr); } }
.sh-to { display: grid; grid-template-columns: minmax(0, 1fr); gap: 7px; }
.sh-to > span, .sh-to label { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.sh-to input { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small) var(--mono); }
.sh-to input:focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.sh-to input[disabled], .sh-in input[disabled] { opacity: .6; }
.sh-to small, .sh-hint { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.sh-form small.bad { color: var(--bad); }
.sh-leg { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; box-shadow: inset 0 0 0 1px transparent; transition: box-shadow .2s; }
.sh-leg:focus-within { box-shadow: inset 0 0 0 1px var(--t1); }
.sh-row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; font-size: var(--fs-small); color: var(--t3); }
.sh-max { display: inline-flex; gap: 8px; align-items: baseline; }
.sh-max b { font-weight: 500; font-size: var(--fs-small); color: var(--t2); }
.sh-in { display: flex; align-items: baseline; gap: 12px; margin-top: 8px; }
.sh-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--t1); font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.sh-in input::placeholder { color: var(--t3); opacity: .45; }
.sh-in b { font: 500 var(--fs-body) var(--mono); color: var(--t3); }

.sh-lines-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: var(--fs-small); color: var(--t3); }
.sh-lines-h b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.sh-lines { list-style: none; margin: 0; padding: 0; max-height: 380px; overflow: auto; border: 1px solid var(--border-strong); border-radius: 18px; background: #fff; }
.sh-lines li { display: grid; grid-template-columns: 30px minmax(0, 1fr) 92px 34px; align-items: center; border-top: 1px solid var(--hair); }
.sh-lines li:first-child { border-top: 0; }
.sh-lines i { padding-left: 12px; font: 400 var(--fs-mono) var(--mono); color: var(--t3); }
.sh-lines input { width: 100%; min-width: 0; height: 44px; border: 0; background: none; outline: none; padding: 0 8px; color: var(--t1); font: 400 var(--fs-small) var(--mono); text-overflow: ellipsis; }
.sh-lines input:nth-of-type(2) { text-align: right; }
.sh-lines input:focus { background: #f1f5eb; }
.sh-lines button { grid-column: 4; height: 44px; border: 0; background: none; color: var(--t3); font-size: var(--fs-h3); cursor: pointer; }
.sh-lines button:hover { color: var(--t1); }
.sh-lines small { grid-column: 2 / -1; padding: 0 8px 9px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--bad); }
.sh-lines li.sh-rest { display: block; padding: 12px 14px; font-size: var(--fs-small); color: var(--t3); }
.sh-out { margin-top: -6px; }
.sh-more-w { display: flex; flex-wrap: wrap; gap: 4px 22px; }
.sh-paste { display: grid; gap: 10px; }
.sh-paste textarea { width: 100%; padding: 13px 15px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small)/var(--lh-small) var(--mono); resize: vertical; }
.sh-paste textarea:focus { outline: 0; border-color: var(--t1); }
.sh-paste > div { display: flex; flex-wrap: wrap; gap: 8px; }

.sh-facts { margin: 0; display: grid; font-size: var(--fs-small); }
.sh-facts div { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; padding: 9px 0; border-top: 1px solid var(--hair); }
.sh-facts dt { color: var(--t3); }
.sh-facts dd { margin: 0; color: var(--t1); font-size: var(--fs-small); }
.sh-way { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; align-items: baseline; padding: 16px 18px; border-radius: 16px; background: #f1f5eb; font-size: var(--fs-small); color: var(--t3); }
.sh-way b { font: 500 var(--fs-small) var(--font); color: var(--t1); }
.sh-way i { grid-column: 1 / -1; height: 3px; border-radius: 3px; background: #dbe4d4; overflow: hidden; }
.sh-way em { display: block; height: 100%; background: #0c5f5a; transition: width .6s; }
.sh-way em.busy { animation: sh-run 1.4s ease-in-out infinite; transform-origin: left; }
.sh-way a { color: var(--t2); text-underline-offset: 3px; }
@keyframes sh-run { 0% { opacity: .35; } 50% { opacity: 1; } 100% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .sh-way em.busy { animation: none; } }
.sh-agree { display: grid; grid-template-columns: 20px 1fr; gap: 12px; align-items: start; padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: var(--fs-small); line-height: var(--lh-small); cursor: pointer; }
.sh-agree input { width: 20px; height: 20px; margin: 1px 0 0; accent-color: currentColor; cursor: pointer; }
.sh-held { padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: var(--fs-small); line-height: var(--lh-small); }
.sh-held b { display: block; font-weight: 500; }
.sh-held p { margin: 6px 0 0; }
.sh-held strong { font-weight: 500; }
.sh-held .btn { margin-top: 12px; }
.sh-v1 { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.sh-v1 summary { font: 500 var(--fs-body) var(--font); color: var(--t1); cursor: pointer; }
.sh-v1 p { margin: 6px 0 0; }
.sh-v1 strong { font-weight: 500; color: var(--t1); }
.sh-v1 .btn { margin-top: 14px; }
.sh-msg { margin: 0; padding: 14px 18px; border-radius: 16px; background: var(--fill-2); color: var(--t1); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.sh-done { padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.sh-done b { font: 500 var(--fs-body) var(--font); color: var(--t1); }
.sh-done p { margin: 3px 0 0; }
.sh-foot { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--hair); }

@media (max-width: 1020px) {
  .sh-open > .pg-col { display: contents; }
  .sh-open > .pg-col > * { order: 3; }
  .sh-open > .pg-col > .sh-bal { order: 2; }
  .sh-ticket { order: 1; position: static; }
}
@media (max-width: 720px) {
  .sh-balb { padding: 26px 18px 24px; }
  .sh-book > li { grid-template-columns: minmax(0, 1fr) auto; padding: 14px 18px; }
  .sh-book time { grid-column: 1 / -1; }
  .sh-res { padding: 18px; }
  .sh-res dl { grid-template-columns: minmax(0, 1fr); }
  .sh-rules { padding: 2px 18px 6px; }
  .sh-rules > div { grid-template-columns: minmax(0, 1fr); gap: 3px; padding: 13px 0; }
  .sh-who :is(th, td) { padding: 13px 14px 13px 0; font-size: var(--fs-small); }
  .sh-who :is(th, td):first-child { width: 84px; padding-left: 18px; }
  .sh-who { table-layout: fixed; }
  .sh-acts dl > div { grid-template-columns: minmax(0, 1fr); padding: 13px 0; }
  .sh-leg { padding: 16px 16px 18px; }
  .sh-in input { font-size: var(--fs-h2); }
  .sh-lines li { grid-template-columns: 26px minmax(0, 1fr) 74px 32px; }
}
@media (max-width: 440px) {
  .sh-to input { padding: 0 12px; font-size: var(--fs-body); letter-spacing: var(--ls-body); }
}
</style>
