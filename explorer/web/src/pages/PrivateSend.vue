<script setup>
// Send privately (Testnet): transfers that the validators of the chain check and sign, without a transaction. The coins of
// all private balances lie in the private vault, an account of the chain itself; adding and withdrawing are visible on the
// chain, what happens in between is not (private-tx/, docs.oys.bio).
//
// What this page does not leave to the server (lib/private-tx-core.js, lib/private-tx-client.js):
//   - the address of the vault and the validators that sign are built into the page;
//   - requests are encrypted here to a key that two validators signed;
//   - the wallet signs exactly what moves, and "sent" is said only with a receipt two validators signed;
//   - a signed order is kept until its answer arrives and only ever sent again as it is: it cannot be paid twice;
//   - the key that opens the history is made here from a signature and stays in the memory of this tab.
//
// This is version 1. It ends when version 2 (Shielded.vue) opens: the page asks for that itself (lib/private-v2.js), says when it will be,
// and from then on it only leads there and shows the old history.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { getAddress } from 'viem';
import { PageHead, Loading } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, ensureChain, sendTransaction, signTypedData, rpcCall, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { store, loadStats, isTestnet, sym, copy } from '../lib/store.js';
import { short } from '../lib/format.js';
import { net, explorerHref } from '../lib/net.js';
import * as c from '../lib/private-tx-core.js';
import { privateClient, verdict } from '../lib/private-tx-client.js';
import { switchNotice, ENDED } from '../lib/private-switch.js';
import { v2, askV2 } from '../lib/private-v2.js';

const MIN = c.LIMITS.minAmount;
const FIRST = c.LIMITS.firstAmount;
const BATCH = c.keccak('VaultBatch(uint64,bytes32,bytes32,uint256)'); // the log of a payment out of the vault
const FEE = c.LIMITS.withdrawFee;
const MOST = c.LIMITS.maxRecipients;
const GAS_KEEP = 2n * 10n ** 15n;
const TABS = [['send', 'Send'], ['add', 'Add'], ['withdraw', 'Withdraw']];

const info = ref(null);
const loadError = ref('');
const me = ref(null); // { owner, balance, final, nonce, open, today, listed, problem }
const items = ref([]);
const older = ref(null); // where the next page of the history starts
const walletBal = ref(null);
const tab = ref('send');
const rows = ref([{ to: '', amount: '' }]);
const same = reactive({ on: false, amount: '' });
const paste = reactive({ open: false, text: '', problem: '' });
const out = reactive({ to: '', amount: '' });
const addAmount = ref('');
const busy = ref('');
const msg = ref('');
const badLine = reactive({ i: -1, text: '' });
const done = ref(null);
const held = ref(null); // a signed order whose answer is not known yet
const adding = ref(null); // { from, hash, amount, block }: a deposit that is on its way
const renewed = ref(false); // the balance is open with a key that was made for this visit only
const unfit = ref(false); // this wallet signs the same text in another way each time
const loose = ref(false); // and the page offers it a new key
const proof = reactive({ busy: false, error: '', result: null });
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
let client = null;
let reader = null; // of the account that is open; holds its history key

const S = computed(() => sym());
const notice = (/^(.*?\.) (.*)$/.exec(switchNotice()) || ['', '', '']).slice(1); // the first sentence, with the date, and the rest
const asked = ref(false); // whether version 2 is open is known, or its service took too long to say
const on = computed(() => !!(info.value && info.value.available));
const lower = (a) => String(a || '').trim().toLowerCase();
const who = (a) => short(getAddress(a), 8, 6);
const fmt = (v) => { const [i, f] = c.formatAmount(BigInt(v)).split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? `.${f}` : ''); };
const clock = (ts) => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// ---- what the service says ----
async function load() {
  try {
    const n = (store.stats || (await loadStats())).network;
    if (!c.NETWORKS[n.chainId]) { info.value = { available: false }; return; }
    client ||= privateClient({
      chainId: n.chainId, get: () => api('/private/info'), box: (box) => post('/private/box', { box }),
      ask: rpcCall, typed: (data) => signTypedData(JSON.stringify(data)),
    });
    const raw = await api('/private/info');
    if (!raw.available) { info.value = { available: false }; return; }
    info.value = { available: true, ...(await client.info()) };
    loadError.value = '';
  } catch (e) {
    if (!info.value || e.code === 'service' || e.code === 'clock') { info.value = null; loadError.value = e.message; }
  }
}

