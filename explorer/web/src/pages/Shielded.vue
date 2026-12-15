<script setup>
// Private transactions version 2 (Testnet): notes and zero-knowledge proofs. The coins lie in the private vault of the chain; adding and
// withdrawing are visible there, what happens in between is a proof that the three validators check without seeing who pays whom or how
// much (audit/shielded-20261215/SPEC.md, shielded/service/DESIGN.md).
//
// What this page does not leave to the server (lib/shielded-client.js):
//   - it shows only a state that two of the three validators signed; every page of the feed and of the list is checked against it;
//   - the keys come from one signature of a fixed text, asked for twice before anything is registered or added (F1), and stay in this tab;
//   - the proof is made here, in a worker; the service gets the order with its proof, nothing else;
//   - the private address of a 0x address comes from the list with its owner's signature.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { getAddress, stringToHex } from 'viem';
import { PageHead, Loading } from '../components/Ui.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, sendTransaction, signTypedData, rpcCall, waitForReceipt, walletError } from '../lib/wallet.js';
import { store, loadStats, isTestnet, sym, copy } from '../lib/store.js';
import { short } from '../lib/format.js';
import { net, apiBase, explorerHref } from '../lib/net.js';
import * as c from '../lib/shielded-core.js';
import * as v1 from '../lib/private-tx-core.js';
import * as sc from '../lib/shielded-client.js';
import { SWITCH_DATE, late } from '../lib/private-switch.js';
import { v2, learnV2 } from '../lib/private-v2.js';
import { prove, stop as stopProver } from '../lib/shielded-prover.js';

const TABS = [['send', 'Send'], ['add', 'Add'], ['withdraw', 'Withdraw']];
const GAS_KEEP = 2n * 10n ** 15n;
const CLOCK = 900;
const PRICE = c.LIMITS.price;

const info = ref(null);
const s = ref(null); // the newest state two validators signed
const loadError = ref('');
const me = ref(null); // { owner, number, address }: the balance is open
const view = reactive({ claimed: false, balance: 0n, notes: 0, history: [], reading: '' });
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
const adding = ref(null); // { from, hash, amount (wei), block }
const loose = ref(null); // the account of a wallet that signs the key text in two ways: refused (F1)
const otherKeys = ref(null); // the list has other keys of this address: { number }
const pieces = ref(false); // the balance is in too many notes for this order
const proving = ref(null); // { stage, got, total, t0, seconds }
const head = ref(0);
const slow = ref(false); // the calculation of the registration is a long one today
let svc = null;
let keys = null, feed = null, dir = null, notes = null, offset = 0, openOut = [], openAt = 0, waited = [];

const S = computed(() => sym());
const on = computed(() => !!(info.value && info.value.open && s.value));
const lower = (a) => String(a || '').trim().toLowerCase();
const who = (a) => (/^0x/.test(a) ? short(getAddress(a), 8, 6) : short(a, 10, 6));
const fmt = (gwei) => sc.show(gwei);
const clock = (ts) => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const now = () => Math.floor(Date.now() / 1000) + offset;
const gwei = (text) => sc.toGwei(v1.parseAmount(text));
const decimals = (text) => (String(text).includes(',') ? 'Use a point: 1.5, not 1,5' : 'Use digits, at most 9 decimals');
const MB = (n) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);

// ---- what the service says, checked ----
async function load() {
  try {
    const n = (store.stats || (await loadStats())).network;
    if (!c.NETWORKS[n.chainId]) { info.value = { open: false }; return; }
    svc ||= sc.service(`${apiBase()}/shielded`);
    const i = await svc.get('/info');
    learnV2(i);
    if (!i.open || !i.final) { info.value = { open: false }; loadError.value = ''; return; } // not open yet, or this explorer has no service behind it
    const d = Number(i.time) - Math.floor(Date.now() / 1000);
    if (i.chainId !== sc.CHAIN || lower(i.vault) !== c.VAULT) throw Object.assign(new Error('This is not the private service of this network. Nothing was sent to it.'), { code: 'service' });
    // with another time a service could get an order that it holds back until the deadline
    if (!Number.isFinite(d) || Math.abs(d) > CLOCK) throw Object.assign(new Error('The clock of this device and the one of the private service differ by more than 15 minutes. Let your device set its time by itself, then open this page again.'), { code: 'clock' });
    offset = Math.abs(d) > 5 ? Math.trunc(d) : 0;
    s.value = sc.checkStatement(await svc.get('/statement'));
    info.value = i;
    loadError.value = '';
  } catch (e) {
    // before the start there may be no service yet that could answer: the page says when it starts, not that something is wrong
    if (!v2.open && SWITCH_DATE && !late() && !['service', 'clock', 'statement'].includes(e.code)) { info.value = { open: false }; loadError.value = ''; return; }
    if (!info.value || ['service', 'clock', 'statement'].includes(e.code)) { info.value = null; s.value = null; loadError.value = e.message; }
  }
}
// A full page never changes, so the browser keeps it. When what was read does not fit the signatures, the next try asks the service itself.
const asked = { page: false, directory: false };
const read = (kind) => (n) => svc.bytes(`/${kind}/${n}`, asked[kind]);
const unfit = (e) => { if (e.code === 'feed') asked.page = true; if (e.code === 'list') asked.directory = true; };
async function fresh() { s.value = sc.checkStatement(await svc.get('/statement')); return s.value; }

