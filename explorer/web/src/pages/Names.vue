<script setup>
// OysBio Names (docs/oysbio-names.md): a name of 5 to 10 characters (a-z and 0-9) for a wallet, such as "arnod07", that
// people can remember and send to. Since contract 1.3.0 every name is an NFT (ERC-721): it can be transferred or sold.
// The first name of a wallet is free and gasless (the wallet signs, the free relay pays the gas) and renews free once a
// period (contract 1.4.0: one free renewal per wallet per period, whichever free name it holds). Each further name costs
// the contract's fee (1,000 OYS) once, paid from the wallet itself; a bought name never expires and is never renewed.
// Look up any name or address without a wallet, with the history of a name (registrations, renewals, transfers). The page
// always shows the address a name points to: the name is a help, the address is what counts.
// Contract 1.5.0 (independent review IR-1..IR-5): a name is free while the wallet has no primary name; a received name
// never becomes the primary name by itself ("Make primary" does that); the reservation carries the wallet's off-chain
// Commit signature (the relay counts it against the wallet only then); the Register signature binds the reservation
// secret (only when the server says registerSignsSecret, so a 1.4.0 contract still gets its own format); and
// "Cancel unused signatures" sends useNonce, which voids every name signature not used yet.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { encodeFunctionData, parseEther } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, hasWallet, connect, restoreAccount, signTypedData, sendTransaction, rpcCall, waitForReceipt, walletError } from '../lib/wallet.js';
import { chainName, sym } from '../lib/store.js';
import { short } from '../lib/format.js';
import { forgetName } from '../lib/oys-names.js';
import { NAMES_ABI, nameTokenId, normalizeName, isValidName, isReservedName, minePow, mineCommitPow, nameDifficulty, nameCommitment, newSecret, namesTypedData, suggestAlternatives, suggestionCandidates, isPermanentExpiry, NAME_MIN, NAME_MAX } from '../lib/names.js';

const route = useRoute();
const info = ref(null);
const error = ref('');
const held = ref(null); // { names: [{ name, expiry, grace, primary, permanent }], primary, registrationFee, fee, freeRenewalFrom }
const wish = ref('');
const check = ref(null); // { name, status, owner, conflict }
const alts = ref([]);
const busy = ref('');
const progress = ref(0);
const msg = ref('');
const done = ref(null); // { text, txHash }
const look = ref('');
const found = ref(null);
const history = ref(null);
const lookMsg = ref('');
// the transfer form: name, the address typed, the address typed again, and the step (1 enter, 2 confirm)
const tf = ref(null);