// ---- opening ----
async function ownKey() { // coins of a contract belong to nobody in the book, and a contract cannot sign an order
  const account = await connect();
  await ensureChain();
  if (!/^0x0*$/.test((await rpcCall('eth_getCode', [account, 'latest'])) || '0x')) throw new Error('This account is a contract (a smart wallet). A private balance needs an account with a key of its own.');
  return account;
}
async function open(renew = false) {
  busy.value = 'Check your wallet…';
  msg.value = '';
  loose.value = false;
  try {
    const account = await ownKey();
    const r = await client.open(account, (t) => { busy.value = `${t}…`; }, { renew: renew === true });
    if (wallet.account !== account) throw new Error('Your wallet uses another account now. Open it again.');
    reader = r;
    renewed.value = r.renewed;
    await refresh();
    await refreshWallet();
    if (done.value && done.value.added) done.value = null;
    if (!v2.open && me.value && me.value.balance === 0n && !items.value.length && tab.value !== 'add') setTab('add');
  } catch (e) {
    close(true);
    unfit.value = e.code === 'wallet';
    if (e.code === 'wallet' && e.empty) msg.value = `This address has no private balance. ${e.message}`;
    else if (e.code === 'wallet') loose.value = true;
    else msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
watch(() => v2.open, (yes) => {
  if (!yes) return;
  held.value = adding.value = done.value = null;
  msg.value = '';
  Object.assign(proof, { busy: false, error: '', result: null });
  clearForm();
});
function close(keep = false) { // keep: what was typed and a deposit on its way stay
  reader = null;
  me.value = null;
  renewed.value = false;
  items.value = [];
  older.value = null;
  walletBal.value = null;
  held.value = null;
  done.value = null;
  Object.assign(proof, { busy: false, error: '', result: null });
  msg.value = '';
  if (keep === true) return;
  adding.value = null;
  loose.value = unfit.value = false;
  clearForm();
}
let byPage = false; // the page empties the fields itself: a message stays
function clearForm() {
  rows.value = [{ to: '', amount: '' }];
  Object.assign(same, { on: false, amount: '' });
  Object.assign(paste, { open: false, text: '', problem: '' });
  Object.assign(out, { to: '', amount: '' });
  Object.assign(badLine, { i: -1, text: '' });
  addAmount.value = '';
  byPage = true;
  nextTick(() => { byPage = false; });
}
async function refresh() {
  const r = reader;
  if (!r) return;
  const [b, h] = await Promise.all([r.balance(), r.history()]);
  if (reader !== r) return; // closed, or another account, while the answer was on its way
  me.value = { owner: r.owner, ...b };
  // newer entries go on top of what was read already; a page in between would leave a hole, so then it starts again
  const known = items.value.length ? items.value[0].n : 0;
  const fresh = h.items.filter((x) => x.n > known);
  if (!known || fresh.length === h.items.length) { items.value = h.items; older.value = h.next; } else if (fresh.length) items.value = [...fresh, ...items.value];
}
async function more() {
  const r = reader;
  busy.value = 'Reading…';
  try {
    const h = await r.history(older.value);
    if (reader !== r) return;
    items.value = [...items.value, ...h.items];
    older.value = h.next;
  } catch (e) { msg.value = walletError(e); } finally { busy.value = ''; }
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
  if (reader ? a !== reader.owner : adding.value ? a !== adding.value.from : unfit.value) close();
  else if (!reader) { walletBal.value = null; if (tab.value === 'add') refreshWallet(); }
});
async function sameAccount() {
  if ((await connect()) !== reader.owner) throw new Error('Your wallet uses another account now. Open its balance first.');
  return reader.owner;
}

// ---- the form ----
function setTab(k) {
  if (held.value) return;
  tab.value = k;
  clearForm();
  msg.value = '';
  done.value = null;
  loose.value = false;
  if (k === 'add') refreshWallet();
}
const touched = () => { if (byPage || busy.value || held.value) return; msg.value = ''; done.value = null; Object.assign(badLine, { i: -1, text: '' }); };
watch([rows, same, out, addAmount], touched, { deep: true });

const many = computed(() => rows.value.length > 1);
const amountOf = (r) => c.parseAmount(same.on && many.value ? same.amount : r.amount);
const self = computed(() => (me.value ? me.value.owner : undefined));
// every line with what is wrong with it; a line that is still empty is not an error yet
const lines = computed(() => {
  const seen = new Map();
  return rows.value.map((r, i) => {
    const a = lower(r.to);
    const amount = amountOf(r);
    const blank = !a && (!String(r.amount).trim() || (same.on && many.value));
    let bad = a ? c.recipientProblem(r.to, { self: self.value }) : '';
    if (!bad && a && seen.has(a)) bad = `The same address as on line ${seen.get(a) + 1}.`;
    if (a && !seen.has(a)) seen.set(a, i);
    const typed = same.on && many.value ? same.amount : r.amount;
    if (!bad && String(typed).trim() && !(same.on && many.value)) bad = c.amountProblem(amount);
    if (badLine.i === i) bad = badLine.text;
    return { amount, blank, bad, ready: !bad && !!a && amount !== null && !c.amountProblem(amount) };
  });
});
const problems = computed(() => lines.value.filter((l) => l.bad).length);
const ready = computed(() => lines.value.length > 0 && lines.value.every((l) => l.ready));
const total = computed(() => lines.value.reduce((n, l) => n + (l.amount || 0n), 0n));
const list = computed(() => rows.value.map((r, i) => [lower(r.to), String(lines.value[i].amount)]));
const listCode = computed(() => (many.value && ready.value ? c.listHash(list.value) : ''));
const addRow = () => { if (rows.value.length < MOST) rows.value.push({ to: '', amount: '' }); };
const dropRow = (i) => { rows.value.splice(i, 1); if (!rows.value.length) rows.value.push({ to: '', amount: '' }); if (rows.value.length < 2) same.on = false; };
const dropBad = () => { rows.value = rows.value.filter((r, i) => !lines.value[i].bad && !lines.value[i].blank); if (!rows.value.length) addRow(); };

// "address, amount" on every line, as Multi-Send takes it; spaces, tabs and semicolons work as well
function useList() {
  const text = paste.text.split(/\r?\n/).map((l) => l.replace(/"/g, '').trim()).filter(Boolean);
  if (text.length && !/0x/i.test(text[0]) && /addr|wallet|recipient/i.test(text[0])) text.shift(); // the heading of a table
  paste.problem = '';
  if (!text.length) { paste.problem = 'There is no address in this list.'; return; }
  const add = text.map((l) => { const [to, ...rest] = l.split(/[\s,;]+/).filter(Boolean); return { to: to || '', amount: rest.join(' ') }; });
  const before = rows.value.filter((r) => r.to.trim() || String(r.amount).trim());
  if (before.length + add.length > MOST) { paste.problem = `At most ${MOST} wallets in one send; this would be ${before.length + add.length}.`; return; }
  rows.value = [...before, ...add];
  if (add.every((r) => !r.amount)) { same.on = rows.value.length > 1; }
  Object.assign(paste, { open: false, text: '', problem: '' });
}
async function readFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 100_000) { paste.problem = 'This file is too large for a list of 200 wallets.'; return; }
  paste.text = await f.text();
}

const outBad = computed(() => (out.to.trim() ? c.recipientProblem(out.to) : ''));
const outSelf = computed(() => !outBad.value && !!out.to.trim() && lower(out.to) === self.value);
const addMax = computed(() => (walletBal.value !== null && walletBal.value > GAS_KEEP ? ((walletBal.value - GAS_KEEP) / c.GWEI) * c.GWEI : 0n));
const outMax = computed(() => {
  if (!me.value) return 0n;
  const b = me.value.balance > FEE ? me.value.balance - FEE : 0n;
  const day = BigInt(me.value.today.withdraw);
  return b < day ? b : day;
});
const ADD = c.LIMITS.minDeposit; // less than this would lie in the vault and belong to nobody
const decimals = (text) => (String(text).includes(',') ? 'Use a point: 1.5, not 1,5' : 'Use digits, at most 9 decimals');
const action = computed(() => {
  const no = (label) => ({ ok: false, label });
  if (!hasWallet()) return no('Install a wallet to open it');
  if (busy.value) return no(busy.value);
  if (!me.value && tab.value !== 'add') return { ok: true, label: 'Open my balance', run: open };
  if (held.value) return { ok: true, label: 'Ask again', run: deliver };
  if (info.value.state === 'stopped') return no('Stopped: nothing can be sent or added');
  if (info.value.state === 'paused' && tab.value !== 'add') return no('Paused at the moment');
  if (info.value.state === 'waiting' && tab.value !== 'add') return no('Waiting for another validator');
  if (tab.value === 'add') {
    const a = c.parseAmount(addAmount.value);
    if (adding.value) return no('Waiting for your last one first');
    if (!me.value && unfit.value) return no('Not with this wallet');
    if (!addAmount.value) return no('Enter an amount');
    if (a === null) return no(decimals(addAmount.value));
    if (a < ADD) return no(`At least ${fmt(ADD)} ${S.value}`);
    if (walletBal.value !== null && a > addMax.value) return no('Not enough in your wallet');
    return { ok: true, label: `Add ${fmt(a)} ${S.value}`, run: add };
  }
  if (!me.value.balance) return { ok: true, label: 'Add coins first', run: () => setTab('add') };
  if (tab.value === 'withdraw') {
    const a = c.parseAmount(out.amount);
    if (!out.to.trim()) return no('Enter the address');
    if (outBad.value) return no('Check the address');
    if (!out.amount) return no('Enter an amount');
    if (a === null) return no(decimals(out.amount));
    if (a < MIN) return no(`At least ${fmt(MIN)} ${S.value}`);
    if (a + FEE > me.value.balance) return no('Not enough in your balance');
    if (a > outMax.value || me.value.today.withdrawals < 1) return no('More than can leave today');
    return { ok: true, label: `Withdraw ${fmt(a)} ${S.value}`, run: () => move(withdrawal) };
  }
  if (!many.value) {
    const [r] = rows.value, [l] = lines.value;
    if (!r.to.trim()) return no('Enter the address');
    if (c.recipientProblem(r.to, { self: self.value })) return no('Check the address');
    if (!r.amount) return no('Enter an amount');
    if (l.amount === null) return no(decimals(r.amount));
    if (l.amount < MIN) return no(`At least ${fmt(MIN)} ${S.value}`);
  } else {
    if (problems.value) return no(problems.value === 1 ? 'One line needs a look' : `${problems.value} lines need a look`);
    if (same.on && c.amountProblem(c.parseAmount(same.amount))) return no('Enter the amount for each');
    if (!ready.value) return no('Fill in every line');
  }
  if (total.value > me.value.balance) return no('Not enough in your balance');
  if (me.value.today.orders < 1 || me.value.today.recipients < rows.value.length) return no('That is all you can send today');
  return { ok: true, label: many.value ? `Send ${fmt(total.value)} ${S.value} to ${rows.value.length} wallets` : `Send ${fmt(total.value)} ${S.value}`, run: () => move(transfer) };
});
async function go() {
  if (!action.value.ok) return;
  msg.value = '';
  done.value = null;
  await action.value.run();
}

// ---- an order: signed once, handed over until it is clear what happened to it ----
const transfer = (t) => (many.value ? c.sendManyOrder({ ...t, recipients: list.value }) : c.sendOrder({ ...t, to: list.value[0][0], amount: list.value[0][1] }));
const withdrawal = (t) => c.withdrawOrder({ ...t, to: lower(out.to), amount: c.parseAmount(out.amount), fee: FEE });
async function move(make) {
  const r = reader;
  busy.value = 'Check your wallet…';
  try {
    const from = await sameAccount();
    const b = await r.balance(); // the number of the next order, read this moment
    if (client.counted(from, b.nonce)) { refresh().catch(() => {}); throw new Error('The service refused your last order, but it has counted an order of yours since then. Look at your history before you sign again: it may have been carried out.'); }
    const order = make({ from, nonce: b.nonce, now: client.time() });
    const signature = await client.sign(order);
    if (reader !== r) return; // closed while the wallet was open: the signed order is dropped, it was never sent
    held.value = { order, signature, again: false, heard: false };
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
  if (held.value) await deliver();
}
async function deliver() {
  const h = held.value;
  const { order } = h;
  busy.value = order.type === 'withdraw' ? 'Asking for the payout…' : 'Sending…';
  const t0 = performance.now();
  try {
    const a = await client.submit(h, { again: h.again });
    if (held.value !== h) return;
    h.again = true;
    h.heard ||= a.heard === true;
    if (a.state === 'final') {
      held.value = null;
      clearForm();
      done.value = { order, seconds: (performance.now() - t0) / 1000, signers: a.signers.length };
      await refresh().catch(() => {});
    } else msg.value = `${h.heard ? 'One validator has it, the second has not signed yet.' : 'No answer yet. It is not clear whether the order arrived.'} Ask again sends the same signed order, so it can never be paid twice.`;
  } catch (e) {
    if (held.value !== h) return;
    held.value = null;
    if (Number.isSafeInteger(e.line) && order.type === 'many') Object.assign(badLine, { i: e.line, text: e.message });
    msg.value = Number.isSafeInteger(e.line) && order.type === 'many' ? `Line ${e.line + 1}: ${e.message} Nothing was sent.` : walletError(e);
    await refresh().catch(() => {});
  } finally {
    busy.value = '';
  }
}

// ---- adding: an ordinary transaction to the vault ----
async function add() {
  const value = c.parseAmount(addAmount.value);
  let from = null;
  const gone = () => wallet.account !== from; // another account now: nothing more is said about this one
  busy.value = 'Check your wallet…';
  try {
    from = reader ? await sameAccount() : await ownKey();
    const hash = await sendTransaction({ to: c.VAULT, value, expect: from });
    addAmount.value = '';
    adding.value = { from, hash, amount: value, block: 0 };
    busy.value = 'Waiting for the block…';
    const rc = await waitForReceipt(hash, { isStopped: gone });
    if (gone()) return;
    if (!rc) { adding.value = null; throw new Error('The transaction is not in a block yet. It is added to your balance once it is, also when this page is closed.'); }
    if (rc.status !== '0x1') { adding.value = null; throw new Error('The transaction failed. Only its gas fee was paid.'); }
    adding.value = { ...adding.value, block: Number(rc.blockNumber) };
    refreshWallet();
  } catch (e) {
    if (!from || !gone()) msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
const head = ref(0);
const addSteps = computed(() => (adding.value && adding.value.block && info.value ? Math.max(0, Math.min(info.value.confirmations, head.value - adding.value.block)) : 0));

// ---- is the money there ----
async function checkMine() {
  const r = reader;
  Object.assign(proof, { busy: true, error: '', result: null });
  try {
    await refresh();
    await load();
    await ensureChain();
    for (let i = 0; ; i++) {
      if (reader !== r) return;
      const s = me.value.listed;
      if (me.value.problem) throw new Error(me.value.problem);
      if (!s) throw new Error(info.value.problem || 'The first count is made a few minutes after the start.');
      const at = '0x' + s.block.toString(16);
      const read = async (block) => BigInt(await rpcCall('eth_getBalance', [c.VAULT, block]));
      const left = await rpcCall('eth_getLogs', [{ address: c.VAULT, topics: [BATCH], fromBlock: at, toBlock: 'latest' }]).then((l) => l.filter((x) => BigInt(x.blockNumber) > BigInt(s.block)).reduce((n, x) => n + BigInt('0x' + x.data.slice(130, 194)), 0n), () => null);
      const coins = { then: await read(at).catch(() => null), now: await read('latest'), left };
      const all = await since(r, s.amount === null ? 0 : s.at);
      if (reader !== r) return;
      const v = verdict({ ...me.value, ...all, coins, now: client.time(), show: (x) => `${fmt(x)} ${S.value}`, when: clock });
      if (v.unsure && i < 2) { await new Promise((ok) => setTimeout(ok, 3000)); await refresh(); continue; } // an entry can come a moment after the balance
      proof.result = v;
      return;
    }
  } catch (e) {
    if (reader === r) proof.error = walletError(e);
  } finally {
    proof.busy = false;
  }
}

// the history back to an entry that is older than the sum (0: all of it)
async function since(r, at) {
  const entries = [...items.value];
  let next = older.value;
  for (let i = 0; i < 10 && next && !(entries.at(-1)?.at < at); i++) { const h = await r.history(next); entries.push(...h.items); next = h.next; }
  return { entries, complete: !next || entries.at(-1)?.at < at };
}

// ---- what is shown of the history ----
const waitingOut = computed(() => new Map((me.value ? me.value.open : []).map((w) => [w.order, w])));
const TITLE = {
  sent: (e) => (e.order.type === 'many' ? `To ${e.order.recipients.length} wallets` : `To ${who(e.order.to)}`),
  received: (e) => `From ${who(e.from)}`,
  added: (e) => (e.count > 1 ? `Added from your wallet, ${e.count} times` : 'Added from your wallet'),
  withdrawal: (e) => `Withdrawal to ${who(e.order.to)}`,
  paid: (e) => `Paid out to ${who(e.to)}`,
  opening: () => 'Balance from before',
  closed: () => 'An entry that cannot be opened',
};
const title = (e) => { try { return TITLE[e.kind](e); } catch { return 'An entry that cannot be read'; } };
const sign = (e) => (['received', 'added', 'opening'].includes(e.kind) ? '+' : ['sent', 'withdrawal'].includes(e.kind) ? '−' : '');
const moved = (e) => (e.kind === 'sent' ? c.totalOf(e.order) : e.kind === 'withdrawal' ? BigInt(e.order.amount) + BigInt(e.order.fee) : e.amount ? BigInt(e.amount) : null);
function saveReceipt(e) {
  const { verified, problem, n, ...entry } = e;
  const url = URL.createObjectURL(new Blob([JSON.stringify(entry, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `private-${e.kind}-${e.at}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let timer = null;
let beats = 0;
async function beat() {
  if (document.hidden) return;
  beats++;
  if (adding.value) head.value = Number(await rpcCall('eth_blockNumber', []).catch(() => head.value));
  const moving = !!adding.value || waitingOut.value.size > 0;
  if (beats % 5 === 0) await Promise.all([load(), v2.open ? null : askV2()]);
  if (reader && !busy.value && !held.value && (moving || beats % 3 === 0)) await refresh();
  // several deposits within some seconds are one entry, with the transaction and the block of the last one
  const a = adding.value;
  const there = a && a.block && (reader ? items.value.some((x) => x.kind === 'added' && (lower(x.tx) === lower(a.hash) || x.block >= a.block)) : addSteps.value >= info.value.confirmations);
  if (there) {
    adding.value = null;
    done.value = { added: a.amount };
    refreshWallet();
  }
}
onMounted(async () => {
  const slow = new Promise((r) => { setTimeout(r, 4000); });
  await Promise.all([load().then(() => Promise.race([askV2(), slow])).finally(() => { asked.value = true; }), restoreAccount().catch(() => {})]);
  timer = setInterval(() => beat().catch(() => {}), 4000);
});
onBeforeUnmount(() => { clearInterval(timer); close(); });
</script>

<template>
  <div>
    <PageHead art="private" v-if="v2.open" :crumbs="['Send privately']" title="Send privately." quiet="Now with proofs."
      sub="Private transactions go on as version 2: your device makes a proof, and the validators do not see who pays whom or how much." />
    <PageHead art="private" v-else :crumbs="['Send privately']" title="Send privately." quiet="Nothing to find in the explorer."
      :sub="`Sign once and ${S} arrives in about a second, without a gas fee and without a transaction. Only the sender and the receiver can read a transfer afterwards.`" />
    <div class="wrap desk pg-wrap">
      <section v-if="v2.open" class="card pg-na ps-ended" data-test="ps-ended"><Spot k="done" />
        <div>
          <h3>Version 1 has ended</h3>
          <p>{{ ENDED }}</p>
          <RouterLink class="btn primary" to="/shielded" data-test="ps-to-v2">Open private transfers</RouterLink>
        </div>
      </section>
      <p v-else-if="isTestnet() && switchNotice()" class="notice warn" data-test="ps-switch"><b>{{ notice[0] }}</b> {{ notice[1] }}</p>
      <template v-if="v2.open && (!info || !on)">
        <p v-if="info || loadError" class="ps-quiet" data-test="ps-no-history">The history of version 1 cannot be read at the moment: its service does not answer.</p>
      </template>
      <div v-else-if="loadError" class="notice err" data-test="ps-error"><b>This page could not load.</b> {{ loadError }}</div>
      <Loading v-else-if="!info || (!v2.open && !asked)" />
      <section v-else-if="!on" class="card pg-na" data-test="ps-closed"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'Not running here yet' : 'On the testnet only' }}</h3>
          <p v-if="isTestnet()">Come back later.</p>
          <p v-else>This version works with test coins only.</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/private`">Open it on the testnet</a>
        </div>
      </section>

      <template v-else>
        <template v-if="!v2.open">
        <p class="notice warn" data-test="ps-notice"><b>Testnet, test coins without value.</b> The validators check a transfer at the moment it is sent and do not keep a readable copy. They are all run by OysBio today. Audited internally; an external audit will be commissioned once funding is available.</p>
        <p v-if="info.state === 'stopped'" class="notice err" data-test="ps-stopped"><b>Stopped.</b> The validators have seen something that does not fit, and nothing moves until an operator has looked at it. Your balance and history can be read. Do not add coins.</p>
        <p v-else-if="info.state === 'paused'" class="notice err" data-test="ps-paused"><b>Paused.</b> Balances are kept and can be read. Sending and withdrawing go on when the validators have finished their check.</p>
        <p v-else-if="info.state === 'waiting'" class="notice warn" data-test="ps-waiting"><b>Waiting for another validator.</b> Two have to sign everything, and at the moment that does not work. Balances are kept. Sending and withdrawing go on as soon as it does.</p>
        <p v-if="info.limited && info.state === 'open'" class="notice warn" data-test="ps-limited"><b>Withdrawals are slower at the moment.</b> One of the validators is away. Until it is back, at most 100 {{ S }} a day leave the vault for everybody together, {{ fmt(info.limited.left) }} {{ S }} more until {{ clock(info.limited.until) }}. A large withdrawal is paid in parts. Private sends are not touched by it.</p>
        <p v-if="info.pause" class="notice warn" data-test="ps-vault-paused"><b>The vault is paused on the chain.</b> Nothing can leave it until about {{ clock(info.pause.until) }}. Withdrawals wait and are paid after that. Private sends are not touched by it.</p>
        <p v-if="info.problem" class="notice err"><b>The last signed sum is not right.</b> {{ info.problem }} Do not add coins.</p>
        </template>
        <div class="pg-deal ps-open" :class="{ 'ps-past': v2.open }">
          <div class="pg-col">
            <section v-if="!v2.open" class="card ps-bal" aria-label="Private balance">
              <div class="card-h"><h2>Private balance</h2><button v-if="me" type="button" class="ps-link" data-test="ps-lock" @click="close">Close</button><span v-else class="tag-r">Closed</span></div>
              <div class="ps-balb">
                <template v-if="me">
                  <b class="ps-num" data-test="ps-balance">{{ fmt(me.balance) }} <i>{{ S }}</i></b>
                  <p class="ps-sub">Of <span class="mono">{{ who(me.owner) }}</span>, read with a key that only your wallet can make.</p>
                  <p v-if="renewed" class="ps-sub" data-test="ps-renewed">Your wallet signs differently each time, so this key works until you leave this page. Entries sealed to an older key cannot be opened any more.</p>
                  <p v-if="me.final !== me.balance" class="ps-sub" data-test="ps-not-final">{{ me.balance > me.final ? `${fmt(me.balance - me.final)} ${S} of it is not final yet` : 'The last change is not final yet' }}: another validator has not signed it yet.</p>
                </template>
                <template v-else>
                  <b class="ps-num ps-hidden" aria-label="Hidden until you open it"><span aria-hidden="true">0,000.00 {{ S }}</span></b>
                  <p class="ps-sub">Open it with a signature from your wallet. The first time there are three: the same text twice, to see that your wallet can open the balance again later, and one for the key. They cost nothing and move nothing.</p>
                </template>
              </div>
              <ul v-if="waitingOut.size" class="ps-way-list" data-test="ps-open">
                <li v-for="w in me.open" :key="w.order"><span>{{ fmt(w.left) }} {{ S }} to {{ who(w.to) }}</span><small>{{ w.left === w.amount ? 'is on its way out' : `is still to come, of ${fmt(w.amount)}` }}</small></li>
              </ul>
            </section>

            <section v-if="v2.open && !me" class="card" data-test="ps-past">
              <div class="card-h"><h2>History of version 1</h2><span class="tag-r">Closed</span></div>
              <div class="ps-pastb">
                <p>It is kept encrypted for its owner. Open it with a signature from your wallet; it costs nothing and moves nothing.</p>
                <button type="button" class="btn" :disabled="!!busy || !hasWallet()" data-test="ps-past-open" @click="open()">{{ busy || (hasWallet() ? 'Open my history' : 'Install a wallet to open it') }}</button>
                <p v-if="msg || loose" class="ps-msg" role="alert" data-test="ps-past-msg">{{ loose ? 'This wallet signs the same text in another way each time, so a history from an earlier visit cannot be opened again.' : msg }}</p>
              </div>
            </section>
            <section v-if="me" class="card">
              <div class="card-h"><h2>{{ v2.open ? 'History of version 1' : 'History' }}</h2><button v-if="v2.open" type="button" class="ps-link" data-test="ps-lock" @click="close">Close</button><span v-else class="tag-r">opened on this device</span></div>
              <p v-if="!items.length && v2.open" class="pg-empty" data-test="ps-empty"><Spot k="empty" /><b>No entries</b>This address has no history of version 1.</p>
              <p v-else-if="!items.length" class="pg-empty" data-test="ps-empty"><Spot k="empty" /><b>Nothing here yet</b>Add coins from this wallet, or let somebody send you some.</p>
              <ul v-else class="ps-book" data-test="ps-book">
                <li v-for="e in items" :key="e.n" :data-kind="e.kind" :data-verified="e.verified">
                  <time>{{ e.at ? clock(e.at) : '' }}</time>
                  <div>
                    <b>{{ title(e) }}</b>
                    <details v-if="e.kind === 'sent' && e.order.type === 'many'" class="ps-list">
                      <summary>Show them</summary>
                      <ol><li v-for="[a, v] in e.order.recipients" :key="a"><span class="mono">{{ who(a) }}</span><span class="mono">{{ fmt(v) }}</span></li></ol>
                    </details>
                    <small v-if="!e.verified" class="bad">{{ e.problem }}</small>
                    <small v-else>
                      <template v-if="e.kind === 'withdrawal'">{{ waitingOut.has(e.receipt.order) ? 'on its way' : 'left the balance' }}</template>
                      <a v-else-if="e.tx" :href="explorerHref(`/tx/${e.tx}`)" target="_blank" rel="noopener">transaction</a>
                      <template v-else-if="e.kind !== 'opening'">no transaction</template>
                      <button type="button" class="ps-link" title="The receipt the validators signed" @click="saveReceipt(e)">receipt</button>
                    </small>
                  </div>
                  <span class="ps-amt" :class="{ plus: sign(e) === '+', off: !sign(e) }">{{ moved(e) === null ? '' : `${sign(e)}${fmt(moved(e))}` }}</span>
                </li>
              </ul>
              <div v-if="older" class="ps-more"><button type="button" class="btn" :disabled="!!busy" data-test="ps-more" @click="more">Older entries</button></div>
            </section>

            <template v-if="!v2.open">
            <section class="card">
              <div class="card-h"><h2>Who can read what</h2></div>
              <table class="ps-who">
                <thead><tr><th></th><th>In the explorer</th><th>At the validators</th></tr></thead>
                <tbody>
                  <tr class="hot"><th scope="row">Send</th><td><b>Nothing</b></td><td>Checked when it is sent, then kept encrypted for the sender and the receiver</td></tr>
                  <tr><th scope="row">Balance</th><td>Nothing</td><td>Known to them at all times: they check every transfer against it</td></tr>
                  <tr><th scope="row">Add</th><td>Your address, the amount, the time</td><td>The same</td></tr>
                  <tr><th scope="row">Withdraw</th><td>The receiving address, the amount, the time</td><td>Checked when you ask, then the same as everybody</td></tr>
                </tbody>
              </table>
              <p class="pg-cap">Adding and withdrawing are visible on the chain with their amounts. The same amount going in and out soon after can be connected by anybody.</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>Is the money there?</h2><span v-if="info.statement" class="tag-r">block {{ info.statement.block.toLocaleString('en-US') }}</span></div>
              <div v-if="info.statement" class="ps-res">
                <dl>
                  <div><dt>Coins in the vault</dt><dd data-test="ps-vault">{{ fmt(info.statement.held) }} {{ S }}</dd></div>
                  <div><dt>Owed to everybody</dt><dd data-test="ps-owed">{{ fmt(info.statement.owed) }} {{ S }}</dd></div>
                </dl>
                <p>Every 10 minutes the validators sign this sum together with a fingerprint of all balances. Your device checks that your balance is in it, and your wallet that the coins are on the chain. It shows nothing about anybody else, and it cannot show that nobody was left out.</p>
                <p v-if="info.unassigned > 0n" data-test="ps-unassigned">{{ fmt(info.unassigned) }} {{ S }} in the vault belong to no balance: they came from contracts or exchanges, or were too small to be credited.</p>
                <div class="ps-prove">
                  <button type="button" class="btn" :disabled="!me || proof.busy" data-test="ps-check" @click="checkMine">{{ proof.busy ? 'Checking…' : me ? 'Check my balance' : 'Open your balance to check it' }}</button>
                  <a :href="explorerHref(`/address/${c.VAULT}`)" target="_blank" rel="noopener">The vault in the explorer</a>
                </div>
                <div v-if="proof.result" class="ps-ok" :class="{ bad: proof.result.bad }" role="status" data-test="ps-proof" :data-ok="!proof.result.bad">
                  <p v-for="l in proof.result.lines" :key="l.head" :class="{ fine: l.ok }"><b>{{ l.head }}</b> {{ l.text }}</p>
                </div>
                <p v-if="proof.error" class="ps-ok bad" role="status" data-test="ps-proof-error">{{ proof.error }}</p>
              </div>
              <p v-else class="pg-empty">The first sum is signed a few minutes after the start.</p>
            </section>

            <section class="card">
              <div class="card-h"><h2>What OysBio can do</h2></div>
              <dl class="ps-rules">
                <div><dt>Alone</dt><dd>Every transfer and every payout needs the signatures of most validators, and each of them checks deposits with a chain node of its own. The blocks of the testnet itself are made by OysBio alone, so OysBio controls the test chain.</dd></div>
                <div><dt>Together</dt><dd>All of them are run by OysBio on the testnet, so you trust OysBio to keep the book right. Your receipts show what was signed.</dd></div>
                <div><dt>Pause</dt><dd>Sending and withdrawing can be paused. One validator alone can also pause the vault on the chain, for three days at most and not again for a week after that. After the server that puts the transfers in order was restored from another one they stay paused until the book has been checked.</dd></div>
                <div><dt>The vault</dt><dd>The chain itself limits it: in 24 hours at most 1,000 {{ S }} or a quarter of the coins can leave, whichever is more, and never above 50,000.</dd></div>
                <div><dt>Records</dt><dd>Entries stay encrypted for their owner as long as the service runs. An entry for a wallet that never opened a private balance waits until it does; until then the validators could read it. The web server keeps the internet address and time of requests for 14 days, not what is in them.</dd></div>
              </dl>
            </section>

            <section class="card">
              <div class="card-h"><h2>The rules</h2></div>
              <dl class="ps-rules">
                <div><dt>Optional</dt><dd data-test="ps-optional">This is an optional service next to the chain. OYS itself stays a transparent coin, and every transaction on the chain is public. Nobody uses the service unless they open it.</dd></div>
                <div><dt>Send</dt><dd>Free, from {{ fmt(MIN) }} {{ S }} for each wallet, or {{ fmt(FIRST) }} {{ S }} for one that has no private balance yet, to at most {{ MOST }} wallets in one go: all of them are paid or none. It cannot be undone. {{ info.limits.ordersPerDay }} sends and {{ info.limits.recipientsPerDay.toLocaleString('en-US') }} recipients a day, 100,000 recipients for everybody together. That number gets smaller when the servers run short of room.</dd></div>
                <div><dt>Receive</dt><dd>Nothing to set up. Whoever has the key of the address opens this page with an ordinary wallet and finds the coins. A wallet that signs the same text in another way each time, as some wallets without a seed phrase do, cannot keep a history here.</dd></div>
                <div><dt>Add</dt><dd>Smallest amount to add: {{ fmt(ADD) }} {{ S }}. Less than that is credited to nobody. Counted after {{ info.confirmations }} blocks, about a minute.</dd></div>
                <div><dt>Withdraw</dt><dd>{{ fmt(FEE) }} {{ S }} fee, {{ info.limits.withdrawalsPerDay }} withdrawals and {{ fmt(info.limits.withdrawPerDay) }} {{ S }} a day, to an address that is not a contract. When more wants to leave than the chain lets out in a day, or while one of the validators is away, it is paid in parts. Days end at 00:00 UTC.</dd></div>
              </dl>
            </section>
            </template>
          </div>

          <section v-if="!v2.open" class="card iv pg-act ps-ticket" data-test="ps-form" aria-label="Move coins">
            <div class="ps-tabs" role="tablist" aria-label="What to do">
              <button v-for="[k, label] in TABS" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="{ on: tab === k }" :disabled="!!busy || !!held" :data-test="`ps-tab-${k}`" @click="setTab(k)">{{ label }}</button>
            </div>
            <form class="ps-form" novalidate @submit.prevent="go">
              <!-- one wallet -->
              <template v-if="tab === 'send' && !many">
                <label class="ps-to">
                  <span>To</span>
                  <input v-model="rows[0].to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :disabled="!!busy || !!held" data-test="ps-to">
                  <small v-if="lines[0].bad && rows[0].to" class="bad" data-test="ps-to-bad">{{ lines[0].bad }}</small>
                  <small v-else>If this wallet never opened a private balance, the validators could read this entry until it does.</small>
                </label>
                <div class="ps-leg">
                  <div class="ps-row"><span>Amount</span><span v-if="me" class="ps-max">up to <b class="mono">{{ fmt(me.balance) }}</b><button v-if="me.balance > 0n" type="button" class="ps-link" :disabled="!!busy || !!held" data-test="ps-max" @click="rows[0].amount = c.formatAmount(me.balance)">Max</button></span></div>
                  <div class="ps-in"><input v-model="rows[0].amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="ps-amount"><b>{{ S }}</b></div>
                </div>
              </template>

              <!-- several wallets -->
              <template v-else-if="tab === 'send'">
                <div class="ps-lines-h"><b>{{ rows.length }} wallets</b><label><input v-model="same.on" type="checkbox" :disabled="!!busy || !!held" data-test="ps-same"> Same amount for each</label></div>
                <label v-if="same.on" class="ps-leg ps-each"><span>Each gets</span><span class="ps-in"><input v-model="same.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :disabled="!!busy || !!held" data-test="ps-each"><b>{{ S }}</b></span></label>
                <ol class="ps-lines" data-test="ps-lines">
                  <li v-for="(r, i) in rows" :key="i" :class="{ bad: lines[i].bad }">
                    <i>{{ i + 1 }}</i>
                    <input v-model="r.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :aria-label="`Address ${i + 1}`" :disabled="!!busy || !!held" :data-test="`ps-line-to-${i}`">
                    <input v-if="!same.on" v-model="r.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount ${i + 1}`" :disabled="!!busy || !!held" :data-test="`ps-line-amount-${i}`">
                    <button type="button" :aria-label="`Remove line ${i + 1}`" :disabled="!!busy || !!held" @click="dropRow(i)">×</button>
                    <small v-if="lines[i].bad" :data-test="`ps-line-bad-${i}`">{{ lines[i].bad }}</small>
                  </li>
                </ol>
                <button v-if="problems > 1" type="button" class="ps-link" :disabled="!!busy || !!held" data-test="ps-drop-bad" @click="dropBad">Remove the {{ problems }} lines that cannot be used</button>
              </template>

              <div v-if="tab === 'send'" class="ps-more-w">
                <button type="button" class="ps-link" :disabled="!!busy || !!held || rows.length >= MOST" data-test="ps-add-row" @click="addRow">Add a wallet</button>
                <button type="button" class="ps-link" :disabled="!!busy || !!held" data-test="ps-paste" @click="paste.open = !paste.open">{{ paste.open ? 'Close the list' : 'Paste a list' }}</button>
              </div>
              <div v-if="tab === 'send' && paste.open" class="ps-paste">
                <textarea v-model="paste.text" rows="5" spellcheck="false" aria-label="One wallet and amount on each line" :placeholder="'0x1111…1111, 1.5\n0x2222…2222, 20'" data-test="ps-paste-text" />
                <div><button type="button" class="btn sm" :disabled="!paste.text.trim()" data-test="ps-paste-use" @click="useList">Use this list</button><label class="btn sm ps-file">Open a CSV file<input type="file" accept=".csv,.txt,text/csv,text/plain" @change="readFile"></label></div>
                <small v-if="paste.problem" class="bad" role="alert" data-test="ps-paste-bad">{{ paste.problem }}</small>
              </div>
              <dl v-if="tab === 'send' && many && me" class="ps-facts" data-test="ps-sum">
                <div><dt>Together</dt><dd class="mono" data-test="ps-total">{{ fmt(total) }} {{ S }}</dd></div>
                <div><dt>Left in your balance</dt><dd class="mono" data-test="ps-left">{{ total <= me.balance ? `${fmt(me.balance - total)} ${S}` : 'not enough' }}</dd></div>
                <div v-if="listCode"><dt>Code of this list</dt><dd><button type="button" class="ps-link mono" title="Copy" data-test="ps-code" @click="copy(listCode)">{{ short(listCode, 10, 8) }}</button></dd></div>
              </dl>
              <small v-if="tab === 'send' && many" class="ps-hint"><template v-if="listCode">Your wallet shows the number of wallets, the sum and this code as “list”. </template>Each wallet sees only its own line; two who compare their receipts can see that they were paid together. If one of them never opened a private balance, the validators could read its line until it does.</small>

              <!-- adding -->
              <div v-if="tab === 'add'" class="ps-leg">
                <div class="ps-row"><span>From your wallet</span><span v-if="walletBal !== null" class="ps-max">up to <b class="mono">{{ fmt(addMax) }}</b><button v-if="addMax > 0n" type="button" class="ps-link" :disabled="!!busy" @click="addAmount = c.formatAmount(addMax)">Max</button></span></div>
                <div class="ps-in"><input v-model="addAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy" data-test="ps-add-amount"><b>{{ S }}</b></div>
              </div>
              <small v-if="tab === 'add'" class="ps-hint" data-test="ps-add-first">Smallest amount to add: {{ fmt(ADD) }} {{ S }}. Less than that is credited to nobody. <template v-if="!me"><button type="button" class="ps-link" :disabled="!!busy" data-test="ps-open-first" @click="open()">Open your balance</button> first to see whether your wallet can keep a history here.</template></small>
              <div v-if="adding" class="ps-way" role="status" data-test="ps-adding">
                <b>{{ fmt(adding.amount) }} {{ S }} on its way in</b>
                <span>{{ adding.block ? `block ${addSteps} of ${info.confirmations}` : 'waiting for the block' }}</span>
                <i><em :style="{ width: `${(addSteps / info.confirmations) * 100}%` }"></em></i>
                <a :href="explorerHref(`/tx/${adding.hash}`)" target="_blank" rel="noopener">transaction</a>
              </div>

              <!-- withdrawing -->
              <template v-if="tab === 'withdraw'">
                <label class="ps-to">
                  <span>To this address on the chain</span>
                  <input v-model="out.to" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="0x…" maxlength="60" :disabled="!!busy || !!held" data-test="ps-out-to">
                  <small v-if="outBad" class="bad">{{ outBad }}</small>
                  <small v-else-if="outSelf">This is the wallet of this balance: anybody can connect the two.</small>
                  <small v-else>An address of your own. An exchange may not notice coins that come from the vault.</small>
                </label>
                <div class="ps-leg">
                  <div class="ps-row"><span>They receive</span><span v-if="me" class="ps-max">up to <b class="mono">{{ fmt(outMax) }}</b><button v-if="outMax > 0n" type="button" class="ps-link" :disabled="!!busy || !!held" @click="out.amount = c.formatAmount(outMax)">Max</button></span></div>
                  <div class="ps-in"><input v-model="out.amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0" :aria-label="`Amount of ${S}`" :disabled="!!busy || !!held" data-test="ps-out-amount"><b>{{ S }}</b></div>
                </div>
                <dl v-if="me && c.parseAmount(out.amount)" class="ps-facts">
                  <div><dt>Fee</dt><dd class="mono">{{ fmt(FEE) }} {{ S }}</dd></div>
                  <div><dt>Leaves your balance</dt><dd class="mono" data-test="ps-out-total">{{ fmt(c.parseAmount(out.amount) + FEE) }} {{ S }}</dd></div>
                </dl>
              </template>

              <div v-if="held && !busy" class="ps-held" role="status" data-test="ps-held"><b>Not confirmed yet</b>{{ fmt(c.totalOf(held.order)) }} {{ S }} {{ held.order.type === 'many' ? `to ${held.order.recipients.length} wallets` : `to ${who(held.order.to)}` }}</div>
              <button type="submit" class="btn primary pg-cta" :disabled="!action.ok" data-test="ps-go">{{ action.label }}</button>
              <p v-if="msg" class="ps-msg" role="alert" data-test="ps-msg">{{ msg }}</p>
              <div v-if="loose && !busy" class="ps-held" role="alert" data-test="ps-loose">
                <b>This wallet cannot keep a history here</b>
                <p>It signs the same text in another way each time, so the key of this visit would not open anything on the next one. Use a wallet with an ordinary key, and do not add coins with this one.</p>
                <p>Is there a private balance on this address already? A new key opens it, to send or to withdraw. <strong>Entries from before can never be opened again</strong>, and the next visit needs a new key once more.</p>
                <button type="button" class="btn sm" data-test="ps-renew" @click="open(true)">Open it with a new key</button>
              </div>
              <div v-if="done" class="ps-done" role="status" data-test="ps-done"><Spot k="done" sm />
                <template v-if="done.added"><b>{{ fmt(done.added) }} {{ S }} added</b><p v-if="me">You can send it now.</p><p v-else>It is in your private balance in a moment. <button type="button" class="ps-link" :disabled="!!busy" data-test="ps-open-added" @click="open()">Open it</button> to send.</p></template>
                <template v-else-if="done.order.type === 'withdraw'"><b>{{ fmt(done.order.amount) }} {{ S }} will go to {{ who(done.order.to) }}</b><p>{{ info.pause ? 'It leaves the vault when the pause on the chain is over.' : info.limited ? 'One of the validators is away, so it can be paid in parts over several days.' : 'It leaves the vault in about a minute, or in parts and later when the limit of the chain for 24 hours is used up.' }} This page can be closed.</p></template>
                <template v-else><b>{{ fmt(c.totalOf(done.order)) }} {{ S }} sent to {{ done.order.type === 'many' ? `${done.order.recipients.length} wallets` : who(done.order.to) }}</b><p>Signed by the validators in {{ done.seconds.toFixed(1) }} seconds. No transaction was made: tell them to open this page.</p></template>
              </div>
            </form>
            <p class="pg-small ps-foot">
              <template v-if="tab === 'send'">You sign who gets how much. Nobody can change it, and nobody can take it back.</template>
              <template v-else-if="tab === 'add'">An ordinary transaction to the vault <span class="mono">{{ short(c.VAULT, 8, 6) }}</span>, visible in the explorer. Add from this page, with a wallet that has its own key: coins that come from an exchange or a contract belong to no balance and are lost.</template>
              <template v-else>Paid out by the vault, visible in the explorer with the address and the amount. It does not name you.</template>
            </p>
          </section>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ps-balb { display: grid; gap: 10px; padding: 34px 30px 32px; }
.ps-num { display: block; font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.ps-num i { font: 500 .34em var(--mono); letter-spacing: 0; color: var(--t3); }
.ps-hidden span { display: inline-block; filter: blur(14px); user-select: none; opacity: .7; }
.ps-sub { margin: 0; max-width: 52ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.ps-link { border: 0; background: none; padding: 8px 6px; margin: -8px -6px; color: var(--t2); font: 500 var(--fs-small) var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.ps-link.mono { font-family: var(--mono); font-size: var(--fs-mono); }
.ps-link:hover { color: var(--t1); text-decoration-color: currentColor; }
.ps-link[disabled] { opacity: .5; cursor: not-allowed; }
.ps-way-list { list-style: none; margin: 0; padding: 0 30px 22px; display: grid; gap: 6px; }
.ps-way-list li { display: flex; flex-wrap: wrap; gap: 0 .5em; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t1); }
.ps-way-list small { font-size: inherit; color: var(--t3); }

/* the history: when, what, how much */
.ps-book { list-style: none; margin: 0; padding: 0; max-height: 620px; overflow: auto; }
.ps-book > li { display: grid; grid-template-columns: 112px minmax(0, 1fr) auto; gap: 4px 18px; align-items: baseline; padding: 15px 26px; border-top: 1px solid var(--hair); }
.ps-book > li:first-child { border-top: 0; }
.ps-book time { font: 400 var(--fs-mono) var(--mono); color: var(--t3); }
.ps-book b { font: 500 var(--fs-body) var(--font); color: var(--t1); }
.ps-book small { display: flex; flex-wrap: wrap; gap: 0 14px; margin-top: 2px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.ps-book small.bad { color: var(--bad); }
.ps-book small .ps-link { font-size: var(--fs-small); font-weight: 400; color: var(--t3); }
.ps-book a, .ps-prove a { color: var(--t2); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 3px; }
.ps-amt { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; color: var(--t2); }
.ps-amt.plus { color: var(--t1); }
.ps-amt.off { font-size: var(--fs-body); color: var(--t3); }
.ps-list { margin: 3px 0; font-size: var(--fs-small); color: var(--t2); }
.ps-list summary { width: max-content; cursor: pointer; color: var(--t3); }
.ps-list ol { list-style: none; margin: 8px 0 6px; padding: 0; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
.ps-list li { display: flex; justify-content: space-between; gap: 14px; max-width: 360px; font-size: var(--fs-small); }
.ps-more { padding: 16px 26px 20px; border-top: 1px solid var(--hair); }

/* after the end of version 1: where it goes on, and the old history in one column */
.ps-past { grid-template-columns: minmax(0, 1fr) !important; }
.ps-pastb { display: grid; justify-items: start; gap: 16px; padding: 24px 26px 28px; }
.ps-pastb p { margin: 0; max-width: 62ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.ps-quiet { margin: 12px 26px 16px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }

.ps-who { width: 100%; border-collapse: collapse; font-size: var(--fs-small); line-height: var(--lh-small); }
.ps-who :is(th, td) { padding: 15px 26px 15px 0; text-align: left; vertical-align: top; border: 0; border-top: 1px solid var(--hair); background: none; color: var(--t2); font-weight: 400; white-space: normal; text-transform: none; letter-spacing: 0; }
.ps-who thead th { border-top: 0; font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ps-who :is(th, td):first-child { width: 118px; padding-left: 26px; }
.ps-who tbody th { font: 500 var(--fs-small)/var(--lh-small) var(--font); color: var(--t1); }
.ps-who .hot b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }

.ps-res { display: grid; gap: 18px; padding: 22px 26px 26px; }
.ps-res dl { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 26px; margin: 0; }
.ps-res dt { font-size: var(--fs-small); color: var(--t3); }
.ps-res dd { margin: 4px 0 0; font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; }
.ps-res > p { margin: 0; max-width: 62ch; font-size: var(--fs-body); line-height: var(--lh-body); color: var(--t2); }
.ps-prove { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px; font-size: var(--fs-small); }
.ps-ok { display: grid; gap: 8px; padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.ps-ok p { margin: 0; }
.ps-ok b { font-weight: 500; color: var(--t1); }
.ps-res > .ps-ok.bad { background: var(--bad-soft); color: var(--bad); }
.ps-ok.bad b { color: var(--bad); }
.ps-ok.bad .fine { color: var(--t2); }
.ps-ok.bad .fine b { color: var(--t1); }

.ps-rules { margin: 0; padding: 4px 26px 8px; }
.ps-rules > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 14px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); }
.ps-rules > div:first-child { border-top: 0; }
.ps-rules dt { color: var(--t3); }
.ps-rules dd { margin: 0; color: var(--t2); }

/* the ticket, on ivory */
.ps-ticket { align-self: start; position: sticky; top: 92px; gap: 0; }
.ps-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; margin: 0 0 20px; padding: 4px; border-radius: 999px; background: #eaf0e4; }
.ps-tabs button { height: 42px; border: 0; border-radius: 999px; background: none; color: var(--t2); font: 500 var(--fs-small) var(--font); cursor: pointer; transition: color .2s, background-color .2s; }
.ps-tabs button:hover { color: var(--t1); }
.ps-tabs button.on { background: #072e2b; color: #fff; }
.ps-tabs button[disabled] { cursor: default; }
.ps-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; width: 100%; max-width: none; margin: 0; }
.ps-to { display: grid; grid-template-columns: minmax(0, 1fr); gap: 7px; }
.ps-to > span { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ps-to input { width: 100%; min-width: 0; height: 50px; padding: 0 16px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small) var(--mono); }
.ps-to input:focus { outline: 0; border-color: var(--t1); box-shadow: 0 0 0 4px var(--brand-soft); }
.ps-to input[disabled], .ps-in input[disabled] { opacity: .6; }
.ps-to small, .ps-hint { font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.ps-form small.bad { color: var(--bad); }
.ps-leg { padding: 18px 20px 20px; border-radius: 20px; background: #f1f5eb; box-shadow: inset 0 0 0 1px transparent; transition: box-shadow .2s; }
.ps-leg:focus-within { box-shadow: inset 0 0 0 1px var(--t1); }
.ps-row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; font-size: var(--fs-small); color: var(--t3); }
.ps-max { display: inline-flex; gap: 8px; align-items: baseline; }
.ps-max b { font-weight: 500; font-size: var(--fs-small); color: var(--t2); }
.ps-max .ps-link { color: var(--t1); font-size: var(--fs-small); }
.ps-in { display: flex; align-items: baseline; gap: 12px; margin-top: 8px; }
.ps-in input { flex: 1; min-width: 0; border: 0; background: none; outline: none; padding: 0; color: var(--t1); font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; }
.ps-in input::placeholder { color: var(--t3); opacity: .45; }
.ps-in b { font: 500 var(--fs-body) var(--mono); color: var(--t3); }
.ps-each { display: flex; align-items: baseline; justify-content: space-between; gap: 18px; padding: 14px 18px; font-size: var(--fs-small); color: var(--t3); }
.ps-each .ps-in { margin: 0; flex: 0 1 220px; }
.ps-each .ps-in input { font-size: var(--fs-h3); text-align: right; }

/* several wallets: one line each */
.ps-lines-h { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: var(--fs-small); color: var(--t2); }
.ps-lines-h b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); color: var(--t1); }
.ps-lines-h label { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.ps-lines-h input { width: 16px; height: 16px; accent-color: #072e2b; }
.ps-lines { list-style: none; margin: 0; padding: 0; max-height: 380px; overflow: auto; border: 1px solid var(--border-strong); border-radius: 18px; background: #fff; }
.ps-lines li { display: grid; grid-template-columns: 30px minmax(0, 1fr) 92px 34px; align-items: center; border-top: 1px solid var(--hair); }
.ps-lines li:first-child { border-top: 0; }
.ps-lines i { padding-left: 12px; font: 400 var(--fs-mono) var(--mono); color: var(--t3); }
.ps-lines input { width: 100%; min-width: 0; height: 44px; border: 0; background: none; outline: none; padding: 0 8px; color: var(--t1); font: 400 var(--fs-small) var(--mono); text-overflow: ellipsis; }
.ps-lines input:nth-of-type(2) { text-align: right; }
.ps-lines input:focus { background: #f1f5eb; }
.ps-lines input:first-of-type:last-of-type { grid-column: 2 / 4; }
.ps-lines button { grid-column: 4; height: 44px; border: 0; background: none; color: var(--t3); font-size: var(--fs-h3); cursor: pointer; }
.ps-lines button:hover { color: var(--t1); }
.ps-lines small { grid-column: 2 / -1; padding: 0 8px 9px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--bad); }
.ps-more-w { display: flex; gap: 22px; }
.ps-paste { display: grid; gap: 10px; }
.ps-paste textarea { width: 100%; padding: 13px 15px; border-radius: 15px; border: 1px solid var(--border-strong); background: #fff; color: var(--t1); font: 400 var(--fs-small)/var(--lh-small) var(--mono); resize: vertical; }
.ps-paste textarea:focus { outline: 0; border-color: var(--t1); }
.ps-paste > div { display: flex; flex-wrap: wrap; gap: 8px; }
.ps-file { position: relative; overflow: hidden; cursor: pointer; }
.ps-file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }

.ps-facts { margin: 0; display: grid; font-size: var(--fs-small); }
.ps-facts div { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; padding: 9px 0; border-top: 1px solid var(--hair); }
.ps-facts dt { color: var(--t3); }
.ps-facts dd { margin: 0; color: var(--t1); font-size: var(--fs-small); }
.ps-way { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; align-items: baseline; padding: 16px 18px; border-radius: 16px; background: #f1f5eb; font-size: var(--fs-small); color: var(--t3); }
.ps-way b { font: 500 var(--fs-small) var(--font); color: var(--t1); }
.ps-way i { grid-column: 1 / -1; height: 3px; border-radius: 3px; background: #dbe4d4; overflow: hidden; }
.ps-way em { display: block; height: 100%; background: #0c5f5a; transition: width .6s; }
.ps-way a { color: var(--t2); text-underline-offset: 3px; }
.ps-held { padding: 14px 18px; border-radius: 16px; background: var(--warn-soft); color: var(--warn); font-size: var(--fs-small); line-height: var(--lh-small); }
.ps-held b { display: block; font-weight: 500; }
.ps-held p { margin: 6px 0 0; }
.ps-held strong { font-weight: 500; }
.ps-held .btn { margin-top: 12px; }
.ps-msg { margin: 0; padding: 14px 18px; border-radius: 16px; background: var(--fill-2); color: var(--t1); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.ps-done { padding: 16px 18px; border-radius: 16px; background: var(--ok-soft); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.ps-done b { font: 500 var(--fs-body) var(--font); color: var(--t1); }
.ps-done p { margin: 3px 0 0; }
.ps-foot { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--hair); }

@media (max-width: 1020px) {
  .ps-open > .pg-col { display: contents; }
  .ps-open > .pg-col > * { order: 3; }
  .ps-open > .pg-col > .ps-bal { order: 2; }
  .ps-ticket { order: 1; position: static; }
}
@media (max-width: 720px) {
  .ps-balb { padding: 26px 18px 24px; }
  .ps-pastb { padding: 20px 18px 22px; }
  .ps-quiet { margin: 10px 18px 14px; }
  .ps-way-list { padding: 0 18px 18px; }
  .ps-book > li { grid-template-columns: minmax(0, 1fr) auto; padding: 14px 18px; }
  .ps-book time { grid-column: 1 / -1; }
  .ps-more { padding: 14px 18px 18px; }
  .ps-res { padding: 18px; }
  .ps-res dl { grid-template-columns: minmax(0, 1fr); }
  .ps-rules { padding: 2px 18px 6px; }
  .ps-rules > div { grid-template-columns: minmax(0, 1fr); gap: 3px; padding: 13px 0; }
  .ps-who :is(th, td) { padding: 13px 14px 13px 0; font-size: var(--fs-small); }
  .ps-who :is(th, td):first-child { width: 84px; padding-left: 18px; }
  .ps-leg { padding: 16px 16px 18px; }
  .ps-in input { font-size: var(--fs-h2); }
  .ps-lines li { grid-template-columns: 26px minmax(0, 1fr) 74px 32px; }
}
/* the whole address stays visible on a phone: its last characters are what people compare */
@media (max-width: 440px) {
  .ps-to input { padding: 0 12px; font-size: var(--fs-body); letter-spacing: var(--ls-body); }
}
</style>
