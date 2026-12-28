<script setup>
// OysBio Names (docs/oysbio-names.md): a name of 5 to 10 characters (a-z and 0-9) for a wallet, such as "yourname", that
// people can remember and send to. Since contract 1.3.0 every name is an NFT (ERC-721): it can be transferred or sold.
// The first name of a wallet is free and gasless (the wallet signs, the free relay pays the gas) and renews free once a
// period for the wallet that registered it (contract 1.6.0: one free renewal per wallet per period; a free name received
// from someone else does not renew free: its holder keeps it by paying the fee once with makePermanent before it
// expires, or it runs out). Each further name costs the contract's fee (1,000 OYS) once, paid from the wallet itself; a
// bought name never expires and is never renewed.
// Look up any name or address without a wallet, with the history of a name (registrations, renewals, transfers). The page
// always shows the address a name points to: the name is a help, the address is what counts.
// Contract 1.5.0 and later (internal review IR-1..IR-5): a name is free while the wallet has no primary name; a
// received name never becomes the primary name by itself ("Make primary" does that); the reservation carries the
// wallet's off-chain Commit signature (the relay counts it against the wallet only then); the Register signature binds
// the reservation secret (only when the server says registerSignsSecret, so a 1.4.0 contract still gets its own
// format); and "Cancel unused signatures" sends useNonce, which voids every name signature not used yet.
// Review NR3 (24 Dec 2026): Mainnet note for OysBio Wallet releases that refuse Names signatures (NR3-01); a free renewal
// the relay refuses (409) asks before the wallet pays the network fee (NR3-04); the registration waits two blocks after
// its reservation and retries at most 3 times (NR3-06); the reservation work uses the relay's day and clock, at most 24 bits (NR3-07).
// Round 3 (24 Dec 2026): the relay registers one gasless name per wallet (held.relayFree false: the wallet registers
// itself, still free of the fee, and pays the gas); the look-up warns about held names that look almost the same and
// about a name that changed hands in the last 90 days (OYS-1158, 1159, 1161).
// Speed (24 Dec 2026): both proofs of work run on Web Workers, one per core (at most 8), the reservation's work at the
// same time as the name's; the name's work starts in the background once a free name is checked available for the
// connected wallet, so the button often finds it done. The page shows the time it expects from this device's speed.
// Contract 1.6.0 (24 Dec 2026): "Renew, free" shows only for the wallet that registered the name (held: renewsFree); any
// holder of a free name that has not expired can make it permanent for exactly the fee (makePermanent, from the wallet
// itself, after a question in the page); refusals of the contract read as plain English (NotRegistrant, RemintSameBlock,
// BadSeed and the others), decoded from the revert data the wallet passes on.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { decodeErrorResult, encodeFunctionData, formatEther, parseEther } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, signTypedData, sendTransaction, rpcCall, waitForReceipt, walletError, walletKind } from '../lib/wallet.js';
import { chainName, sym } from '../lib/store.js';
import { startPow } from '../lib/names-pow-pool.js';
import { short } from '../lib/format.js';
import { forgetName } from '../lib/oys-names.js';
import { pqFromApi } from '../lib/pq-core.js';
import { NAMES_ABI, nameTokenId, normalizeName, isValidName, isReservedName, nameDifficulty, nameCommitment, newSecret, namesTypedData, suggestAlternatives, suggestionCandidates, isPermanentExpiry, NAME_MIN, NAME_MAX } from '../lib/names.js';

const route = useRoute();
const info = ref(null);
const error = ref('');
const held = ref(null); // { names: [{ name, expiry, grace, primary, permanent }], primary, registrationFee, fee, freeRenewalFrom }
const wish = ref('');
const check = ref(null); // { name, status, owner, conflict }
const alts = ref([]);
const busy = ref('');
const progress = ref(0);
const eta = ref(0); // seconds the shown work is expected to take still, from this device's measured speed
// the name's proof of work started early (in the background) or for the current registration: { key, name, handle }
let pre = null;
const preState = ref(null); // { key, name, eta, done }
let shown = null; // the work whose progress the page shows
const running = new Set();
const msg = ref('');
const done = ref(null); // { text, txHash }
const look = ref('');
const found = ref(null);
const history = ref(null);
const lookMsg = ref('');
// the transfer form: name, the address typed, the address typed again, and the step (1 enter, 2 confirm)
const tf = ref(null);
// keeping a free name for good (contract 1.6.0): the page asks before the wallet pays the fee once (NR3-04); also opened
// when the relay refuses a free renewal (409: this wallet did not register the name)
const renewAsk = ref(null); // { name, owner, received }
// the relay's clock minus this device's, in seconds, measured when GET /api/names answered (NR3-07)
const skew = ref(0);
const clockOff = computed(() => Math.abs(skew.value) > 600);
const nowSec = () => Math.floor(Date.now() / 1000 + skew.value);
// a wallet refused a Names signature as "not for the names contract of this network" (OysBio Wallet before Mainnet Names)
const sigRefused = ref(false);
const MAINNET_ID = 69797;
const MAX_WORK_BITS = 24;
const verAtLeast = (v, want) => {
  const a = String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
  const b = want.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; }
  return true;
};
// OysBio Wallet releases before 0.10.15 do not sign Names requests of the Mainnet names contract 1.6.0 (NR3-01)
const oldOysWallet = computed(() => {
  void wallet.account;
  if (!info.value || Number(info.value.chainId) !== MAINNET_ID) return false;
  const k = walletKind();
  return !!k && k.oysbio && !verAtLeast(k.version, '0.10.15');
});
const mainNote = computed(() => !!info.value && Number(info.value.chainId) === MAINNET_ID && (oldOysWallet.value || sigRefused.value));
const NOT_THIS_CONTRACT = /not for the names contract of this network/i;
function failed(e) {
  if (NOT_THIS_CONTRACT.test(String((e && (e.message || e.shortMessage)) || ''))) sigRefused.value = true;
  msg.value = namesError(e);
}
// the refusals of the names contract in plain English (the wallet passes the revert data on in e.data or deeper)
const REVERTS = {
  NotRegistrant: () => 'Only the wallet that registered this name renews it free. A name received from someone else is kept by paying the fee once to make it permanent before it expires; otherwise it runs out on its expiry date.',
  RemintSameBlock: () => 'This name was given up in this same block. Wait a few seconds and try again.',
  BadSeed: () => 'The names contract refused one of the names copied from the earlier registry.',
  NotHolder: () => 'This wallet does not hold this name.',
  NameExpired: () => 'This name has expired. A free name can be made permanent only before its expiry date.',
  Permanent: () => 'This name never expires (its fee was paid once); it needs no renewal.',
  WrongPayment: (a) => `The names contract asks for exactly ${coins(formatEther(BigInt(a[0])))}. Nothing was paid.`,
  NotFreeYet: (a) => `The free renewal of this wallet opens on ${dateOf(Number(a[0]))}.`,
  NameTaken: () => 'This name is taken.',
  LookAlikeTaken: () => 'A name that looks the same is taken.',
  ReservedName: () => 'This name is reserved. Pick another one.',
  InvalidName: () => `${NAME_MIN} to ${NAME_MAX} characters: a-z and 0-9 only.`,
  WeakProofOfWork: () => 'The work for this name did not match the chain any more (the name changed or a new period began). Try again.',
  CommitTooNew: () => 'The reservation is still too new. Wait a few seconds and try again.',
  CommitExpired: () => 'The reservation has expired. Start again.',
  NoCommit: () => 'No reservation was found for this name. Start again.',
  FeeTransferFailed: () => 'The fee could not be paid to the fee vault. Nothing changed. Try again later.',
};
function revertData(e) {
  const seen = new Set();
  const out = [];
  const walk = (x, depth) => {
    if (!x || depth > 5 || seen.has(x)) return;
    if (typeof x === 'string') { if (/^0x[0-9a-fA-F]{8}/.test(x)) out.push(x); return; }
    if (typeof x !== 'object') return;
    seen.add(x);
    for (const k of ['data', 'error', 'cause', 'originalError', 'info']) walk(x[k], depth + 1);
  };
  walk(e, 0);
  // a wallet that only writes the data into its message
  for (const m of String((e && e.message) || '').match(/0x[0-9a-fA-F]{8,}/g) || []) out.push(m);
  return out;
}
function namesError(e) {
  for (const data of revertData(e)) {
    try {
      const r = decodeErrorResult({ abi: NAMES_ABI, data });
      if (REVERTS[r.errorName]) return REVERTS[r.errorName](r.args || []);
    } catch { /* not a names refusal */ }
  }
  return walletError(e);
}