const name = computed(() => normalizeName(wish.value));
const shape = computed(() => {
  if (!name.value) return '';
  if (!isValidName(name.value)) return `${NAME_MIN} to ${NAME_MAX} characters: a-z and 0-9 only.`;
  if (isReservedName(name.value)) return 'This name is reserved. Pick another one.';
  return '';
});
const days = (t) => Math.max(0, Math.ceil((t - Date.now() / 1000) / 86400));
// a bought name (contract 1.4.0) never expires: the relay says permanent: true and expiry: null; never a Date for it
const forever = (n) => !!n && (n.permanent === true || isPermanentExpiry(n.expiry));
const dateOf = (t) => (Number.isFinite(Number(t)) && t && !isPermanentExpiry(t) ? new Date(Number(t) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const coins = (x) => `${Number(x).toLocaleString('en-US')} ${sym()}`;
// a further name costs the fee once: the wallet already holds one (registered or in its grace period)
const paid = computed(() => !!held.value && Number(held.value.registrationFee) > 0);
const price = computed(() => (info.value ? coins(info.value.fee) : ''));
// any free name renews free, one free renewal per wallet per period (from freeRenewalFrom), also in its grace period
const freeRenewal = (n) => !!held.value && !forever(n) && Date.now() / 1000 >= held.value.freeRenewalFrom;
// contract 1.5.0 and later: the Register signature covers the secret, the price follows the primary name, useNonce exists
const v15 = computed(() => !!info.value && (info.value.registerSignsSecret === true || /^(1\.([5-9]|\d\d)|[2-9]|\d\d)\./.test(String(info.value.version || ''))));
// names this wallet holds but none of them is its primary name (received or bought ones): say what that means
const noPrimary = computed(() => v15.value && !!held.value && held.value.names.length > 0 && !held.value.names.some((x) => x.primary));

async function loadMine() {
  held.value = null;
  if (!wallet.account || !info.value || !info.value.available) return;
  const a = wallet.account;
  const r = await api(`/names/held?address=${a}`).catch(() => null);
  if (wallet.account === a) held.value = r || { names: [], primary: '', registrationFee: '0', fee: info.value.fee, freeRenewalFrom: 0 };
}
onMounted(async () => {
  try {
    info.value = await api('/names');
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
  if (c.status === 'grace') return 'Taken: its holder can still renew it.';
  if (c.status === 'lookalike') return `Looks the same as ${c.conflict}, which is taken.`;
  if (c.status === 'reserved') return 'Reserved.';
  return 'Not a valid name.';
});

async function signed(kind, fields) {
  const owner = await connect();
  const { nonce } = await api(`/names/nonce?owner=${owner}`);
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const td = namesTypedData(kind, { chainId: info.value.chainId, contract: info.value.contract, owner, nonce, deadline, ...fields });
  const types = { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...td.types };
  const json = JSON.stringify({ ...td, types }, (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const sig = await signTypedData(json);
  return { owner, deadline, sig };
}
// the reservation's off-chain signature (no nonce, no gas): the relay counts the reservation against this wallet only
// with it (review IR-3); without it the request counts against the connection alone
async function signCommit(owner, commitment) {
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const td = namesTypedData('commit', { chainId: info.value.chainId, contract: info.value.contract, commitment, owner, deadline });
  const types = { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...td.types };
  const json = JSON.stringify({ ...td, types }, (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const sig = await signTypedData(json);
  // the relay's own proof of work on the reservation where it asks for one (Mainnet; security review SR-01)
  const w = info.value.relay && info.value.relay.commitWork;
  if (!w || !w.bits) return { deadline, sig };
  busy.value = 'working';
  const { workDay, workNonce } = await mineCommitPow({ commitment, owner, chainId: info.value.chainId, contract: info.value.contract, bits: w.bits });
  return { deadline, sig, workDay, workNonce };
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
  for (let i = 0; ; i++) {
    try { r = await post('/names/relay', body); break; } catch (e) {
      if (i >= 10 || !/still too new/.test(String(e && e.message))) throw e;
      await new Promise((ok) => setTimeout(ok, 3000));
    }
  }
  await finish(body.owner, r.txHash, text);
}
// a transaction of the wallet itself (it pays the gas, and the fee where there is one)
async function own(owner, functionName, args, value = 0n) {
  const data = encodeFunctionData({ abi: NAMES_ABI, functionName, args });
  return sendTransaction({ to: info.value.contract, data, value, gas: 'estimate', expect: owner });
}
async function work(n, owner, round = 0n) {
  busy.value = 'working';
  progress.value = 0;
  // more work for shorter names, fixed in the contract (NAMES-03)
  const bits = nameDifficulty(n, info.value.difficulty);
  const want = 2 ** bits;
  const { powNonce } = await minePow({ name: n, owner, chainId: info.value.chainId, contract: info.value.contract, difficulty: bits, round, onProgress: (t) => { progress.value = Math.min(99, Math.round((100 * t) / (want * 2))); } });
  return powNonce;
}

async function register(n = name.value) {
  msg.value = '';
  try {
    const owner = await connect();
    if (paid.value) return await buy(n, owner);
    const powNonce = await work(n, owner);
    // step 1 of 2: a reservation that hides the name, so nobody who sees the registration coming can take it first (NAMES-02)
    busy.value = 'reserving';
    const secret = newSecret();
    const commitment = nameCommitment(n, owner, secret, info.value.chainId, info.value.contract);
    busy.value = 'signing';
    const cs = await signCommit(owner, commitment);
    busy.value = 'reserving';
    const c = await post('/names/commit', { owner, commitment, ...cs });
    await waitForReceipt(c.txHash);
    busy.value = 'signing';
    const s = await signed('register', v15.value ? { name: n, powNonce, secret } : { name: n, powNonce });
    busy.value = 'sending';
    await relay({ action: 'register', name: n, powNonce: String(powNonce), secret, ...s }, `${n} is your wallet name`);
    wish.value = '';
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// a further name: the wallet sends the reservation and then the registration with the fee itself (never the relay)
async function buy(n, owner) {
  const fee = parseEther(String(info.value.fee));
  const powNonce = await work(n, owner);
  busy.value = 'reserving';
  const secret = newSecret();
  const h = await own(owner, 'commit', [nameCommitment(n, owner, secret, info.value.chainId, info.value.contract)]);
  const rc = await waitForReceipt(h);
  // the registration's gas estimate runs on the newest block: wait until it is two blocks past the reservation
  const at = Number(BigInt(rc.blockNumber));
  for (let i = 0; i < 60 && Number(BigInt(await rpcCall('eth_blockNumber'))) < at + 2; i++) await new Promise((ok) => setTimeout(ok, 2000));
  busy.value = 'paying';
  const tx = await own(owner, 'register', [n, powNonce, secret], fee);
  await finish(owner, tx, `${n} is yours (paid ${price.value} once; it never expires)`);
  wish.value = '';
}
async function renew(n) {
  msg.value = '';
  try {
    // only free names renew, and only free (contract 1.4.0): a bought name never expires
    if (forever(n)) throw new Error('This name was bought and never expires; it needs no renewal.');
    if (!freeRenewal(n)) throw new Error(`The free renewal of this name opens on ${dateOf(held.value.freeRenewalFrom)}.`);
    // a renewal needs its own proof of work (as much as registering the name), bound to the current expiry
    const owner = await connect();
    const powNonce = await work(n.name, owner, BigInt(n.expiry));
    busy.value = 'signing';
    const s = await signed('renew', { name: n.name, powNonce });
    busy.value = 'sending';
    try {
      await relay({ action: 'renew', name: n.name, powNonce: String(powNonce), ...s }, `${n.name} is renewed free for ${info.value.periodDays} days`);
    } catch (e) {
      // a name received by transfer in its current period is not renewed by the relay (SR-04): the wallet renews it
      // itself (still free of the fee; it pays only the gas)
      if (!e || e.status !== 409) throw e;
      busy.value = 'sending';
      const tx = await own(owner, 'renew', [n.name, powNonce]);
      await finish(owner, tx, `${n.name} is renewed for ${info.value.periodDays} days (the wallet paid the gas)`);
    }
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = '';
  }
}
// voids every name signature this wallet made and the relay has not used yet (contract 1.5.0, review IR-4)
async function cancelSignatures() {
  msg.value = '';
  try {
    const owner = await connect();
    busy.value = 'signing';
    const tx = await own(owner, 'useNonce', []);
    await finish(owner, tx, 'Unused name signatures of this wallet are cancelled');
  } catch (e) {
    msg.value = walletError(e);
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
    msg.value = walletError(e);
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
    msg.value = walletError(e);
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
    const s = await signed('release', { name: relName.value });
    busy.value = 'sending';
    await relay({ action: 'release', name: relName.value, ...s }, `${relName.value} is released`);
  } catch (e) {
    msg.value = walletError(e);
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
      found.value = { name: r.name, address: r.address };
    }
  } catch (e) {
    lookMsg.value = e.message;
  }
}
const evText = (e) => ({
  Registered: Number(e.paid) > 0 ? `Bought by ${short(e.owner, 6, 4)} (${coins(e.paid)}, never expires)` : `Registered by ${short(e.owner, 6, 4)}, free`,
  Renewed: 'Renewed free',
  Transfer: `Transferred from ${short(e.from, 6, 4)} to ${short(e.to, 6, 4)}`,
  PrimarySet: `Made the primary name of ${short(e.owner, 6, 4)}`,
  Released: `Released by ${short(e.owner, 6, 4)}`,
  Freed: 'Freed after its grace period',
}[e.event] || e.event);
const busyText = computed(() => ({ working: `Preparing… ${progress.value}% (short names take a few minutes; keep this page open)`, reserving: 'Reserving the name (step 1 of 2)…', signing: 'Confirm in your wallet…', paying: `Confirm in your wallet: ${price.value} plus gas…`, sending: 'Sending…', confirming: 'Waiting for the chain…' }[busy.value] || ''));
</script>

<template>
  <div>
    <PageHead :crumbs="['Names']" title="Wallet names." quiet="Easy to remember."
      :sub="`Give your wallet a name of ${NAME_MIN} to ${NAME_MAX} characters, such as arnod07, and share it instead of a long address. The first name is free; names are NFTs you can transfer or sell. On ${chainName()}.`" />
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
                    <span v-if="forever(n)" class="pg-small" data-test="names-forever">Never expires · bought once, no renewal needed</span>
                    <span v-else class="pg-small">{{ n.grace ? 'Expired on' : 'Renew before' }} {{ dateOf(n.expiry) }}<template v-if="!n.grace"> · {{ days(n.expiry) }} days</template> · renews free once a year<template v-if="!freeRenewal(n) && held.freeRenewalFrom"> (next free renewal from {{ dateOf(held.freeRenewalFrom) }})</template></span>
                  </div>
                  <div class="nm-row">
                    <button v-if="!forever(n)" class="btn sm primary" type="button" :disabled="!!busy || !freeRenewal(n) || !info.relay.on" data-test="names-renew" @click="renew(n)">Renew, free</button>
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
                <span v-if="held && held.names.some((x) => x.name === relName && forever(x))">This name was bought; the fee is not paid back.</span>
                <div class="nm-row">
                  <button class="btn primary" type="button" :disabled="!!busy" data-test="names-release-yes" @click="release">Yes, release it</button>
                  <button class="btn" type="button" data-test="names-release-no" @click="asking = false">Keep it</button>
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
                <input v-model="wish" class="mono" :maxlength="NAME_MAX + 4" placeholder="arnod07" spellcheck="false" autocomplete="off" data-test="names-wish" @keydown.enter.prevent="check && check.status === 'available' && !busy && register()">
              </label>
              <p v-if="shape" class="pg-small t-bad">{{ shape }}</p>
              <p v-else-if="check" class="pg-small" :class="check.status === 'available' ? 't-ok' : 't-bad'" data-test="names-status">{{ statusText }}</p>
              <div v-if="alts.length" class="nm-alts" data-test="names-alts">
                <span class="pg-small">Instead:</span>
                <button v-for="a in alts" :key="a" type="button" class="btn sm mono" @click="wish = a">{{ a }}</button>
              </div>
              <div class="pg-do">
                <p v-if="paid" class="nm-price" data-test="names-price">{{ v15 ? 'This wallet already has a primary name.' : 'This wallet already holds a name.' }} Extra names cost <b>{{ price }}</b> once; no yearly fee. It goes to the fee vault, plus gas, paid from this wallet, and a bought name never expires.</p>
                <button v-if="paid" class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy" data-test="names-buy" @click="register()">{{ check && check.status === 'available' ? `Buy ${check.name} for ${price}` : `Buy this name for ${price}` }}</button>
                <button v-else class="btn primary pg-cta" type="button" :disabled="!check || check.status !== 'available' || !!busy || !info.relay.on" data-test="names-register" @click="register()">{{ check && check.status === 'available' ? `Take ${check.name}, free` : 'Take this name, free' }}</button>
                <p v-if="!paid && !info.relay.on" class="pg-small t-bad">The free relay is paused right now. Try again later.</p>
                <p v-if="!held.names.length" class="pg-small">Names are optional. Your wallet works the same without one, and you can add one any time.</p>
                <button v-if="v15" class="btn sm" type="button" :disabled="!!busy" title="Voids every name signature of this wallet that was not used yet" data-test="names-cancel-sigs" @click="cancelSignatures">Cancel unused signatures</button>
              </div>
            </template>
            <p v-if="busyText" class="pg-small" role="status">{{ busyText }}</p>
            <div v-if="done" class="fc-ok" data-test="names-done">
              <b>{{ done.text }}</b>
              <span>Transaction <RouterLink class="mono" :to="`/tx/${done.txHash}`">{{ short(done.txHash, 10, 8) }}</RouterLink>.</span>
            </div>
            <p v-if="msg" class="pg-small t-bad" role="alert">{{ msg }}</p>
          </section>

          <section class="card pg-win nm-look" aria-label="Look up a name">
            <div class="card-h"><h2>Look up</h2></div>
            <form class="nm-form" @submit.prevent="lookup">
              <input v-model="look" class="mono" placeholder="arnod07 or 0x…" spellcheck="false" autocomplete="off" data-test="names-look">
              <button class="btn" type="submit"><Icon name="search" />Find</button>
            </form>
            <div v-if="found && found.name" class="nm-found" data-test="names-found">
              <b class="nm-big">{{ found.name }}</b>
              <RouterLink class="mono" :to="`/address/${found.address}`">{{ found.address }}</RouterLink>
              <span class="t-ok pg-small">Name verified on chain</span>
            </div>
            <div v-else-if="found" class="nm-found" data-test="names-found">
              <RouterLink class="mono" :to="`/address/${found.address}`">{{ found.address }}</RouterLink>
              <span class="pg-small">Names held:</span>
              <span v-for="n in found.names" :key="n.name"><b class="mono">{{ n.name }}</b><span v-if="n.primary" class="badge b-ok">Primary</span><span v-if="forever(n)" class="badge b-neutral">Never expires</span><span v-else-if="n.grace" class="badge b-warn">Grace</span></span>
            </div>
            <p v-if="lookMsg" class="pg-small">{{ lookMsg }}</p>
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
            <ul>
              <li>{{ NAME_MIN }} to {{ NAME_MAX }} characters: a-z and 0-9 only. Never starting with 0x.</li>
              <li>The first name of a wallet is free. Extra names cost {{ price }} once; no yearly fee. It is paid from the wallet to the fee vault.</li>
              <li>A free name lasts {{ info.periodDays }} days and renews free once a year (one free renewal per wallet each period). After a free name ends, its holder has {{ info.graceDays }} more days to renew it before anyone else can take it. A bought name never expires and needs no renewal.</li>
              <li>Every name is an NFT: transfer it, or sell it on the NFT market. Payments sent to a name always go to its current holder, so check the address after a name changes hands.</li>
              <li>Shorter names take more work in your browser to register and to renew: {{ Object.entries(info.difficultyByLength || {}).map(([n, b]) => `${n} characters ${b} bits`).join(', ') }}.</li>
              <li>Registering is two steps: a hidden reservation, then the name itself a few seconds later, so nobody who sees your request can take the name first.</li>
              <li>Names that look alike (0 and o, 1, i and l, 5 and s, 8 and b) count as the same name, so nobody can take a twin of yours.</li>
            </ul>
          </div>
          <div>
            <h3>Limits of the free relay</h3>
            <ul>
              <li>Free actions (the first name, free renewals, releasing) are signed by your wallet; the relay sends them and pays the gas. It can never take or move a name without your signature.</li>
              <li>{{ info.relay.perIpPerDay }} requests per connection (IP address) and {{ info.relay.perWalletPerDay }} per wallet a day; a registration counts as two. Paid names, transfers and a new primary name are sent by your wallet.</li>
            </ul>
          </div>
          <p class="pg-foot">Names contract <RouterLink class="mono" :to="`/address/${info.contract}`">{{ short(info.contract, 8, 6) }}</RouterLink><template v-if="info.standard"> · {{ info.standard }}</template> · Search an OysBio name in the explorer search box too.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pg-deal { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 12px; }
.pg-act { display: flex; flex-direction: column; gap: 14px; padding: 24px 26px; }
.pg-win { padding: 24px 26px; }
@media (max-width: 860px) { .pg-deal { grid-template-columns: 1fr; } }
.fc-ok { display: grid; gap: 5px; padding: 15px 17px; border-radius: 16px; background: var(--ok-soft); font-size: 13.5px; line-height: 1.5; }
.fc-ok b { font-weight: 600; color: var(--ok); }
.t-ok { color: var(--ok); }
.t-bad { color: var(--bad); }
.t-warn { color: var(--warn); }
.nm-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.nm-item { display: grid; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--line, rgba(0,0,0,.08)); }
.nm-id { display: flex; flex-direction: column; gap: 2px; }
.nm-big { font-size: 30px; font-weight: 650; letter-spacing: -0.02em; color: var(--ink, inherit); }
.nm-mid { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; color: var(--ink, inherit); }
.nm-tags { display: flex; gap: 6px; }
.nm-row { display: flex; gap: 8px; flex-wrap: wrap; }
.nm-ask { display: grid; gap: 8px; padding: 15px 17px; border-radius: 16px; background: var(--warn-soft); font-size: 13.5px; line-height: 1.5; }
.nm-ask b { font-weight: 600; color: var(--warn); }
.nm-warn { margin: 0; font-weight: 600; color: var(--warn); word-break: break-all; }
.nm-price { margin: 0; font-size: 13.5px; line-height: 1.5; }
.nm-alts { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 4px 0 8px; }
.nm-form { display: flex; gap: 8px; }
.nm-form input { flex: 1; min-width: 0; }
.nm-found { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; word-break: break-all; }
.nm-found .badge { margin-left: 6px; }
.nm-hist { margin-top: 16px; }
.nm-hist h3 { font-size: 14px; margin: 0 0 8px; }
.nm-hist ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.nm-hist li { display: grid; gap: 2px; font-size: 13.5px; }
</style>