// ---- opening: the keys, the registration, the notes ----
async function ownKey() { // a contract cannot sign the text, and its coins belong to nobody here
  const account = await connect();
  await ensureChain();
  if (!/^0x0*$/.test((await rpcCall('eth_getCode', [account, 'latest'])) || '0x')) throw new Error('This account is a contract (a smart wallet). A private balance needs an account with a key of its own.');
  return account;
}
const readWaiting = (a) => svc.get(`/waiting/${a}`).then((w) => ({ amount: BigInt(w.amount), nonce: w.nonce, blocked: !!w.blocked }));
const LOOSE = () => Object.assign(new Error(sc.LOOSE), { code: 'loose' });
async function open(again = false) {
  const renew = again === true;
  busy.value = 'Check your wallet…';
  msg.value = '';
  loose.value = null;
  otherKeys.value = null;
  waiting.value = null;
  try {
    const account = await ownKey();
    await fresh();
    dir = await (dir || new sc.Directory()).update(s.value, read('directory'));
    const listed = dir.find(account);
    const number = renew ? (listed ? listed.number + 1 : 1) : listed ? listed.number : 1;
    // what waits under the address (version 1, or coins added before a registration) becomes private with the registration; a wallet that
    // is refused below can still take it out
    if (!listed || renew) waiting.value = await readWaiting(account);
    // the first time the text is signed twice: a wallet that signs it in two ways is refused here, before anything is registered or added
    // (review F1). The keys of a registered wallet are compared with the list; when they differ, one more signature tells which case it is.
    const twice = !listed || renew;
    let asked = 0;
    const sign = (text) => {
      asked += 1;
      busy.value = twice ? `Sign the fixed text in your wallet (${asked} of 2)…` : 'Sign the fixed text in your wallet…';
      return rpcCall('personal_sign', [stringToHex(text), account]);
    };
    const k = await sc.openKeys({ owner: account, sign, number, twice });
    if (listed && !renew && listed.pk !== k.pk) {
      busy.value = 'Sign the fixed text once more…';
      const again2 = await sc.openKeys({ owner: account, sign: (text) => rpcCall('personal_sign', [stringToHex(text), account]), number, twice: false });
      if (!sc.sameKeys(again2, k)) throw LOOSE();
      otherKeys.value = { number };
      throw Object.assign(new Error('other keys'), { code: 'other' });
    }
    if (wallet.account !== account) throw new Error('Your wallet uses another account now. Open it again.');
    keys = k;
    if (twice) {
      if (waiting.value?.blocked) throw new Error('This address is on the list of blocked addresses. It cannot get a private address.');
      await register(account);
    }
    waiting.value = null; // with the registration it became a private piece: the history shows it
    me.value = { owner: account, number: keys.number, address: c.addressText(keys, sc.CHAIN) };
    notes = new sc.Wallet(keys);
    await refresh(true);
    refreshWallet();
    if (view.balance === 0n && !view.history.length && tab.value === 'send') setTab('add');
  } catch (e) {
    const w = waiting.value;
    unfit(e);
    close(true);
    if (e.code === 'loose') { loose.value = wallet.account; waiting.value = w; }
    else if (e.code !== 'other') msg.value = walletError(e);
  } finally {
    busy.value = '';
    view.reading = '';
  }
}
// A refused wallet takes out what waits under its address with a signed withdraw order of version 1, back to the same address.
const WAIT_FEE = v1.LIMITS.withdrawFee;
const waitMin = computed(() => BigInt(info.value?.limits?.minWaitingWithdrawal ?? 10n ** 8n) * v1.GWEI);
const waitOut = computed(() => (waiting.value && !waiting.value.blocked && waiting.value.amount * v1.GWEI >= waitMin.value + WAIT_FEE ? waiting.value.amount * v1.GWEI - WAIT_FEE : 0n));
async function takeOut() {
  const from = loose.value, amount = waitOut.value;
  busy.value = 'Sign the withdrawal in your wallet…';
  msg.value = '';
  try {
    if ((await connect()) !== from) throw new Error('Your wallet uses another account now.');
    const order = v1.withdrawOrder({ from, to: from, amount, nonce: waiting.value.nonce, now: now() });
    const signature = await signTypedData(JSON.stringify(v1.walletRequest(order, sc.CHAIN)));
    busy.value = 'Asking for the payout…';
    const a = await svc.post('/withdraw', { order, signature });
    waited.push(a.order);
    if (loose.value !== from) return;
    waiting.value = await readWaiting(from).catch(() => null);
    done.value = { waited: amount, to: from, final: a.state === 'final' };
  } catch (e) {
    if (loose.value === from) msg.value = walletError(e);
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
    const until = now() + info.value.limits.deadline;
    busy.value = 'Sign the text in your wallet…';
    const signature = await rpcCall('personal_sign', [stringToHex(sc.claimBackText(until)), from]);
    if (wallet.account !== from) throw new Error('Your wallet uses another account now. Nothing was sent.');
    busy.value = 'Asking for the payout…';
    const a = await svc.post('/claim', sc.claimBackBody(from, until, signature));
    const v = sc.claimedBack(await openList(true).catch(() => []), from, waited);
    if (wallet.account === from) done.value = { back: true, v, to: from, final: a.state === 'final' };
    await load();
  } catch (e) {
    if (!from || wallet.account === from) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// the withdrawals on their way, all of them; with more than one page not more often than every half minute
async function openList(again = false) {
  if (!again && openOut.length > 500 && Date.now() - openAt < 30_000) return openOut;
  const all = [];
  for (let more = true; more;) { const r = await svc.get(`/withdrawals?from=${all.length}&limit=500`); all.push(...r.list); more = r.list.length === 500 && all.length < r.count; }
  openAt = Date.now();
  return (openOut = all);
}
async function register(account) {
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
    await fresh();
    await dir.update(s.value, read('directory'));
    if (dir.find(account)?.pk === keys.pk) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('The registration is not signed by two validators yet. Open your balance again in a minute.');
}
function close(keep = false) {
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
  tab.value = 'send'; // another account starts at the beginning
  adding.value = null;
  loose.value = null;
  otherKeys.value = null;
  clearForm();
}
function clearForm() {
  rows.value = [{ to: '', amount: '' }];
  Object.assign(paste, { open: false, text: '', problem: '' });
  Object.assign(out, { to: '', amount: '' });
  addAmount.value = '';
}
// the newest signed state, the pages that are new, the notes in them
async function refresh(first = false) {
  const k = keys;
  if (!k) return;
  await fresh();
  feed = await (feed || new sc.Feed()).update(s.value, read('page'), (a, b) => { if (first && b > 1) view.reading = `Reading the transfers: page ${a} of ${b}`; });
  if (keys !== k) return;
  await dir.update(s.value, read('directory'));
  await notes.scan(feed, (a, b) => { if (first && b > 1) view.reading = `Looking for your coins: page ${a} of ${b}`; });
  if (keys !== k) return;
  if (notes.sent.some((x) => x.out > 0n)) await openList().catch(() => {});
  Object.assign(view, { claimed: notes.claimed, balance: notes.balance, notes: notes.unspent.length, history: sc.historyOf(notes, dir, { open: openOut }) });
}
async function refreshWallet() {
  const account = me.value ? me.value.owner : wallet.account;
  if (!account) return;
  try { walletBal.value = BigInt(await rpcCall('eth_getBalance', [account, 'latest'])); } catch { walletBal.value = null; }
}
watch(() => wallet.account, (a) => {
  if (me.value ? a !== me.value.owner : adding.value ? a !== adding.value.from : loose.value || otherKeys.value) close();
  else if (!me.value) { walletBal.value = null; if (done.value?.back) done.value = null; }
});
async function sameAccount() {
  if ((await connect()) !== me.value.owner) throw new Error('Your wallet uses another account now. Open its balance first.');
  return me.value.owner;
}

// ---- the form ----
function setTab(k) {
  if (held.value || proving.value) return;
  tab.value = k;
  clearForm();
  msg.value = '';
  done.value = null;
  pieces.value = false;
  if (k === 'add') refreshWallet();
}
const touched = () => { if (busy.value || held.value) return; msg.value = ''; done.value = null; pieces.value = false; };
watch([rows, out, addAmount], touched, { deep: true });

const many = computed(() => rows.value.length > 1);
const self = computed(() => (me.value && keys ? keys : null));
const lines = computed(() => {
  const seen = new Map();
  view.notes; // read again when the list is new
  return rows.value.map((r, i) => {
    const t = r.to.trim(), amount = gwei(r.amount);
    let to = null, bad = '';
    if (t && me.value && dir) { try { to = sc.recipient(t, dir, { self: self.value }); } catch (e) { bad = e.message; } }
    const id = to ? String(to.pk) : lower(t);
    if (!bad && t && seen.has(id)) bad = `The same receiver as on line ${seen.get(id) + 1}.`;
    if (t && !seen.has(id)) seen.set(id, i);
    if (!bad && String(r.amount).trim() && (amount === null || amount <= 0n)) bad = amount === null ? `${decimals(r.amount)}.` : 'An amount above 0.';
    return { to, amount, bad, blank: !t && !String(r.amount).trim(), ready: !bad && !!to && amount !== null && amount > 0n };
  });
});
const problems = computed(() => lines.value.filter((l) => l.bad).length);
const total = computed(() => lines.value.reduce((n, l) => n + (l.amount || 0n), 0n));
const fee = computed(() => (many.value ? PRICE.L : PRICE.S));
const addRow = () => { if (rows.value.length < sc.MOST) rows.value.push({ to: '', amount: '' }); };
const dropRow = (i) => { rows.value.splice(i, 1); if (!rows.value.length) rows.value.push({ to: '', amount: '' }); };
function useList() {
  const text = paste.text.split(/\r?\n/).map((l) => l.replace(/"/g, '').trim()).filter(Boolean);
  if (text.length && !/^(0x|oyst1)/i.test(text[0]) && /addr|wallet|recipient/i.test(text[0])) text.shift();
  paste.problem = '';
  if (!text.length) { paste.problem = 'There is no address in this list.'; return; }
  const add = text.map((l) => { const [to, ...rest] = l.split(/[\s,;]+/).filter(Boolean); return { to: to || '', amount: rest.join(' ') }; });
  const before = rows.value.filter((r) => r.to.trim() || String(r.amount).trim());
  if (before.length + add.length > sc.MOST) { paste.problem = `At most ${sc.MOST} wallets in one send; this would be ${before.length + add.length}.`; return; }
  rows.value = [...before, ...add];
  Object.assign(paste, { open: false, text: '', problem: '' });
}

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
  if (loose.value) return no('Not with this wallet');
  if (otherKeys.value) return { ok: true, label: 'Register new keys', run: () => open(true) };
  if (!me.value) return { ok: true, label: 'Open my private balance', run: open };
  if (info.value.state === 'stopped') return no('Stopped: nothing can be sent or added');
  if (info.value.state === 'paused' && tab.value !== 'add') return no('Paused at the moment');
  if (info.value.state === 'waiting' && tab.value !== 'add') return no('Waiting for a second validator');
  if (tab.value === 'add') {
    const a = v1.parseAmount(addAmount.value);
    if (adding.value) return no('Waiting for your last one first');
    if (!addAmount.value) return no('Enter an amount');
    if (a === null) return no(decimals(addAmount.value));
    if (a < MIN_ADD) return no(`At least ${v1.formatAmount(MIN_ADD)} ${S.value}`);
    if (walletBal.value !== null && a > addMax.value) return no('Not enough in your wallet');
    return { ok: true, label: `Add ${fmt(a / v1.GWEI)} ${S.value}`, run: add };
  }
  if (pieces.value) return { ok: true, label: 'Combine the pieces first', run: () => move('combine') };
  if (!view.balance) return { ok: true, label: 'Add coins first', run: () => setTab('add') };
  if (tab.value === 'withdraw') {
    const a = gwei(out.amount);
    if (!out.to.trim()) return no('Enter the address');
    if (outBad.value) return no('Check the address');
    if (!out.amount) return no('Enter an amount');
    if (a === null) return no(decimals(out.amount));
    if (a < c.LIMITS.minWithdraw) return no(`At least ${fmt(c.LIMITS.minWithdraw)} ${S.value}`);
    if (a + PRICE.S > view.balance) return no('Not enough in your private balance');
    return { ok: true, label: `Withdraw ${fmt(a)} ${S.value}`, run: () => move('withdraw') };
  }
  if (!many.value) {
    const [r] = rows.value, [l] = lines.value;
    if (!r.to.trim()) return no('Enter the address');
    if (l.bad && !l.to) return no('Check the address');
    if (!r.amount) return no('Enter an amount');
    if (l.amount === null) return no(decimals(r.amount));
    if (l.bad) return no(l.bad);
  } else {
    if (problems.value) return no(problems.value === 1 ? 'One line needs a look' : `${problems.value} lines need a look`);
    if (!lines.value.every((l) => l.ready)) return no('Fill in every line');
  }
  if (total.value + fee.value > view.balance) return no('Not enough in your private balance');
  return { ok: true, label: many.value ? `Send ${fmt(total.value)} ${S.value} to ${rows.value.length} wallets` : `Send ${fmt(total.value)} ${S.value}`, run: () => move('send') };
});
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
    const pay = kind === 'send' ? lines.value.map((l) => ({ ...l.to, v: l.amount })) : [];
    const outV = kind === 'withdraw' ? gwei(out.amount) : 0n, to = kind === 'withdraw' ? lower(out.to) : null;
    if (to && !/^0x0*$/.test((await rpcCall('eth_getCode', [to, 'latest'])) || '0x')) throw new Error('A withdrawal cannot go to a contract: it would not notice the coins. Use an address with its own key.');
    let p;
    try { p = kind === 'combine' ? sc.planCombine(notes.unspent) : sc.plan(notes.unspent, { pay, out: outV }); } catch (e) { if (e.code === 'pieces' && kind !== 'combine') pieces.value = true; throw e; }
    const built = c.buildOrder({ keys: k, K: c.readDisclosureKey(s.value.key.K), root: feed.tree.root(), spend: p.spend.map((x) => ({ ...x, path: feed.path(x.pos) })), pay, out: outV, to, deadline: now() + info.value.limits.deadline, shape: p.shape });
    if (built.order.key !== s.value.key.tag) throw new Error('The disclosure key was replaced. Load the page again.');
    busy.value = 'Making the proof…';
    proving.value = { stage: 'download', got: 0, total: 0, t0: 0, seconds: 0, shape: p.shape };
    const { proof, ms } = await prove(p.shape, built.input, (m) => {
      if (!proving.value) return;
      if (m.progress === 'download') Object.assign(proving.value, { stage: 'download', got: m.got, total: m.total, name: m.name });
      else Object.assign(proving.value, { stage: 'prove', t0: performance.now() });
    });
    if (keys !== k) return;
    proving.value = null;
    const text = sc.toBase64url(c.encodeOrder(c.withProof(built.order, proof)));
    held.value = { text, kind, pay: pay.map((x) => ({ to: x.address ?? c.addressText(x, sc.CHAIN), v: x.v })), out: outV, to, fee: p.fee, ms, deadline: built.order.deadline, again: false };
  } catch (e) {
    proving.value = null;
    if (keys === k) msg.value = e.code === 'pieces' && kind !== 'combine' ? `${e.message} One transfer to yourself puts up to four pieces together, for ${fmt(PRICE.L)} ${S.value}.` : walletError(e);
  } finally {
    busy.value = '';
  }
  if (held.value && !held.value.again) await deliver();
}
async function deliver() {
  const h = held.value;
  busy.value = h.kind === 'withdraw' ? 'Asking for the payout…' : 'Sending…';
  const t0 = performance.now(), said = busy.value;
  // while many orders wait, the service asks for a small calculation first: for the same order, with the same proof
  const onWork = (x) => { if (held.value === h) busy.value = `Many transfers wait: a small calculation… ${Math.round(x * 100)}%`; };
  const hand = async () => { const a = await sc.sendOrder(svc, h.text, { bits: info.value?.limits?.orderWorkBits ?? 0, kept: h, onWork }); if (held.value === h) busy.value = said; return a; };
  try {
    let a = await hand();
    for (let i = 0; a.state !== 'final' && i < 10; i++) { await new Promise((r) => setTimeout(r, 1500)); a = await hand(); }
    if (held.value !== h) return;
    h.again = true;
    if (a.state === 'final') {
      held.value = null;
      clearForm();
      done.value = { ...h, seconds: (performance.now() - t0) / 1000 };
      await refresh().catch(() => {});
    } else msg.value = 'One validator has it, the second has not signed yet. Ask again sends the same order: its coins can be spent only once.';
  } catch (e) {
    if (held.value !== h) return;
    h.again = true;
    if (e.code === 'busy' || e.code === 'offline' || e.code === 'unknown' || e.code === 'waiting') { msg.value = `${e.message} Ask again sends the same order: its coins can be spent only once.`; return; }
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
    const hash = await sendTransaction({ to: c.VAULT, value });
    addAmount.value = '';
    adding.value = { from, hash, amount: value, block: 0, had: view.balance };
    busy.value = 'Waiting for the block…';
    const rc = await waitForReceipt(hash, { isStopped: gone });
    if (gone()) return;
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
  if (me.value && !busy.value && !held.value && !proving.value && (moving || beats % (expecting.value ? 4 : 8) === 0)) await refresh().catch(() => {});
  const a = adding.value;
  if (a && a.block && me.value && view.history.some((x) => x.kind === 'added' && lower(x.tx) === lower(a.hash))) {
    adding.value = null;
    done.value = { added: a.amount };
    refreshWallet();
  }
}
onMounted(async () => {
  await Promise.all([load(), restoreAccount().catch(() => {})]);
  timer = setInterval(() => beat().catch(() => {}), 1000);
});
onBeforeUnmount(() => { clearInterval(timer); close(); });
</script>

<template>
  <div>
    <PageHead :crumbs="['Private transfers']" title="Private transfers." quiet="Proven, not shown."
      :sub="`Pay ${S} from a private balance with a zero-knowledge proof made on your device. The validators check the proof; they do not see who pays whom or how much.`" />
    <div class="wrap desk pg-wrap">
      <div v-if="loadError" class="notice err" data-test="sh-error"><b>This page could not load.</b> {{ loadError }}</div>
      <Loading v-else-if="!info" />
      <section v-else-if="!on" class="card pg-na" data-test="sh-closed">
        <div>
          <template v-if="!isTestnet()">
            <h3>On the testnet only</h3>
            <p>Private transfers are being tried with test coins. They come to Mainnet only after an independent audit and an outside contribution to the trusted setup.</p>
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
        <p class="notice warn" data-test="sh-notice"><b>Testnet, test coins without value.</b> {{ sc.TEXTS.privacy }} {{ sc.TEXTS.audit }}</p>
        <p v-if="info.state === 'stopped'" class="notice err" data-test="sh-stopped"><b>Stopped.</b> The validators have seen something that does not fit, and nothing moves until an operator has looked at it. Your balance can be read. Do not add coins.</p>
        <p v-else-if="info.state === 'paused'" class="notice err" data-test="sh-paused"><b>Paused.</b> Balances are kept and can be read. Sending and withdrawing go on when the validators have finished their check.</p>
        <p v-else-if="info.state === 'waiting'" class="notice warn" data-test="sh-waiting"><b>Waiting for a second validator.</b> Two have to sign everything, and at the moment that does not work. Sending and withdrawing go on as soon as it does.</p>
        <p v-if="info.limited && info.state === 'open'" class="notice warn" data-test="sh-limited"><b>Withdrawals are slower at the moment.</b> One of the three validators is away. Until it is back, less leaves the vault each day for everybody together, and a large withdrawal is paid in parts. Private transfers are not touched by it.</p>
        <p v-if="info.pause" class="notice warn" data-test="sh-vault-paused"><b>The vault is paused on the chain.</b> Nothing can leave it until about {{ clock(info.pause.until) }}. Withdrawals wait and are paid after that.</p>
        <div class="pg-deal sh-open">
          <div class="pg-col">
            <section class="card sh-bal" aria-label="Private balance">
              <div class="card-h"><h2>Private balance</h2><button v-if="me" type="button" class="sh-link" data-test="sh-lock" @click="close">Close</button><span v-else class="tag-r">Closed</span></div>
              <div class="sh-balb">
                <template v-if="me">
                  <b class="sh-num" data-test="sh-balance">{{ fmt(view.balance) }} <i>{{ S }}</i></b>
                  <p class="sh-sub">Of <span class="mono">{{ who(me.owner) }}</span>, in {{ view.notes === 1 ? 'one piece' : `${view.notes} pieces` }}, found with keys that only your wallet can make.</p>
                  <p v-if="expecting" class="sh-sub" role="status" data-test="sh-expecting">If this address had a balance in version 1, it arrives here by itself, usually within a minute.</p>
                  <p class="sh-sub sh-addr">Your private address <button type="button" class="sh-link mono" title="Copy" data-test="sh-address" @click="copy(me.address)">{{ short(me.address, 12, 8) }}</button></p>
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
              <p v-if="!view.history.length" class="pg-empty" data-test="sh-empty"><b>Nothing here yet</b>Add coins from this wallet, or let somebody send you some.</p>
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
                      <span v-else-if="e.kind === 'withdrawal'">{{ e.paid ? 'paid out by the vault' : 'on its way out' }}</span>
                      <span v-else-if="['received', 'waiting', 'claim'].includes(e.kind)">no transaction</span>
                      <span v-if="e.by">moved here by {{ who(e.by) }}</span>
                      <span v-if="e.fee">price {{ fmt(e.fee) }}</span>
                    </small>
                  </div>
                  <span class="sh-amt" :class="{ plus: plus(e), off: !e.v }">{{ e.v ? `${plus(e) ? '+' : '−'}${fmt(moved(e))}` : `−${fmt(e.fee)}` }}</span>
                </li>
              </ul>
            </section>

            <section class="card">
              <div class="card-h"><h2>Who can see what</h2></div>
              <table class="sh-who">
                <thead><tr><th></th><th>In the explorer</th><th>At the validators</th></tr></thead>
                <tbody>
                  <tr class="hot"><th scope="row">Send</th><td><b>Nothing</b></td><td>A proof, one-time numbers and sealed notes: not who, not to whom, not how much</td></tr>
                  <tr><th scope="row">Balance</th><td>Nothing</td><td>Nothing</td></tr>
                  <tr><th scope="row">Add</th><td>Your address, the amount, the time</td><td>The same</td></tr>
                  <tr><th scope="row">Withdraw</th><td>The receiving address, the amount, the time</td><td>The same</td></tr>
                </tbody>
              </table>
              <p class="pg-cap">Adding and withdrawing are visible on the chain with their amounts. The same amount going in and out soon after can be connected by anybody: use other amounts, another address and some time in between. That an address has a private address is public.</p>
            </section>

            <section class="card" data-test="sh-disclosure">
              <div class="card-h"><h2>The disclosure key</h2><span class="tag-r mono">{{ s.key.tag }}</span></div>
              <dl class="sh-rules">
                <div><dt>What it is</dt><dd>Every transfer carries a record of who paid whom and how much, sealed to one public key. The proof shows that the record is right. An offline disclosure key can open a single transfer when the law requires it.</dd></div>
                <div><dt>Who holds it</dt><dd data-test="sh-holders">{{ sc.TEXTS.holders }}</dd></div>
                <div><dt>This key</dt><dd>Key number {{ s.key.n }}, tag <span class="mono">{{ s.key.tag }}</span>. Your device checks that each transfer you make is sealed to this key and to no other.</dd></div>
              </dl>
            </section>

            <section class="card" data-test="sh-signed">
              <div class="card-h"><h2>What two validators signed</h2><span class="tag-r">step {{ s.seq.toLocaleString('en-US') }}</span></div>
              <div class="sh-res">
                <dl>
                  <div><dt>In private balances</dt><dd data-test="sh-pool">{{ fmt(s.money.pool) }} {{ S }}</dd></div>
                  <div><dt>Entries in the feed</dt><dd>{{ s.feed.entries.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Private addresses</dt><dd>{{ s.registrations.count.toLocaleString('en-US') }}</dd></div>
                  <div><dt>Used of today's limit</dt><dd>{{ day.toLocaleString('en-US') }} of 100,000</dd></div>
                </dl>
                <p>Signed by {{ s.signers.length }} of the 3 validators at {{ clock(s.at) }}. Your device checks those signatures and every page it reads against them, so the service cannot show it other transfers. It reads the whole feed, so the service does not learn which coins are yours.</p>
              </div>
            </section>

            <section class="card">
              <div class="card-h"><h2>What to trust</h2></div>
              <dl class="sh-rules">
                <div><dt>Review</dt><dd>{{ sc.TEXTS.audit }} An internal review of the circuits and the code was made; it is no replacement for an outside one.</dd></div>
                <div><dt>Setup</dt><dd><span data-test="sh-setup">{{ sc.TEXTS.setup }}</span> {{ sc.TEXTS.setupHow }} <a :href="sc.SETUP_TRANSCRIPT" target="_blank" rel="noopener" data-test="sh-transcript">Transcript of the setup</a></dd></div>
                <div><dt>Validators</dt><dd>Every transfer needs two of the three validators, and each checks every proof itself. All three are run by OysBio on the testnet. They cannot spend your coins or see them, but together they could stop the service or refuse a transfer.</dd></div>
                <div><dt>Your key</dt><dd>{{ sc.TEXTS.key }} The page does not keep it: it is gone when you leave the page.</dd></div>
              </dl>
            </section>

            <section class="card">
              <div class="card-h"><h2>The rules</h2></div>
              <dl class="sh-rules">
                <div><dt>Optional</dt><dd data-test="sh-optional">{{ sc.TEXTS.optional }}</dd></div>
                <div><dt>Send</dt><dd>Any amount above 0 to a wallet that has opened this page once, or to a private address (oyst1…). One wallet costs {{ fmt(PRICE.S) }} {{ S }}, up to {{ sc.MOST }} wallets in one go {{ fmt(PRICE.L) }} {{ S }}; all of them are paid or none. It cannot be undone. 100,000 private transfers a day for everybody together; a send to many wallets counts as 31. When many transfers wait, your device does a small calculation first.</dd></div>
                <div><dt>Receive</dt><dd>Open this page once with your wallet. Somebody who has never opened it cannot be paid privately.</dd></div>
                <div><dt>Add</dt><dd>From {{ v1.formatAmount(MIN_ADD) }} {{ S }}, from a wallet whose private address is registered. Counted after {{ info.confirmations }} blocks, about a minute.</dd></div>
                <div><dt>Withdraw</dt><dd>From {{ fmt(c.LIMITS.minWithdraw) }} {{ S }}, for the price of a transfer, to an address that is not a contract. Paid by the vault in about a minute, or in parts when the limit of the chain for 24 hours is used up. Coins that wait under an address without a private address can go back to it from {{ v1.formatAmount(waitMin) }} {{ S }}, for a fee of {{ v1.formatAmount(WAIT_FEE) }} {{ S }}, at most {{ perSigner }} times at once.</dd></div>
                <div v-if="fromV1"><dt>Version 1</dt><dd>A balance of version 1 becomes a private piece of its address when that address opens this page. Nobody but the validators sees its amount, or that there was one. Or it goes back to the same address on the chain, in public: see Withdraw. Nobody else can take it.</dd></div>
              </dl>
            </section>
          </div>

          <section class="card iv pg-act sh-ticket" data-test="sh-form" aria-label="Move coins">
            <div class="sh-tabs" role="tablist" aria-label="What to do">
              <button v-for="[k, label] in TABS" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :disabled="!!busy || !!held || !!proving" :data-test="`sh-tab-${k}`" @click="setTab(k)">{{ label }}</button>
            </div>
            <form class="sh-form" novalidate @submit.prevent="go">
              <template v-if="tab === 'send' && !many">
                <label class="sh-to">
                  <span>To</span>
                  <input v-model="rows[0].to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x… or oyst1…" maxlength="140" :disabled="!!busy || !!held" data-test="sh-to">
                  <small v-if="lines[0].bad && rows[0].to" class="bad" data-test="sh-to-bad">{{ lines[0].bad }}</small>
                  <small v-else>A wallet that has opened this page once, or its private address.</small>
                </label>
                <div class="sh-leg">
                  <div class="sh-row"><span>Amount</span><span v-if="me" class="sh-max">up to <b class="mono">{{ fmt(view.balance > PRICE.S ? view.balance - PRICE.S : 0n) }}</b></span></div>
                  <div class="sh-in"><input v-model="rows[0].amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="sh-amount"><b>{{ S }}</b></div>
                </div>
              </template>

              <template v-else-if="tab === 'send'">
                <div class="sh-lines-h"><b>{{ rows.length }} wallets</b><span>one proof for all</span></div>
                <ol class="sh-lines" data-test="sh-lines">
                  <li v-for="(r, i) in rows" :key="i" :class="{ bad: lines[i].bad }">
                    <i>{{ i + 1 }}</i>
                    <input v-model="r.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x… or oyst1…" maxlength="140" :aria-label="`Address ${i + 1}`" :disabled="!!busy || !!held" :data-test="`sh-line-to-${i}`">
                    <input v-model="r.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount ${i + 1}`" :disabled="!!busy || !!held" :data-test="`sh-line-amount-${i}`">
                    <button type="button" :aria-label="`Remove line ${i + 1}`" :disabled="!!busy || !!held" @click="dropRow(i)">×</button>
                    <small v-if="lines[i].bad" :data-test="`sh-line-bad-${i}`">{{ lines[i].bad }}</small>
                  </li>
                </ol>
              </template>

              <div v-if="tab === 'send'" class="sh-more-w">
                <button type="button" class="sh-link" :disabled="!!busy || !!held || rows.length >= sc.MOST" data-test="sh-add-row" @click="addRow">Add a wallet</button>
                <button type="button" class="sh-link" :disabled="!!busy || !!held" data-test="sh-paste" @click="paste.open = !paste.open">{{ paste.open ? 'Close the list' : 'Paste a list' }}</button>
              </div>
              <div v-if="tab === 'send' && paste.open" class="sh-paste">
                <textarea v-model="paste.text" rows="5" spellcheck="false" aria-label="One wallet and amount on each line" :placeholder="'0x1111…1111, 1.5\noyst1…, 20'" data-test="sh-paste-text" />
                <div><button type="button" class="btn sm" :disabled="!paste.text.trim()" data-test="sh-paste-use" @click="useList">Use this list</button></div>
                <small v-if="paste.problem" class="bad" role="alert">{{ paste.problem }}</small>
              </div>
              <dl v-if="tab === 'send' && me && total > 0n" class="sh-facts" data-test="sh-sum">
                <div><dt>{{ many ? 'Together' : 'They receive' }}</dt><dd class="mono" data-test="sh-total">{{ fmt(total) }} {{ S }}</dd></div>
                <div><dt>Price</dt><dd class="mono" data-test="sh-fee">{{ fmt(fee) }} {{ S }}</dd></div>
                <div><dt>Left in your balance</dt><dd class="mono" data-test="sh-left">{{ total + fee <= view.balance ? `${fmt(view.balance - total - fee)} ${S}` : 'not enough' }}</dd></div>
              </dl>

              <div v-if="tab === 'add'" class="sh-leg">
                <div class="sh-row"><span>From your wallet</span><span v-if="walletBal !== null && me" class="sh-max">up to <b class="mono">{{ v1.formatAmount(addMax) }}</b></span></div>
                <div class="sh-in"><input v-model="addAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !me" data-test="sh-add-amount"><b>{{ S }}</b></div>
              </div>
              <small v-if="tab === 'add'" class="sh-hint" data-test="sh-add-first">From {{ v1.formatAmount(MIN_ADD) }} {{ S }}. <template v-if="!me && !loose">Open your private balance first: the page checks that your wallet can open it again later before any coin goes in.</template></small>
              <div v-if="adding" class="sh-way" role="status" data-test="sh-adding">
                <b>{{ fmt(adding.amount / v1.GWEI) }} {{ S }} on its way in</b>
                <span>{{ adding.block ? `block ${addSteps} of ${info.confirmations}` : 'waiting for the block' }}</span>
                <i><em :style="{ width: `${(addSteps / info.confirmations) * 100}%` }"></em></i>
                <a :href="explorerHref(`/tx/${adding.hash}`)" target="_blank" rel="noopener">transaction</a>
              </div>

              <template v-if="tab === 'withdraw'">
                <label class="sh-to">
                  <span>To this address on the chain</span>
                  <input v-model="out.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :disabled="!!busy || !!held" data-test="sh-out-to">
                  <small v-if="outBad" class="bad">{{ outBad }}</small>
                  <small v-else-if="outSelf" data-test="sh-out-self">This is the wallet of this balance: anybody can connect the two.</small>
                  <small v-else>An address of your own. An exchange may not notice coins that come from the vault.</small>
                </label>
                <div class="sh-leg">
                  <div class="sh-row"><span>They receive</span><span v-if="me" class="sh-max">up to <b class="mono">{{ fmt(view.balance > PRICE.S ? view.balance - PRICE.S : 0n) }}</b></span></div>
                  <div class="sh-in"><input v-model="out.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="sh-out-amount"><b>{{ S }}</b></div>
                </div>
                <small v-if="outSame" class="sh-hint" data-test="sh-out-same">The same amount as one of your deposits: anybody can connect the two. Another amount, or a later time, connects less.</small>
                <dl v-if="me && gwei(out.amount)" class="sh-facts">
                  <div><dt>Price</dt><dd class="mono">{{ fmt(PRICE.S) }} {{ S }}</dd></div>
                  <div><dt>Leaves your balance</dt><dd class="mono" data-test="sh-out-total">{{ fmt(gwei(out.amount) + PRICE.S) }} {{ S }}</dd></div>
                </dl>
              </template>

              <div v-if="proving" class="sh-way" role="status" data-test="sh-proving">
                <b>{{ proveText }}</b>
                <span>{{ proving.shape === 'L' ? 'the larger circuit, up to 31 wallets' : 'one wallet' }}</span>
                <i><em :style="{ width: proving.stage === 'download' ? `${proving.total ? (proving.got / proving.total) * 100 : 0}%` : '100%' }" :class="{ busy: proving.stage === 'prove' }"></em></i>
              </div>
              <div v-if="held && !busy" class="sh-held" role="status" data-test="sh-held"><b>Not confirmed yet</b>{{ held.kind === 'withdraw' ? `${fmt(held.out)} ${S} to ${who(held.to)}` : held.kind === 'combine' ? 'Pieces put together' : `${fmt(held.pay.reduce((t, p) => t + p.v, 0n))} ${S} to ${held.pay.length > 1 ? `${held.pay.length} wallets` : who(held.pay[0].to)}` }}</div>
              <button type="submit" class="btn primary pg-cta" :disabled="!action.ok" data-test="sh-go">{{ action.label }}</button>
              <small v-if="slow" class="sh-hint" role="status" data-test="sh-slow">Many wallets opened a private balance today, so this takes longer: up to some minutes on a phone. Keep this page open.</small>
              <p v-if="msg" class="sh-msg" role="alert" data-test="sh-msg">{{ msg }}</p>
              <div v-if="loose && !busy" class="sh-held" role="alert" data-test="sh-loose">
                <b>This wallet cannot hold a private balance here</b>
                <p>It signed the same text in two different ways, so the keys of this visit would not open what is paid to it later. Use a wallet with an ordinary key.</p>
                <p><strong>Nothing was registered, and do not add coins with this wallet.</strong></p>
                <p v-if="fromV1" data-test="sh-loose-v1">A balance of version 1 can still go back to this address, in public: see <button type="button" class="sh-link" @click="setTab('withdraw')">Withdraw</button>.</p>
                <p v-if="waiting?.amount && !waitOut && !waiting.blocked" data-test="sh-wait-small">{{ fmt(waiting.amount) }} {{ S }} waits under this address. The smallest withdrawal of it is {{ v1.formatAmount(waitMin) }} {{ S }}, plus the fee.</p>
                <template v-if="waitOut">
                  <p data-test="sh-wait-amount">{{ fmt(waiting.amount) }} {{ S }} waits under this address. It can go back to the same address on the chain, less a fee of {{ v1.formatAmount(WAIT_FEE) }} {{ S }}; the explorer shows the address and the amount.</p>
                  <div><button type="button" class="btn sm" :disabled="!!busy" data-test="sh-wait-out" @click="takeOut">Withdraw {{ v1.formatAmount(waitOut) }} {{ S }} to this address</button></div>
                </template>
              </div>
              <div v-if="otherKeys && !busy" class="sh-held" role="alert" data-test="sh-other-keys">
                <b>Other keys are registered for this address</b>
                <p>This wallet makes other keys than the ones in the list (number {{ otherKeys.number }}). Coins paid to the registered keys cannot be opened with it. New keys can be registered: what comes later goes to them.</p>
              </div>
              <div v-if="done" class="sh-done" role="status" data-test="sh-done">
                <template v-if="done.waited"><b>{{ v1.formatAmount(done.waited) }} {{ S }} will go back to {{ who(done.to) }}</b><p>{{ done.final ? 'Signed by two validators.' : 'One validator has it; the second signs in a moment.' }} It leaves the vault in about a minute.</p></template>
                <template v-else-if="done.back && done.v"><b>{{ fmt(done.v) }} {{ S }} from version 1 goes back to {{ who(done.to) }}</b><p>This withdrawal is public: the explorer shows the address and the amount. {{ done.final ? 'Signed by two validators.' : 'One validator has it; the second signs in a moment.' }} It leaves the vault in about a minute.</p></template>
                <template v-else-if="done.back"><b>The balance of version 1 of {{ who(done.to) }} is taken</b><p>It is not on its way out any more: it was paid to this address, or it became a private piece of it. The explorer shows payments to the address.</p></template>
                <template v-else-if="done.added"><b>{{ fmt(done.added / v1.GWEI) }} {{ S }} added</b><p>It is a private piece of your balance now.</p></template>
                <template v-else-if="done.kind === 'withdraw'"><b>{{ fmt(done.out) }} {{ S }} will go to {{ who(done.to) }}</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device, signed by two validators in {{ done.seconds.toFixed(1) }} s. It leaves the vault in about a minute. This page can be closed.</p></template>
                <template v-else-if="done.kind === 'combine'"><b>Pieces put together</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device.</p></template>
                <template v-else><b>{{ fmt(done.pay.reduce((t, p) => t + p.v, 0n)) }} {{ S }} sent to {{ done.pay.length > 1 ? `${done.pay.length} wallets` : who(done.pay[0].to) }}</b><p>Proof made in {{ (done.ms / 1000).toFixed(1) }} s on this device, signed by two validators in {{ done.seconds.toFixed(1) }} s. No transaction was made: the receiver finds it when they open this page.</p></template>
              </div>
              <div v-if="tab === 'withdraw' && !me && fromV1 && !done?.back" class="sh-v1" data-test="sh-v1">
                <b>A balance of version 1?</b>
                <p>Open your private balance and it arrives there by itself, without its amount in public. If you do not want a private address, the whole balance can go back to its own address on the chain.</p>
                <p><strong>This withdrawal is public:</strong> everybody sees the address and the amount. The page cannot tell you the amount before you sign. It shows it when the service has answered.</p>
                <div><button type="button" class="btn sm" :disabled="!!busy || info.state !== 'open'" data-test="sh-v1-back" @click="takeBack">Withdraw it to its own address</button></div>
              </div>
            </form>
            <p class="pg-small sh-foot">
              <template v-if="tab === 'send'">The proof says that the coins are yours and not spent, and that nothing is made out of nothing. Nobody can change the transfer, and nobody can take it back.</template>
              <template v-else-if="tab === 'add'">An ordinary transaction to the vault <span class="mono">{{ short(c.VAULT, 8, 6) }}</span>, visible in the explorer. Add from this page, with a wallet that has its own key: coins that come from an exchange or a contract belong to no balance.</template>
              <template v-else>Paid out by the vault, visible in the explorer with the address and the amount. A withdrawal from a private balance does not say whose it was.</template>
            </p>
          </section>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sh-balb { display: grid; gap: 10px; padding: 34px 30px 32px; }
.sh-num { display: block; font: 500 clamp(40px, 5vw, 68px)/1 var(--display); letter-spacing: -.06em; font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.sh-num i { font: 500 .34em var(--mono); letter-spacing: 0; color: var(--t3); }
.sh-hidden span { display: inline-block; filter: blur(14px); user-select: none; opacity: .7; }
.sh-sub { margin: 0; max-width: 56ch; font-size: 15px; line-height: 1.6; color: var(--t2); }
.sh-addr { display: flex; flex-wrap: wrap; gap: 0 12px; align-items: baseline; }
.sh-link { border: 0; background: none; padding: 8px 6px; margin: -8px -6px; color: var(--t2); font: 500 13px var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.sh-link.mono { font-family: var(--mono); font-size: 12.5px; }
.sh-link:hover { color: var(--t1); text-decoration-color: currentColor; }
.sh-link[disabled] { opacity: .5; cursor: not-allowed; }

.sh-book { list-style: none; margin: 0; padding: 0; max-height: 620px; overflow: auto; }
.sh-book > li { display: grid; grid-template-columns: 112px minmax(0, 1fr) auto; gap: 4px 18px; align-items: baseline; padding: 15px 26px; border-top: 1px solid var(--hair); }
.sh-book > li:first-child { border-top: 0; }
.sh-book time { font: 400 12.5px var(--mono); color: var(--t3); }
.sh-book b { font: 500 15px var(--font); color: var(--t1); }
.sh-book small { display: flex; flex-wrap: wrap; gap: 0 14px; margin-top: 2px; font-size: 13px; line-height: 1.5; color: var(--t3); }
.sh-rules a { color: var(--t1); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.sh-book a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.sh-amt { font: 500 18px var(--display); letter-spacing: -.028em; font-variant-numeric: tabular-nums; color: var(--t2); }
.sh-amt.plus { color: var(--t1); }
.sh-amt.off { font-size: 15px; color: var(--t3); }
.sh-list { margin: 3px 0; font-size: 13px; color: var(--t2); }
.sh-list summary { width: max-content; cursor: pointer; color: var(--t3); }
.sh-list ol { list-style: none; margin: 8px 0 6px; padding: 0; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
.sh-list li { display: flex; justify-content: space-between; gap: 14px; max-width: 360px; font-size: 12.5px; }

.sh-who { width: 100%; border-collapse: collapse; font-size: 14.5px; line-height: 1.55; }
.sh-who :is(th, td) { padding: 15px 26px 15px 0; text-align: left; vertical-align: top; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t2); font-weight: 400; white-space: normal; text-transform: none; letter-spacing: 0; }
.sh-who thead th { border-top: 0; font: 500 10.5px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.sh-who :is(th, td):first-child { width: 118px; padding-left: 26px; }
.sh-who tbody th { font: 500 14.5px/1.55 var(--font); color: var(--t1); }
.sh-who .hot b { font: 500 22px/1.1 var(--display); letter-spacing: -.035em; color: var(--t1); }

.sh-res { display: grid; gap: 18px; padding: 22px 26px 26px; }
.sh-res dl { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 26px; margin: 0; }
.sh-res dt { font-size: 13.5px; color: var(--t3); }
.sh-res dd { margin: 4px 0 0; font: 500 20px var(--display); letter-spacing: -.03em; font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.sh-res > p { margin: 0; max-width: 62ch; font-size: 14.5px; line-height: 1.62; color: var(--t2); }

.sh-rules { margin: 0; padding: 4px 26px 8px; }
.sh-rules > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 14px 0; border-top: 1px solid var(--hair); font-size: 14.5px; line-height: 1.6; }
.sh-rules > div:first-child { border-top: 0; }
.sh-rules dt { color: var(--t3); }
.sh-rules dd { margin: 0; color: var(--t2); }

.sh-ticket { align-self: start; position: sticky; top: 92px; gap: 0; }
.sh-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; margin: 0 0 20px; padding: 4px; border-radius: 999px; background: #eaf0e4; }
.sh-tabs button { height: 42px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 14.5px var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.sh-tabs button:hover { color: var(--t1); }
.sh-tabs button.on { background: #072e2b; color: #fff; }
.sh-tabs button[disabled] { cursor: default; }
.sh-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; width: 100%; max-width: none; margin: 0; }
.sh-to { display: grid; grid-template-columns: minmax(0, 1fr); gap: 7px; }
.sh-to > span { font: 500 10.5px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--t3); }
.sh-to input { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 13.5px var(--mono); }
.sh-to input:focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.sh-to input[disabled], .sh-in input[disabled] { opacity: .6; }
.sh-to small, .sh-hint { font-size: 13px; line-height: 1.5; color: var(--t3); }
.sh-form small.bad { color: var(--bad); }
.sh-leg { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; box-shadow: inset 0 0 0 1px transparent; transition: box-shadow .2s; }
.sh-leg:focus-within { box-shadow: inset 0 0 0 1px var(--t1); }
.sh-row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; font-size: 13.5px; color: var(--t3); }
.sh-max { display: inline-flex; gap: 8px; align-items: baseline; }
.sh-max b { font-weight: 500; font-size: 12.5px; color: var(--t2); }
.sh-in { display: flex; align-items: baseline; gap: 12px; margin-top: 8px; }
.sh-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--t1); font: 500 40px/1.15 var(--display); letter-spacing: -.055em; font-variant-numeric: tabular-nums; }
.sh-in input::placeholder { color: var(--t3); opacity: .45; }
.sh-in b { font: 500 15px var(--mono); color: var(--t3); }

.sh-lines-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 13.5px; color: var(--t3); }
.sh-lines-h b { font: 500 18px var(--display); letter-spacing: -.03em; color: var(--t1); }
.sh-lines { list-style: none; margin: 0; padding: 0; max-height: 380px; overflow: auto; border: 1px solid var(--border-strong); border-radius: 18px; background: #fff; }
.sh-lines li { display: grid; grid-template-columns: 30px minmax(0, 1fr) 92px 34px; align-items: center; border-top: 1px solid var(--hair); }
.sh-lines li:first-child { border-top: 0; }
.sh-lines i { padding-left: 12px; font: 400 11.5px var(--mono); color: var(--t3); }
.sh-lines input { width: 100%; min-width: 0; height: 44px; border: 0; background: none; outline: none; padding: 0 8px; color: var(--t1); font: 400 12.5px var(--mono); text-overflow: ellipsis; }
.sh-lines input:nth-of-type(2) { text-align: right; }
.sh-lines input:focus { background: #f1f5eb; }
.sh-lines button { grid-column: 4; height: 44px; border: 0; background: none; color: var(--t3); font-size: 18px; cursor: pointer; }
.sh-lines button:hover { color: var(--t1); }
.sh-lines small { grid-column: 2 / -1; padding: 0 8px 9px; font-size: 12.5px; line-height: 1.45; color: var(--bad); }
.sh-more-w { display: flex; gap: 22px; }
.sh-paste { display: grid; gap: 10px; }
.sh-paste textarea { width: 100%; padding: 13px 15px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 12.5px/1.6 var(--mono); resize: vertical; }
.sh-paste textarea:focus { outline: 0; border-color: var(--t1); }
.sh-paste > div { display: flex; flex-wrap: wrap; gap: 8px; }

.sh-facts { margin: 0; display: grid; font-size: 14px; }
.sh-facts div { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; padding: 9px 0; border-top: 1px solid var(--hair); }
.sh-facts dt { color: var(--t3); }
.sh-facts dd { margin: 0; color: var(--t1); font-size: 13.5px; }
.sh-way { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; align-items: baseline; padding: 16px 18px; border-radius: 16px; background: #f1f5eb; font-size: 13.5px; color: var(--t3); }
.sh-way b { font: 500 14.5px var(--font); color: var(--t1); }
.sh-way i { grid-column: 1 / -1; height: 3px; border-radius: 3px; background: #dbe4d4; overflow: hidden; }
.sh-way em { display: block; height: 100%; background: #0c5f5a; transition: width .6s; }
.sh-way em.busy { animation: sh-run 1.4s ease-in-out infinite; transform-origin: left; }
.sh-way a { color: var(--t2); text-underline-offset: 3px; }
@keyframes sh-run { 0% { opacity: .35; } 50% { opacity: 1; } 100% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .sh-way em.busy { animation: none; } }
.sh-held { padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: 13.5px; line-height: 1.55; }
.sh-held b { display: block; font-weight: 500; }
.sh-held p { margin: 6px 0 0; }
.sh-held strong { font-weight: 500; }
.sh-held .btn { margin-top: 12px; }
.sh-v1 { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; color: var(--t2); font-size: 13.5px; line-height: 1.55; }
.sh-v1 b { display: block; font: 500 15px var(--font); color: var(--t1); }
.sh-v1 p { margin: 6px 0 0; }
.sh-v1 strong { font-weight: 500; color: var(--t1); }
.sh-v1 .btn { margin-top: 14px; }
.sh-msg { margin: 0; padding: 14px 18px; border-radius: 16px; background: var(--fill-2); color: var(--t1); font-size: 13.5px; line-height: 1.55; overflow-wrap: anywhere; }
.sh-done { padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: 13.5px; line-height: 1.55; color: var(--t2); }
.sh-done b { font: 500 15px var(--font); color: var(--t1); }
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
  .sh-who :is(th, td) { padding: 13px 14px 13px 0; font-size: 14px; }
  .sh-who :is(th, td):first-child { width: 84px; padding-left: 18px; }
  .sh-leg { padding: 16px 16px 18px; }
  .sh-in input { font-size: 32px; }
  .sh-lines li { grid-template-columns: 26px minmax(0, 1fr) 74px 32px; }
}
@media (max-width: 440px) {
  .sh-to input { padding: 0 12px; font-size: 11.6px; letter-spacing: -.025em; }
}
</style>