const name = computed(() => normalizeName(wish.value));
const shape = computed(() => {
  if (!name.value) return '';
  if (!isValidName(name.value)) return `${NAME_MIN} to ${NAME_MAX} characters: a-z and 0-9 only.`;
  if (isReservedName(name.value)) return 'This name is reserved. Pick another one.';
  return '';
});
const days = (t) => Math.max(0, Math.ceil((t - Date.now() / 1000) / 86400));
// a bought name (contract 1.4.0 and later), or a free one made permanent for the fee (1.6.0), never expires: the relay
// says permanent: true and expiry: null; never a Date for it
const forever = (n) => !!n && (n.permanent === true || isPermanentExpiry(n.expiry));
const dateOf = (t) => (Number.isFinite(Number(t)) && t && !isPermanentExpiry(t) ? new Date(Number(t) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const coins = (x) => `${Number(x).toLocaleString('en-US')} ${sym()}`;
// a further name costs the fee once: the wallet already holds one (registered or in its grace period)
const paid = computed(() => !!held.value && Number(held.value.registrationFee) > 0);
const price = computed(() => (info.value ? coins(info.value.fee) : ''));
// any free name renews free, one free renewal per wallet per period (from freeRenewalFrom), also in its grace period
const freeRenewal = (n) => !!held.value && !forever(n) && Date.now() / 1000 >= held.value.freeRenewalFrom;
// contract 1.6.0: only the wallet that registered a free name renews it free (held: renewsFree false for any other
// holder; missing or null with an older contract or when the server could not read it: the button stays)
const renewsFree = (n) => !forever(n) && n.renewsFree !== false;
// contract 1.6.0: the holder of a free name that has not expired makes it permanent for exactly the fee
const canKeep = (n) => !!info.value && info.value.makePermanent === true && !forever(n) && !n.grace;
// contract 1.5.0 and later: the Register signature covers the secret, the price follows the primary name, useNonce exists
const v15 = computed(() => !!info.value && (info.value.registerSignsSecret === true || /^(1\.([5-9]|\d\d)|[2-9]|\d\d)\./.test(String(info.value.version || ''))));
// names this wallet holds but none of them is its primary name (received or bought ones): say what that means
const noPrimary = computed(() => v15.value && !!held.value && held.value.names.length > 0 && !held.value.names.some((x) => x.primary));
// the gasless relay registers one name per wallet: false when this wallet had a name before (it registers itself, free
// of the fee, paying the gas); null or missing: the server does not say (an older server), the relay is tried
const selfFree = computed(() => !!held.value && !paid.value && held.value.relayFree === false);
// B5 (hybrid accounts, docs/hybrid-pq-accounts.md 8.11): the gasless relay sends registerFor/renewFor/releaseFor with the
// wallet's signature, which the contract checks with ecrecover. For a hybrid account ecrecover gives nothing, so the relay
// cannot act for it: the wallet sends commit/register/renew/release itself (no fee for a first name, gas applies).
const myPq = ref(null);
const hybrid = computed(() => !!(myPq.value && myPq.value.active && myPq.value.enrolled && wallet.account && myPq.value.address.toLowerCase() === wallet.account.toLowerCase()));
watch(() => wallet.account, async (a) => {
  myPq.value = null;
  if (!a) return;
  const got = pqFromApi(await api(`/pq-account/${a}`).catch(() => null), a);
  if (wallet.account === a) myPq.value = got;
}, { immediate: true });

async function loadMine() {
  held.value = null;
  if (!wallet.account || !info.value || !info.value.available) return;
  const a = wallet.account;
  const r = await api(`/names/held?address=${a}`).catch(() => null);
  if (wallet.account === a) held.value = r || { names: [], primary: '', registrationFee: '0', fee: info.value.fee, freeRenewalFrom: 0 };
}
onMounted(async () => {
  try {
    const t0 = Date.now();
    info.value = await api('/names');
    const st = info.value && info.value.relay && Number(info.value.relay.serverTime);
    if (st > 0) skew.value = st - (t0 + Date.now()) / 2000;
  } catch (e) {
    error.value = e.message;
    return;
  }
  await restoreAccount().catch(() => {});
  await loadMine();
  if (route.query.name) { look.value = String(route.query.name); lookup(); }
});
watch(() => wallet.account, loadMine);

let seq = 0;
watch(name, () => {
  check.value = null;
  alts.value = [];
  done.value = null;
  msg.value = '';
  const n = name.value;
  const my = ++seq;
  if (!n || shape.value) return;
  setTimeout(async () => {
    if (my !== seq) return;
    try {
      const r = await api(`/names/status?names=${encodeURIComponent(n)}`);
      if (my !== seq) return;
      check.value = { name: n, ...r.names[n] };
      if (check.value.status !== 'available') {
        // one request for the first 12 candidates, then the first three free ones
        const list = suggestionCandidates(n).slice(0, 12);
        const s = list.length ? await api(`/names/status?names=${list.map(encodeURIComponent).join(',')}`) : { names: {} };
        if (my === seq) alts.value = await suggestAlternatives(n, (x) => !!(s.names[x] && s.names[x].status === 'available'), 3);
      }
    } catch (e) {
      if (my === seq) msg.value = e.message;
    }
  }, 350);
});
const statusText = computed(() => {
  const c = check.value;
  if (!c) return '';
  if (c.status === 'available') return paid.value ? `Available, ${price.value}.` : 'Available, free.';
  if (c.status === 'active') return `Taken by ${short(c.owner, 6, 4)}.`;
  if (c.status === 'grace') return 'Taken: in its grace period, it may still be renewed.';
  if (c.status === 'lookalike') return `Looks the same as ${c.conflict}, which is taken.`;
  if (c.status === 'reserved') return 'Reserved.';
  return 'Not a valid name.';
});

async function signed(kind, fields) {
  const owner = await connect();
  const { nonce } = await api(`/names/nonce?owner=${owner}`);
  const deadline = nowSec() + 3600;
  const td = namesTypedData(kind, { chainId: info.value.chainId, contract: info.value.contract, owner, nonce, deadline, ...fields });
  const types = { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...td.types };
  const json = JSON.stringify({ ...td, types }, (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const sig = await signTypedData(json);
  return { owner, deadline, sig };
}
// the reservation's off-chain signature (no nonce, no gas): the relay counts the reservation against this wallet only
// with it (review IR-3); without it the request counts against the connection alone
async function signCommit(owner, commitment) {
  const w = info.value.relay && info.value.relay.commitWork;
  if (w && Number(w.bits) > MAX_WORK_BITS) throw new Error(`The relay asks for more reservation work (${w.bits} bits) than this page does (at most ${MAX_WORK_BITS}). Nothing was signed. Try again later.`);
  const deadline = nowSec() + 3600;
  const td = namesTypedData('commit', { chainId: info.value.chainId, contract: info.value.contract, commitment, owner, deadline });
  const types = { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...td.types };
  const json = JSON.stringify({ ...td, types }, (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const sig = await signTypedData(json);
  // the relay's own proof of work on the reservation where it asks for one (Mainnet; security review SR-01)
  if (!w || !w.bits) return { deadline, sig };
  // the relay's day (UTC, from its clock), not this device's: a device clock that is off no longer breaks the work
  const rel = info.value.relay;
  const day = Number(rel.serverTime) > 0 ? Math.floor(nowSec() / 86400) : Number.isFinite(Number(w.utcDay)) ? Number(w.utcDay) : Math.floor(Date.now() / 86400000);
  // on Web Workers, while the name's own work goes on
  const h = pow({ kind: 'commit', commitment, owner, chainId: info.value.chainId, contract: info.value.contract, bits: Math.min(MAX_WORK_BITS, Number(w.bits)), day, round: 0 });
  const workNonce = await waitWork(h);
  return { deadline, sig, workDay: day, workNonce: workNonce.toString() };
}
async function finish(owner, txHash, text) {
  busy.value = 'confirming';
  const r = await waitForReceipt(txHash);
  if (r && r.status && r.status !== '0x1') throw new Error('The chain refused this transaction. Nothing changed.');
  forgetName(owner);
  done.value = { text, txHash };
  await loadMine();
}
async function relay(body, text) {
  // a registration right after its reservation may be a block too early for the relay's node: the same signed request
  // is sent again a few seconds later (nothing was spent; the signature is not used up by a refusal)
  let r;
  // at most 3 sends: the relay counts each against its hourly limit (NR3-06); register() already waits two blocks
  for (let i = 0; ; i++) {
    try { r = await post('/names/relay', body); break; } catch (e) {
      if (i >= 2 || !/still too new/.test(String(e && e.message))) throw clockHint(e);
      await new Promise((ok) => setTimeout(ok, 4000));
    }
  }
  await finish(body.owner, r.txHash, text);
}
// a refused deadline or reservation signature while this device's clock is off: say so (NR3-07)
function clockHint(e) {
  const t = String((e && e.message) || '');
  if (clockOff.value && /expire within 24 hours|Sign the reservation|deadline|expired/i.test(t)) {
    return new Error(`${t} The clock of this device is about ${Math.round(Math.abs(skew.value) / 60)} minutes ${skew.value > 0 ? 'behind' : 'ahead'}: set the date and time to automatic and try again.`);
  }
  return e;
}
// the wallet waits until the chain is two blocks past the reservation (MIN_COMMIT_BLOCKS in the contract)
async function waitTwoBlocks(rc) {
  const at = Number(BigInt((rc && rc.blockNumber) || 0));
  if (!at) return;
  for (let i = 0; i < 60 && Number(BigInt(await rpcCall('eth_blockNumber'))) < at + 2; i++) await new Promise((ok) => setTimeout(ok, 2000));
}
// a transaction of the wallet itself (it pays the gas, and the fee where there is one)
async function own(owner, functionName, args, value = 0n) {
  const data = encodeFunctionData({ abi: NAMES_ABI, functionName, args });
  return sendTransaction({ to: info.value.contract, data, value, gas: 'estimate', expect: owner });
}
// a proof of work on Web Workers (lib/names-pow-pool.js); the page shows its progress while it waits for it
function pow(job) {
  const h = startPow(job, { onProgress: () => onPow(h) });
  running.add(h);
  h.promise.then(() => onPow(h), () => {}).finally(() => running.delete(h));
  return h;
}
function onPow(h) {
  if (!h) return;
  const st = h.stats;
  const want = 2 ** st.bits;
  const left = st.done ? 0 : st.rate > 0 ? Math.max(1, Math.round((want - st.tries) / st.rate)) : 0;
  if (h === shown) {
    progress.value = st.done ? 100 : Math.min(99, Math.round((100 * st.tries) / want));
    eta.value = left;
  }
  if (pre && pre.handle === h) preState.value = { key: pre.key, name: pre.name, eta: left, done: st.done };
}
async function waitWork(h) {
  if (!h.stats.done) {
    shown = h;
    busy.value = 'working';
    progress.value = 0;
    eta.value = 0;
    onPow(h);
  }
  const r = await h.promise;
  return r.nonce;
}
const powKey = (n, owner, round) => [n, String(owner).toLowerCase(), info.value.chainId, String(info.value.contract).toLowerCase(), String(round)].join('|');
function cancelPre() {
  if (pre) pre.handle.cancel();
  pre = null;
  preState.value = null;
}
// the name's work (more for shorter names, fixed in the contract, NAMES-03), started once per name, wallet and round:
// a registration uses the work started in the background when it is for the same name and wallet
function nameWork(n, owner, round = 0n) {
  const key = powKey(n, owner, round);
  if (pre && pre.key === key && !pre.failed) return pre.handle;
  cancelPre();
  const job = { kind: 'name', name: n, owner, chainId: info.value.chainId, contract: info.value.contract, round, bits: nameDifficulty(n, info.value.difficulty) };
  const me = { key, name: n, handle: null, failed: false };
  pre = me;
  me.handle = pow(job);
  me.handle.promise.catch(() => { me.failed = true; });
  onPow(me.handle);
  return me.handle;
}
async function work(n, owner, round = 0n) {
  return waitWork(nameWork(n, owner, round));
}
// the background start: a free name checked available for the connected wallet (never while the page is busy)
watch(() => [check.value && check.value.name, check.value && check.value.status, wallet.account, paid.value, selfFree.value, !!info.value], () => {
  if (busy.value) return;
  const c = check.value;
  if (!c || c.status !== 'available' || !wallet.account || !info.value || !info.value.available || paid.value || c.name !== name.value) {
    cancelPre();
    return;
  }
  nameWork(c.name, wallet.account);
});
onBeforeUnmount(() => {
  for (const h of running) h.cancel();
  pre = null;
});
const secs = (t) => (t < 60 ? `${Math.max(1, Math.round(t))} s` : `${Math.round(t / 60)} min`);
const preText = computed(() => {
  const p = preState.value;
  if (!p || busy.value || !check.value || p.name !== check.value.name) return '';
  if (p.done) return 'Ready: the work for this name is done on this device.';
  return p.eta ? `Preparing this name in the background, about ${secs(p.eta)} on this device.` : 'Preparing this name in the background…';
});

async function register(n = name.value) {
  msg.value = '';
  try {
    const owner = await connect();
    if (paid.value) return await buy(n, owner);
    // a hybrid account registers directly (the relay's signed path cannot work for it), and so does a wallet the relay
    // already gave its one gasless name
    if (selfFree.value || hybrid.value) return await buy(n, owner, true);
    // the name's work goes on (or is done already) while the wallet signs the reservation and the chain takes it
    const job = nameWork(n, owner);
    // step 1 of 2: a reservation that hides the name, so nobody who sees the registration coming can take it first (NAMES-02)
    busy.value = 'reserving';
    const secret = newSecret();
    const commitment = nameCommitment(n, owner, secret, info.value.chainId, info.value.contract);
    busy.value = 'signing';
    const cs = await signCommit(owner, commitment);
    busy.value = 'reserving';
    const c = await post('/names/commit', { owner, commitment, ...cs }).catch((e) => { throw clockHint(e); });
    const crc = await waitForReceipt(c.txHash);
    if (crc && crc.status && crc.status !== '0x1') throw new Error('The chain refused the reservation. Nothing changed. Try again.');
    await waitTwoBlocks(crc);
    const powNonce = await waitWork(job);
    busy.value = 'signing';
    const s = await signed('register', v15.value ? { name: n, powNonce, secret } : { name: n, powNonce });
    busy.value = 'sending';
    await relay({ action: 'register', name: n, powNonce: String(powNonce), secret, ...s }, `${n} is your wallet name`);
    wish.value = '';
  } catch (e) {
    failed(e);
  } finally {
    busy.value = '';
  }
}
// a further name: the wallet sends the reservation and then the registration with the fee itself (never the relay)
// (free: a wallet without a primary name that had a name before registers itself, fee 0, and pays only the gas)
async function buy(n, owner, free = false) {
  const fee = free ? 0n : parseEther(String(info.value.fee));
  // the name's work goes on while the wallet sends the reservation
  const job = nameWork(n, owner);
  busy.value = 'reserving';
  const secret = newSecret();
  const h = await own(owner, 'commit', [nameCommitment(n, owner, secret, info.value.chainId, info.value.contract)]);
  const rc = await waitForReceipt(h);
  // the registration's gas estimate runs on the newest block: wait until it is two blocks past the reservation
  await waitTwoBlocks(rc);
  const powNonce = await waitWork(job);
  busy.value = free ? 'signing' : 'paying';
  const tx = await own(owner, 'register', [n, powNonce, secret], fee);
  await finish(owner, tx, free ? `${n} is your wallet name (no fee; the wallet paid the gas)` : `${n} is yours (paid ${price.value} once; it never expires)`);
  wish.value = '';
}
// B5: a hybrid account renews its free name itself (the relay cannot act for it). Only called from renew(), after the
// checks there: the name renews free, its free renewal is open, the visitor pressed the button. No fee, gas applies.
async function renewOwn(n, owner, powNonce) {
  const tx = await own(owner, 'renew', [n.name, powNonce]);
  await finish(owner, tx, `${n.name} is renewed for ${info.value.periodDays} days (no fee; the wallet paid the network fee)`);
}
async function renew(n) {
  msg.value = '';
  try {
    // only free names renew, and only free (contract 1.4.0 and later; 1.6.0: only for the wallet that registered it): a
    // bought name never expires
    if (forever(n)) throw new Error('This name never expires (its fee was paid once); it needs no renewal.');
    if (!renewsFree(n)) { askKeep(n, true); return; }
    if (!freeRenewal(n)) throw new Error(`The free renewal of this name opens on ${dateOf(held.value.freeRenewalFrom)}.`);
    // a renewal needs its own proof of work (as much as registering the name), bound to the current expiry
    const owner = await connect();
    const powNonce = await work(n.name, owner, BigInt(n.expiry));
    busy.value = 'signing';
    if (hybrid.value) return await renewOwn(n, owner, powNonce);
    const s = await signed('renew', { name: n.name, powNonce });
    busy.value = 'sending';
    try {
      await relay({ action: 'renew', name: n.name, powNonce: String(powNonce), ...s }, `${n.name} is renewed free for ${info.value.periodDays} days`);
    } catch (e) {
      // the relay renews free only for the wallet that registered the name (contract 1.6.0; 409): the page offers to keep
      // it for the fee, once, and asks first (NR3-04); nothing is sent without a yes
      if (!e || e.status !== 409) throw e;
      if (!n.grace && info.value.makePermanent === true && /registered this name/.test(String(e.message))) renewAsk.value = { name: n.name, owner, received: true };
      else throw e;
    }
  } catch (e) {
    failed(e);
  } finally {
    busy.value = '';
  }
}
// opens the question before a free name is made permanent (the visitor pressed Make permanent, or a free renewal of a name
// this wallet did not register)
function askKeep(n, received = n.renewsFree === false) {
  msg.value = '';
  done.value = null;
  tf.value = null;
  asking.value = false;
  if (!canKeep(n)) {
    msg.value = n.grace ? 'This name has expired: only the wallet that registered it can renew it, in its grace period.' : 'This name cannot be made permanent here.';
    return;
  }
  renewAsk.value = { name: n.name, owner: wallet.account, received };
}
// makePermanent(name) with exactly the fee, from the wallet itself (never the relay): the name never expires after this
async function makePermanent() {
  const a = renewAsk.value;
  if (!a) return;
  msg.value = '';
  try {
    const owner = await connect();
    busy.value = 'paying';
    const tx = await own(owner, 'makePermanent', [a.name], parseEther(String(info.value.fee)));
    renewAsk.value = null;
    await finish(owner, tx, `${a.name} never expires now (paid ${price.value} once)`);
  } catch (e) {
    failed(e);
  } finally {
    busy.value = '';
  }
}
// voids every name signature this wallet made and the relay has not used yet (contract 1.5.0 and later, review IR-4)
async function cancelSignatures() {
  msg.value = '';
  try {
    const owner = await connect();
    busy.value = 'signing';
    const tx = await own(owner, 'useNonce', []);
    await finish(owner, tx, 'Unused name signatures of this wallet are cancelled');
  } catch (e) {
    msg.value = namesError(e);
  } finally {
    busy.value = '';
  }
}
async function setPrimary(n) {
  msg.value = '';
  try {
    const owner = await connect();
    busy.value = 'signing';
    const tx = await own(owner, 'setPrimary', [n]);
    await finish(owner, tx, `${n} is now your primary name`);
  } catch (e) {
    msg.value = namesError(e);
  } finally {
    busy.value = '';
  }
}

// transfer: the address typed twice and a last check that says what changes; the wallet sends safeTransferFrom
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const tfError = computed(() => {
  const t = tf.value;
  if (!t || !t.to) return '';
  if (!RE_ADDR.test(t.to.trim())) return 'Enter a full address: 0x and 40 characters.';
  if (t.to.trim().toLowerCase() === String(wallet.account).toLowerCase()) return 'That is this wallet.';
  if (t.to.trim().toLowerCase() === info.value.contract) return 'That is the names contract itself.';
  if (t.step === 2 && t.again.trim().toLowerCase() !== t.to.trim().toLowerCase()) return t.again ? 'The two addresses differ.' : '';
  return '';
});
function openTransfer(n) { tf.value = { name: n, to: '', again: '', step: 1 }; asking.value = false; msg.value = ''; done.value = null; }
async function transfer() {
  const t = tf.value;
  if (t.step === 1) { if (!tfError.value && t.to) t.step = 2; return; }
  if (tfError.value || t.again.trim().toLowerCase() !== t.to.trim().toLowerCase()) return;
  msg.value = '';
  try {
    const owner = await connect();
    const to = t.to.trim();
    busy.value = 'signing';
    const tx = await own(owner, 'safeTransferFrom', [owner, to, nameTokenId(t.name)]);
    await finish(owner, tx, `${t.name} now belongs to ${short(to, 8, 6)}`);
    tf.value = null;
  } catch (e) {
    msg.value = namesError(e);
  } finally {
    busy.value = '';
  }
}

// release asks inside the page (no browser dialog): the first click opens the question, the second confirms
const asking = ref(false);
const relName = ref('');
async function release() {
  if (!asking.value) { asking.value = true; return; }
  asking.value = false;
  msg.value = '';
  try {
    busy.value = 'signing';
    if (hybrid.value) {
      const owner = await connect();
      const tx = await own(owner, 'release', [relName.value]);
      await finish(owner, tx, `${relName.value} is released`);
      return;
    }
    const s = await signed('release', { name: relName.value });
    busy.value = 'sending';
    await relay({ action: 'release', name: relName.value, ...s }, `${relName.value} is released`);
  } catch (e) {
    msg.value = namesError(e);
  } finally {
    busy.value = '';
  }
}
function askRelease(n) { relName.value = n; tf.value = null; asking.value = false; release(); }
async function onConnect() {
  msg.value = '';
  try { await connect(); } catch (e) { msg.value = walletError(e); }
}

async function lookup() {
  found.value = null;
  history.value = null;
  lookMsg.value = '';
  const q = look.value.trim();
  try {
    if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
      const a = q.toLowerCase();
      const r = await api(`/names/held?address=${a}`);
      if (r.names.length) found.value = { address: a, names: r.names };
      else lookMsg.value = 'This address holds no name. Names are optional: it works the same without one.';
    } else {
      const n = normalizeName(q);
      if (!isValidName(n)) { lookMsg.value = `Enter a name (${NAME_MIN} to ${NAME_MAX} characters, a-z and 0-9) or an address (0x…).`; return; }
      api(`/names/history?name=${encodeURIComponent(n)}`).then((h) => { if (look.value.trim().toLowerCase() === n) history.value = h; }).catch(() => {});
      const r = await api(`/names/resolve?name=${encodeURIComponent(n)}`);
      found.value = { name: r.name, address: r.address, lookalikes: r.lookalikes || [], holder: r.holder || null };
    }
  } catch (e) {
    lookMsg.value = e.message;
  }
}
// a Renewed event with a fee is a free name made permanent (makePermanent, contract 1.6.0); a free renewal pays nothing
const evText = (e) => (e.event === 'Renewed' && Number(e.paid) > 0 ? `Made permanent by ${short(e.owner, 6, 4)} (${coins(e.paid)}, never expires)` : {
  Registered: Number(e.paid) > 0 ? `Bought by ${short(e.owner, 6, 4)} (${coins(e.paid)}, never expires)` : `Registered by ${short(e.owner, 6, 4)}, free`,
  Renewed: 'Renewed free',
  Transfer: `Transferred from ${short(e.from, 6, 4)} to ${short(e.to, 6, 4)}`,
  PrimarySet: `Made the primary name of ${short(e.owner, 6, 4)}`,
  Released: `Released by ${short(e.owner, 6, 4)}`,
  Freed: 'Freed after its grace period',
}[e.event] || e.event);
const busyText = computed(() => ({ working: `Preparing… ${progress.value}%${eta.value ? `, about ${secs(eta.value)} more on this device` : ''} (keep this page open)`, reserving: 'Reserving the name (step 1 of 2)…', signing: 'Confirm in your wallet…', paying: `Confirm in your wallet: ${price.value} plus gas…`, sending: 'Sending…', confirming: 'Waiting for the chain…' }[busy.value] || ''));
</script>

<template>
  <div>
    <PageHead art="names" :crumbs="['Names']" title="Wallet names." quiet="Easy to remember."
      :sub="`Give your wallet a name of ${NAME_MIN} to ${NAME_MAX} characters, such as yourname, and share it instead of a long address. The first name is free; names are NFTs you can transfer or sell. On ${chainName()}.`" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.available" class="card pg-na">
        <Icon name="info" />
        <div><h3>Names are not on this network yet</h3><p>{{ info.reason }}</p></div>
      </section>
      <template v-else>
        <div class="pg-deal">
          <section class="card iv pg-act nm-pick" aria-label="Your names" data-test="names-mine">
            <div class="card-h"><h2>Your names</h2><span class="tag-r">{{ paid ? `Next name ${price}, once` : 'First name free' }}</span></div>
            <template v-if="!wallet.account">
              <p class="pg-small">Connect a wallet to pick a name. Looking up names needs no wallet.</p>
              <button class="btn primary pg-cta" type="button" :disabled="!hasWallet()" data-test="names-connect" @click="onConnect"><Icon name="wallet" />Connect wallet</button>
            </template>
            <Loading v-else-if="!held" />
            <template v-else>
              <ul v-if="held.names.length" class="nm-list" data-test="names-list">
                <li v-for="n in held.names" :key="n.name" class="nm-item">
                  <div class="nm-id">
                    <b :class="n.primary ? 'nm-big' : 'nm-mid'" data-test="names-held">{{ n.name }}</b>
                    <span class="nm-tags"><span v-if="n.primary" class="badge b-ok">Primary</span><span v-if="forever(n)" class="badge b-neutral" data-test="names-bought">Bought</span><span v-else-if="n.grace" class="badge b-warn">Grace period: renew now</span></span>
                    <span v-if="forever(n)" class="pg-small" data-test="names-forever">Never expires · fee paid once, no renewal needed</span>
                    <span v-else-if="!renewsFree(n)" class="pg-small" data-test="names-received-free">{{ n.grace ? 'Expired on' : 'Runs out on' }} {{ dateOf(n.expiry) }}<template v-if="!n.grace"> · {{ days(n.expiry) }} days</template> · came from another wallet, so it does not renew free<template v-if="canKeep(n)">: make it permanent for {{ price }} before then to keep it</template><template v-else-if="n.grace">: it cannot be kept now</template></span>
                    <span v-else class="pg-small">{{ n.grace ? 'Expired on' : 'Renew before' }} {{ dateOf(n.expiry) }}<template v-if="!n.grace"> · {{ days(n.expiry) }} days</template> · renews free once a year for the wallet that registered it<template v-if="!freeRenewal(n) && held.freeRenewalFrom"> (next free renewal from {{ dateOf(held.freeRenewalFrom) }})</template></span>
                  </div>
                  <div class="nm-row">
                    <button v-if="renewsFree(n)" class="btn sm primary" type="button" :disabled="!!busy || !freeRenewal(n) || (!info.relay.on && !hybrid)" data-test="names-renew" @click="renew(n)">{{ hybrid ? 'Renew (pays gas)' : 'Renew, free' }}</button>
                    <button v-if="canKeep(n)" class="btn sm" :class="{ primary: !renewsFree(n) }" type="button" :disabled="!!busy" data-test="names-keep" @click="askKeep(n)">Make permanent for {{ price }}</button>
                    <button v-if="!n.primary && !n.grace" class="btn sm" type="button" :disabled="!!busy" data-test="names-primary" @click="setPrimary(n.name)">Make primary</button>
                    <button v-if="!n.grace" class="btn sm" type="button" :disabled="!!busy" data-test="names-transfer" @click="openTransfer(n.name)">Transfer</button>
                    <button class="btn sm" type="button" :disabled="!!busy" data-test="names-release" @click="askRelease(n.name)">Release</button>
                  </div>
                </li>
              </ul>
              <p v-if="noPrimary" class="pg-small" data-test="names-received">None of these names is your primary name yet. A name you received or bought does not become your wallet name by itself: press Make primary. While the wallet has no primary name, its first name is free; after that, extra names cost {{ price }} once.</p>
              <div v-if="asking" class="nm-ask" role="alertdialog" aria-label="Release this name?" data-test="names-release-ask">
                <b>Release {{ relName }}?</b>
                <span>Anyone can take it after this. Your wallet and your funds stay the same.</span>
                <span v-if="held && held.names.some((x) => x.name === relName && forever(x))">The fee paid for this name is not paid back.</span>
                <div class="nm-row">
                  <button class="btn primary" type="button" :disabled="!!busy" data-test="names-release-yes" @click="release">Yes, release it</button>
                  <button class="btn" type="button" data-test="names-release-no" @click="asking = false">Keep it</button>
                </div>
              </div>
              <div v-if="renewAsk" class="nm-ask" role="alertdialog" aria-label="Keep this name?" data-test="names-renew-ask">
                <b>Keep {{ renewAsk.name }}?</b>
                <span v-if="renewAsk.received">This name came to this wallet from someone else, so it does not renew free: only the wallet that registered it renews it free. Keep it by paying {{ price }} once to make it permanent before it expires; otherwise it runs out on its expiry date.</span>
                <span v-else>Pay {{ price }} once and {{ renewAsk.name }} never expires: no renewals any more. The fee goes to the fee vault, plus gas, paid from this wallet, and is not paid back if the name is released later.</span>
                <div class="nm-row">
                  <button class="btn primary" type="button" :disabled="!!busy" data-test="names-renew-self" @click="makePermanent">Make permanent for {{ price }}</button>
                  <button class="btn" type="button" data-test="names-renew-no" @click="renewAsk = null">Not now</button>
                </div>
              </div>
              <form v-if="tf" class="nm-ask" data-test="names-transfer-form" @submit.prevent="transfer">
                <b>Transfer {{ tf.name }}</b>
                <label class="field"><span>To address</span><input v-model="tf.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" :readonly="tf.step === 2" data-test="names-transfer-to"></label>
                <template v-if="tf.step === 2">
                  <p class="nm-warn" data-test="names-transfer-warn">After this, payments sent to {{ tf.name }} go to {{ tf.to.trim() }}.</p>
                  <p v-if="v15 && held.names.some((x) => x.name === tf.name && x.primary)" class="pg-small" data-test="names-transfer-primary">This is your primary name: this wallet has no primary name after the transfer. The receiver makes it its own primary name if it wants to.</p>
                  <label class="field"><span>Type the address again to confirm</span><input v-model="tf.again" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" data-test="names-transfer-again"></label>
                </template>
                <p v-if="tfError" class="pg-small t-bad">{{ tfError }}</p>
                <div class="nm-row">
                  <button class="btn primary" type="submit" :disabled="!!busy || !tf.to || !!tfError || (tf.step === 2 && !tf.again)" data-test="names-transfer-go">{{ tf.step === 1 ? 'Continue' : `Transfer ${tf.name}` }}</button>
                  <button class="btn" type="button" @click="tf = null">Cancel</button>
                </div>
              </form>

              <label class="field">
                <span>{{ held.names.length ? 'Add a name' : 'Pick a name' }} ({{ NAME_MIN }}–{{ NAME_MAX }} characters, a-z and 0-9)</span>
                <input v-model="wish" class="mono" :maxlength="NAME_MAX + 4" placeholder="yourname" spellcheck="false" autocomplete="off" data-test="names-wish" @keydown.enter.prevent="check && check.status === 'available' && !busy && register()">
              </label>
              <p v-if="shape" class="pg-small t-bad">{{ shape }}</p>
              <p v-else-if="check" class="pg-small" :class="check.status === 'available' ? 't-ok' : 't-bad'" data-test="names-status">{{ statusText }}</p>
              <p v-if="preText" class="pg-small" data-test="names-premine">{{ preText }}</p>
              <div v-if="alts.length" class="nm-alts" data-test="names-alts">
                <span class="pg-small">Instead:</span>
                <button v-for="a in alts" :key="a" type="button" class="btn sm mono" @click="wish = a">{{ a }}</button>
              </div>
              <div class="pg-do">
                <p v-if="paid" class="nm-price" data-test="names-price">{{ v15 ? 'This wallet already has a primary name.' : 'This wallet already holds a name.' }} Extra names cost <b>{{ price }}</b> once; no yearly fee. It goes to the fee vault, plus gas, paid from this wallet, and a bought name never expires.</p>
                <button v-if="paid" class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy" data-test="names-buy" @click="register()">{{ check && check.status === 'available' ? `Buy ${check.name} for ${price}` : `Buy this name for ${price}` }}</button>
                <template v-else-if="hybrid">
                  <p class="nm-warn" role="note" data-test="names-hybrid">This wallet is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44). The free relay works with a wallet signature that the Names contract checks the classic way, which a hybrid account cannot give, so it cannot register for this wallet. Register directly instead: no fee for the first name, and your wallet pays the gas of two small transactions (reservation, then registration).</p>
                  <button class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy" data-test="names-register-direct" @click="register()">{{ check && check.status === 'available' ? `Register ${check.name} directly (pays gas)` : 'Register directly (pays gas)' }}</button>
                </template>
                <button v-else-if="selfFree" class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy" data-test="names-register-self" @click="register()">{{ check && check.status === 'available' ? `Take ${check.name}, no fee` : 'Take this name, no fee' }}</button>
                <button v-else class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy || !info.relay.on" data-test="names-register" @click="register()">{{ check && check.status === 'available' ? `Take ${check.name}, free` : 'Take this name, free' }}</button>
                <p v-if="mainNote && !paid && !selfFree && !hybrid" class="nm-warn" data-test="names-mainnet-wallet">This release of the OysBio Wallet does not sign Names requests on Mainnet. Free registration on Mainnet needs OysBio Wallet 0.10.15 or later (Chrome updates it by itself), or another wallet (MetaMask, for example). A paid purchase works with this wallet.</p>
                <p v-if="selfFree" class="pg-small" data-test="names-self-note">This wallet had a name before. The free relay gives each wallet one name, so this one is sent from your wallet: no fee, your wallet pays only the gas.</p>
                <p v-else-if="!paid && !hybrid && !info.relay.on" class="pg-small t-bad">The free relay is paused right now. Try again later.</p>
                <p v-if="!held.names.length" class="pg-small">Names are optional. Your wallet works the same without one, and you can add one any time.</p>
                <button v-if="v15" class="btn sm nm-void" type="button" :disabled="!!busy" title="Voids every name signature of this wallet that was not used yet" data-test="names-cancel-sigs" @click="cancelSignatures">Cancel unused signatures</button>
              </div>
            </template>
            <p v-if="busyText" class="pg-small" role="status">{{ busyText }}</p>
            <div v-if="done" class="fc-ok" data-test="names-done">
              <b>{{ done.text }}</b>
              <span>Transaction <RouterLink class="mono" :to="`/tx/${done.txHash}`">{{ short(done.txHash, 10, 8) }}</RouterLink>.</span>
            </div>
            <p v-if="msg" class="pg-small t-bad" role="alert">{{ msg }}</p>
            <p v-if="msg && sigRefused && mainNote" class="pg-small" data-test="names-mainnet-refused">Free registration and free renewal on Mainnet need OysBio Wallet 0.10.15 or later, or another wallet (MetaMask, for example). A paid purchase works with this wallet.</p>
            <p v-if="clockOff" class="pg-small t-bad" data-test="names-clock">The clock of this device is about {{ Math.round(Math.abs(skew) / 60) }} minutes {{ skew > 0 ? 'behind' : 'ahead' }}. The page uses the relay's time for name requests; set the date and time to automatic if a request is refused.</p>
          </section>

          <section class="card pg-win nm-look" aria-label="Look up a name">
            <div class="card-h"><h2>Look up</h2></div>
            <form class="nm-form" @submit.prevent="lookup">
              <div class="field"><input v-model="look" class="mono" aria-label="Name or address to look up" placeholder="yourname or 0x…" spellcheck="false" autocomplete="off" data-test="names-look"></div>
              <button class="btn" type="submit"><Icon name="search" />Find</button>
            </form>
            <div v-if="found && found.name" class="nm-found" data-test="names-found">
              <b class="nm-big">{{ found.name }}</b>
              <RouterLink class="mono" :to="`/address/${found.address}`">{{ found.address }}</RouterLink>
              <span class="t-ok pg-small">Name verified on chain</span>
              <p v-if="found.holder && found.holder.recent" class="nm-warn" data-test="names-new-holder">{{ found.name }} changed hands on {{ dateOf(found.holder.since) }}<template v-if="found.holder.previous">; before that it pointed to {{ short(found.holder.previous, 8, 6) }}</template>. Payments now go to the address above: compare the full address with the person before you send.</p>
              <div v-if="found.lookalikes.length" class="nm-ask" data-test="names-lookalikes">
                <b>Names that look almost the same</b>
                <span v-for="l in found.lookalikes" :key="l.name"><b class="mono">{{ l.name }}</b> points to <RouterLink class="mono" :to="`/address/${l.address}`">{{ short(l.address, 8, 6) }}</RouterLink></span>
                <span>Check the spelling and the full address before you send.</span>
              </div>
            </div>
            <div v-else-if="found" class="nm-found" data-test="names-found">
              <RouterLink class="mono" :to="`/address/${found.address}`">{{ found.address }}</RouterLink>
              <span class="pg-small">Names held:</span>
              <span v-for="n in found.names" :key="n.name"><b class="mono">{{ n.name }}</b><span v-if="n.primary" class="badge b-ok">Primary</span><span v-if="forever(n)" class="badge b-neutral">Never expires</span><span v-else-if="n.grace" class="badge b-warn">Grace</span></span>
            </div>
            <p v-if="lookMsg" class="pg-small nm-hint" role="status">{{ lookMsg }}</p>
            <p v-else-if="!found" class="pg-small nm-hint">Type a name to see the full address behind it and its history, or an address to see its names. It needs no wallet and signs nothing.</p>
            <div v-if="history && history.events.length" class="nm-hist" data-test="names-history">
              <h3>History of {{ history.name }}</h3>
              <ol>
                <li v-for="e in history.events" :key="e.tx + e.logIndex" :data-event="e.event">
                  <span>{{ evText(e) }}</span>
                  <span class="pg-small">block {{ e.block }} · <RouterLink class="mono" :to="`/tx/${e.tx}`">{{ short(e.tx, 8, 6) }}</RouterLink></span>
                </li>
              </ol>
            </div>
          </section>
        </div>

        <section class="card pg-help">
          <div>
            <h3>How names work</h3>
            <ol>
              <li><b>Characters</b>{{ NAME_MIN }} to {{ NAME_MAX }} characters: a-z and 0-9 only. Never starting with 0x.</li>
              <li><b>Price</b>The first name of a wallet is free. Extra names cost {{ price }} once; no yearly fee. It is paid from the wallet to the fee vault.</li>
              <li><b>How long</b>A free name lasts {{ info.periodDays }} days and renews free once a year for the wallet that registered it (one free renewal per wallet each period). After a free name ends, that wallet has {{ info.graceDays }} more days to renew it before anyone else can take it. A free name received from someone else does not renew free: its holder keeps it by paying {{ price }} once to make it permanent before it expires, or it runs out. A bought name never expires and needs no renewal.</li>
              <li><b>Yours</b>Every name is an NFT: transfer it, or sell it on the NFT market. Payments sent to a name always go to its current holder, so check the address after a name changes hands.</li>
              <li><b>Look-alikes</b>Names that look alike (0 and o, 1, i and l, 5 and s, 8 and b) count as the same name, so nobody can take a twin of yours. Pairs that are only close (nn and m, uu and w, 9, g and q, 6 and b, 2 and z, 7 and t, j and i) can both be taken: the look-up and the send screens warn about them, so always compare the full address.</li>
            </ol>
          </div>
          <div>
            <h3>Registering, and the free relay</h3>
            <ol>
              <li><b>Two steps</b>Registering is two steps: a hidden reservation, then the name itself a few seconds later, so nobody who sees your request can take the name first.</li>
              <li><b>Your browser</b>Shorter names take more work in your browser to register and to renew: {{ Object.entries(info.difficultyByLength || {}).map(([n, b]) => `${n} characters ${b} bits`).join(', ') }}.</li>
              <li><b>The relay</b>Free actions (the first name, free renewals, releasing) are signed by your wallet; the relay sends them and pays the gas. It can never take or move a name without your signature.</li>
              <li><b>Limits</b>{{ info.relay.perIpPerDay }} requests per connection (IP address) and {{ info.relay.perWalletPerDay }} per wallet a day; a registration counts as two. Paid names, transfers and a new primary name are sent by your wallet.</li>
              <li v-if="info.relay.oneFreePerWallet"><b>One each</b>The relay registers one name per wallet<template v-if="info.relay.registrationsPerIpPerWeek"> and {{ info.relay.registrationsPerIpPerWeek }} per connection a week</template>. A wallet that had a name before registers from the wallet itself: still no fee while it has no primary name, it pays only the gas.</li>
              <li v-if="info.relay.revertPause"><b>If it fails</b>A wallet whose relayed requests fail on the chain twice in a day, or a connection with three, waits a day before the relay sends for it again.</li>
            </ol>
          </div>
          <p class="pg-foot">Names contract <RouterLink class="mono" :to="`/address/${info.contract}`">{{ short(info.contract, 8, 6) }}</RouterLink><template v-if="info.standard"> · {{ info.standard }}</template>. The search box of the explorer finds names too.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pg-win { padding: 24px 26px; }
.fc-ok { display: grid; gap: 5px; padding: 15px 17px; border-radius: 16px; background: var(--ok-soft); font-size: var(--fs-small); line-height: var(--lh-small); }
.fc-ok b { font-weight: 600; color: var(--ok); }
.t-ok { color: var(--ok); }
.t-bad { color: var(--bad); }
.t-warn { color: var(--warn); }
.nm-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.nm-item { display: grid; gap: 10px; padding: 14px 0 16px; border-bottom: 1px solid var(--hair); }
.nm-id { display: flex; flex-direction: column; gap: 2px; }
.nm-big { font-size: var(--fs-h3); font-weight: 600; letter-spacing: var(--ls-h3); color: var(--ink, inherit); }
.nm-mid { font-size: var(--fs-h3); font-weight: 600; letter-spacing: var(--ls-h3); color: var(--ink, inherit); }
.nm-tags { display: flex; gap: 6px; }
.nm-row { display: flex; gap: 8px; flex-wrap: wrap; }
.nm-ask { display: grid; gap: 8px; padding: 15px 17px; border-radius: 16px; background: var(--warn-soft); font-size: var(--fs-small); line-height: var(--lh-small); }
.nm-ask b { font-weight: 600; color: var(--warn); }
.nm-warn { margin: 0; font-weight: 600; color: var(--warn); overflow-wrap: anywhere; }
.nm-price { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); }
.nm-alts { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 4px 0 8px; }
.nm-form { display: flex; gap: 8px; margin-top: 16px; }
.nm-form .btn { height: 52px; padding: 0 20px; }
.nm-void { justify-self: start; }
.pg-small.nm-hint { margin: 14px 0 0; }
.nm-form .field { flex: 1; min-width: 0; margin: 0; }
.nm-form input { width: 100%; min-width: 0; }
.nm-found { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; overflow-wrap: anywhere; }
.nm-found .badge { margin-left: 6px; }
.nm-hist { margin-top: 16px; }
.nm-hist h3 { font-size: var(--fs-small); margin: 0 0 8px; }
.nm-hist ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.nm-hist li { display: grid; gap: 2px; font-size: var(--fs-small); }
/* the colour of what is wrong or right wins over the quiet one of .pg-small */
.pg-small:is(.t-bad, .t-bad.t-bad) { color: var(--bad); }
.pg-small:is(.t-ok, .t-ok.t-ok) { color: var(--ok); }
@media (max-width: 720px) {
  .btn.sm { height: 40px; padding: 0 15px; }
  .pg-win { padding: 14px 18px 22px; }
}
</style>
