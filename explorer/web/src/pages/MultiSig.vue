<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { decodeEventLog, decodeFunctionData, decodeFunctionResult, encodeFunctionData, formatUnits, getAddress, isAddress, parseUnits } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import CoinMark from '../components/CoinMark.vue';
import CopyBtn from '../components/CopyBtn.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, connect, ensureChain, hasWallet, restoreAccount, sendTransaction, signTypedData, waitForReceipt, walletError } from '../lib/wallet.js';
import { chainName, isTestnet, store, toast } from '../lib/store.js';
import { short } from '../lib/format.js';
import {
  SAFE_ABI, FACTORY_ABI, ERC20_ABI, checkOwners, createSafeCall, predictSafeAddress, safeTxTypedData, typedDataJson, normalizeTx,
  packSignatures, execCall, templates, describeTx, explainSafeError,
} from '../lib/multisig-core.js';
import { actions as govActions, scheduleTx, cancelTx, saltOf, decodeTimelockTx, describeAction, GOVERNANCE_DELAY_SECONDS } from '../lib/governance-core.js';

const route = useRoute();
const router = useRouter();
const symbol = computed(() => (store.stats ? store.stats.network.symbol : 'OYS'));
const fmt = (v, d = 18) => {
  if (v == null) return '—';
  const s = formatUnits(BigInt(v), d);
  const [i, f = ''] = s.split('.');
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f.slice(0, 6).replace(/0+$/, '') : '');
};

async function read(to, abi, functionName, args = []) {
  const r = await post('/call', { to, data: encodeFunctionData({ abi, functionName, args }) });
  if (r.error) throw new Error(r.error);
  return decodeFunctionResult({ abi, functionName, data: r.result });
}

const info = ref(null);
const infoError = ref('');
const c = computed(() => (info.value && info.value.available ? info.value.contracts : null));
async function loadInfo() {
  try {
    info.value = await api('/multisig');
  } catch (e) {
    infoError.value = e.message;
  }
}

const chainOk = ref(false);
async function doConnect() {
  try {
    await connect();
    await ensureChain();
    chainOk.value = true;
    await loadMine();
  } catch (e) {
    toast(walletError(e));
  }
}
const me = computed(() => (wallet.account || '').toLowerCase());
const mySafes = ref(null);
async function loadMine() {
  if (!me.value || !c.value) return;
  try {
    mySafes.value = (await api(`/multisig/safes?owner=${me.value}`)).safes;
  } catch {
    mySafes.value = [];
  }
}
watch(() => wallet.account, () => {
  loadMine();
  pickNonce();
});

const openInput = ref('');
function openSafe() {
  const a = openInput.value.trim();
  if (!isAddress(a, { strict: false })) return toast('Enter a Safe address (0x followed by 40 hex characters).');
  router.push(`/multisig/${a.toLowerCase()}`);
}
const safeAddr = computed(() => (route.params.safe ? String(route.params.safe).toLowerCase() : null));
const safe = ref(null);
const safeError = ref('');
let timer = null;
async function loadSafe(quiet) {
  if (!safeAddr.value) return (safe.value = null);
  try {
    const s = await api(`/multisig/safe/${safeAddr.value}`);
    safe.value = s;
    safeError.value = '';
    if (!quiet) pickNonce();
    await loadTokenMeta();
  } catch (e) {
    safeError.value = e.message;
  }
}
watch(safeAddr, () => {
  safe.value = null;
  loadSafe();
});
const isOwner = computed(() => !!(safe.value && safe.value.isSafe && me.value && safe.value.owners.includes(me.value)));

const tokenMeta = ref({});
async function loadTokenMeta() {
  const txs = [...(safe.value.queue || []).map((p) => p.tx), ...(safe.value.history || []).filter((h) => h.data)];
  for (const t of txs) {
    const to = String(t.to || '').toLowerCase();
    if (!t.data || t.data === '0x' || tokenMeta.value[to] !== undefined || to === safeAddr.value) continue;
    try {
      decodeFunctionData({ abi: ERC20_ABI, data: t.data });
      tokenMeta.value[to] = null;
      const [sym, dec] = await Promise.all([read(to, ERC20_ABI, 'symbol'), read(to, ERC20_ABI, 'decimals')]);
      tokenMeta.value = { ...tokenMeta.value, [to]: { symbol: sym, decimals: Number(dec) } };
    } catch {
      tokenMeta.value[to] = null;
    }
  }
}
const describe = (tx) => {
  try {
    if (gov.value && gov.value.available) {
      for (const t of gov.value.timelocks) {
        const d = decodeTimelockTx(tx, t.address);
        if (d && d.kind === 'schedule') return `Queue in ${t.label} (${Number(d.delay) / 3600} h): ${describeAction(d.action, { symbol: symbol.value, names: govNames.value }).text}`;
        if (d && d.kind === 'cancel') return `Cancel queued operation ${d.id.slice(0, 10)}… in ${t.label}`;
      }
      const p = gov.value.pausable.find((x) => x.address === String(tx.to).toLowerCase());
      if (p && tx.data && tx.data !== '0x') return describeAction({ target: tx.to, value: tx.value, data: tx.data }, { names: govNames.value }).text;
    }
    return describeTx({ safe: safeAddr.value, tx: { ...tx, nonce: tx.nonce ?? 0 }, symbol: symbol.value, tokens: Object.fromEntries(Object.entries(tokenMeta.value).filter(([, v]) => v)) }).text;
  } catch {
    return 'Transaction';
  }
};

const ownersText = ref('');
const threshold = ref(1);
const creating = ref(false);
const created = ref(null);
const ownerCheck = computed(() => checkOwners(ownersText.value.split(/[\s,;]+/), threshold.value));
watch(() => ownerCheck.value.owners.length, (n) => {
  if (threshold.value > n) threshold.value = Math.max(1, n);
});
function addMe() {
  if (me.value && !ownersText.value.toLowerCase().includes(me.value)) ownersText.value = (ownersText.value.trim() + '\n' + getAddress(me.value)).trim();
}
const proxyCode = ref(null);
const saltNonce = ref(BigInt(Date.now()));
const predicted = computed(() => {
  if (!c.value || !proxyCode.value || ownerCheck.value.errors.length) return null;
  const call = createSafeCall({ factory: c.value.SafeProxyFactory.address, singleton: c.value.SafeL2.address, fallbackHandler: c.value.CompatibilityFallbackHandler.address, owners: ownerCheck.value.owners, threshold: ownerCheck.value.threshold, saltNonce: saltNonce.value });
  return predictSafeAddress({ factory: c.value.SafeProxyFactory.address, singleton: c.value.SafeL2.address, initializer: call.initializer, saltNonce: saltNonce.value, proxyCreationCode: proxyCode.value });
});
async function createSafe() {
  if (ownerCheck.value.errors.length) return toast(ownerCheck.value.errors[0]);
  creating.value = true;
  try {
    await connect();
    await ensureChain();
    const call = createSafeCall({ factory: c.value.SafeProxyFactory.address, singleton: c.value.SafeL2.address, fallbackHandler: c.value.CompatibilityFallbackHandler.address, owners: ownerCheck.value.owners, threshold: ownerCheck.value.threshold, saltNonce: saltNonce.value });
    const hash = await sendTransaction({ to: call.to, data: call.data });
    toast('Creating the Safe…');
    const r = await waitForReceipt(hash);
    if (!r || r.status !== '0x1') throw new Error('The creation transaction failed.');
    let addr = null;
    for (const l of r.logs) {
      try {
        const d = decodeEventLog({ abi: FACTORY_ABI, data: l.data, topics: l.topics });
        if (d.eventName === 'ProxyCreation') addr = String(d.args.proxy).toLowerCase();
      } catch {}
    }
    if (!addr) throw new Error('No Safe was created.');
    created.value = { address: addr, tx: hash };
    saltNonce.value = BigInt(Date.now());
    toast('Safe created');
    await loadMine();
    router.push(`/multisig/${addr}`);
  } catch (e) {
    toast(explainSafeError(e) || walletError(e));
  } finally {
    creating.value = false;
  }
}

const gov = ref(null);
async function loadGov() {
  try {
    gov.value = await api('/governance');
  } catch {
    gov.value = null;
  }
}
const govRole = computed(() => {
  if (!gov.value || !gov.value.available || !safeAddr.value) return null;
  const me = safeAddr.value.toLowerCase();
  const tl = gov.value.timelocks.filter((t) => (t.roles.PROPOSER || []).some((x) => x.address === me));
  const cancel = gov.value.timelocks.filter((t) => (t.roles.CANCELLER || []).some((x) => x.address === me));
  const pause = gov.value.pausable.filter((p) => p.guardian === me || p.admin === me);
  return tl.length || cancel.length || pause.length ? { proposerOf: tl, cancellerOf: cancel, guardianOf: pause } : null;
});
const govNames = computed(() => {
  const n = {};
  if (!gov.value || !gov.value.available) return n;
  for (const t of gov.value.timelocks) n[t.address] = t.label;
  for (const p of gov.value.pausable) n[p.address] = p.name;
  for (const x of gov.value.safes) n[x.address] = x.label;
  return n;
});
const kind = ref('send');
const f = ref({ to: '', amount: '', token: '', tokenInfo: null, data: '0x', ownerAction: 'add', owner: '', newOwner: '', newThreshold: 1, note: '', govAction: 'queue-send', timelock: '', target: '', opId: '', delayHours: '' });
const nonce = ref('');
function pickNonce() {
  if (!safe.value || !safe.value.isSafe) return;
  const queued = (safe.value.queue || []).map((p) => p.nonce);
  nonce.value = String(queued.length ? Math.max(safe.value.nonce, Math.max(...queued) + 1) : safe.value.nonce);
  f.value.newThreshold = safe.value.threshold;
}
watch(() => f.value.token, async (t) => {
  f.value.tokenInfo = null;
  if (!isAddress(String(t).trim(), { strict: false })) return;
  try {
    const [sym, dec, bal] = await Promise.all([read(t.trim(), ERC20_ABI, 'symbol'), read(t.trim(), ERC20_ABI, 'decimals'), read(t.trim(), ERC20_ABI, 'balanceOf', [safeAddr.value])]);
    f.value.tokenInfo = { symbol: sym, decimals: Number(dec), balance: bal };
  } catch {
    f.value.tokenInfo = { error: 'Not an ERC-20 token.' };
  }
});
const draft = computed(() => {
  if (!safe.value || !safe.value.isSafe) return { error: '' };
  const s = safe.value;
  const v = f.value;
  try {
    let tx;
    if (kind.value === 'send') {
      if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
      tx = templates.sendNative({ to: v.to.trim(), amount: v.amount.trim() });
    } else if (kind.value === 'token') {
      if (!v.tokenInfo || v.tokenInfo.error) throw new Error(v.tokenInfo ? v.tokenInfo.error : 'Enter the token contract.');
      if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
      tx = templates.sendToken({ token: v.token.trim(), to: v.to.trim(), amount: v.amount.trim(), decimals: v.tokenInfo.decimals });
    } else if (kind.value === 'owners') {
      const owners = s.owners.map((o) => getAddress(o));
      if (v.ownerAction === 'add') {
        if (!isAddress(v.owner.trim(), { strict: false })) throw new Error('Enter the new owner address.');
        if (s.owners.includes(v.owner.trim().toLowerCase())) throw new Error('This address is already an owner.');
        tx = templates.addOwner({ safe: safeAddr.value, owner: v.owner.trim(), threshold: v.newThreshold });
      } else if (v.ownerAction === 'remove') {
        if (!s.owners.includes(v.owner.toLowerCase())) throw new Error('Pick the owner to remove.');
        if (s.owners.length < 2) throw new Error('A Safe needs at least one owner.');
        if (v.newThreshold > s.owners.length - 1) throw new Error(`The threshold can be at most ${s.owners.length - 1} after removing an owner.`);
        tx = templates.removeOwner({ safe: safeAddr.value, owners, owner: v.owner, threshold: v.newThreshold });
      } else if (v.ownerAction === 'replace') {
        if (!s.owners.includes(v.owner.toLowerCase())) throw new Error('Pick the owner to replace.');
        if (!isAddress(v.newOwner.trim(), { strict: false }) || s.owners.includes(v.newOwner.trim().toLowerCase())) throw new Error('Enter a new owner address that is not an owner yet.');
        tx = templates.replaceOwner({ safe: safeAddr.value, owners, oldOwner: v.owner, newOwner: v.newOwner.trim() });
      } else {
        if (Number(v.newThreshold) === s.threshold) throw new Error('Pick a different threshold.');
        tx = templates.changeThreshold({ safe: safeAddr.value, threshold: v.newThreshold });
      }
    } else if (kind.value === 'governance') {
      const r = govRole.value;
      if (!r) throw new Error('This Safe has no governance role.');
      const a = v.govAction;
      if (a === 'cancel') {
        const op = gov.value.operations.find((o) => o.id === v.opId);
        if (!op) throw new Error('Pick the queued operation to cancel.');
        tx = cancelTx({ timelock: op.timelock, id: op.id });
      } else if (a === 'pause') {
        const p = r.guardianOf.find((x) => x.address === v.target);
        if (!p) throw new Error('Pick the contract to pause.');
        tx = { to: p.address, value: 0n, data: govActions.pause({ contract: p.address }).data };
      } else {
        const tl = r.proposerOf.find((t) => t.address === v.timelock) || r.proposerOf[0];
        if (!tl) throw new Error('This Safe cannot queue in a timelock.');
        if (!v.note.trim()) throw new Error('Give the proposal a title (the note): it is shown on the Governance page.');
        let action;
        if (a === 'queue-send') {
          if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
          action = govActions.sendNative({ to: v.to.trim(), amount: v.amount.trim() });
        } else if (a === 'queue-token') {
          if (!v.tokenInfo || v.tokenInfo.error) throw new Error(v.tokenInfo ? v.tokenInfo.error : 'Enter the token contract.');
          if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
          action = govActions.sendToken({ token: v.token.trim(), to: v.to.trim(), amount: v.amount.trim(), decimals: v.tokenInfo.decimals });
        } else if (a === 'queue-unpause') {
          if (!v.target) throw new Error('Pick the contract to unpause.');
          action = govActions.unpause({ contract: v.target });
        } else if (a === 'queue-delay') {
          const h = Number(v.delayHours);
          if (!Number.isInteger(h) || h < 1) throw new Error('Enter the new delay in whole hours.');
          action = govActions.updateDelay({ timelock: tl.address, seconds: h * 3600 });
        } else {
          action = govActions.call({ target: v.to.trim(), value: v.amount ? parseUnits(v.amount.trim(), 18) : 0n, data: v.data.trim() || '0x' });
        }
        const q = scheduleTx({ timelock: tl.address, action, salt: saltOf(`${v.note.trim()} | ${safeAddr.value} | ${nonce.value}`), delay: tl.minDelay || GOVERNANCE_DELAY_SECONDS });
        tx = { to: q.to, value: 0n, data: q.data };
      }
    } else {
      tx = { to: v.to.trim(), value: v.amount ? parseUnits(v.amount.trim(), 18) : 0n, data: v.data.trim() || '0x' };
    }
    const n = Number(nonce.value);
    if (!Number.isInteger(n) || n < s.nonce) throw new Error(`The nonce must be ${s.nonce} or higher.`);
    const full = normalizeTx({ ...tx, nonce: BigInt(n) });
    return { tx: full, text: describe(full), replaces: (s.queue || []).filter((p) => p.nonce === n) };
  } catch (e) {
    return { error: e.shortMessage || e.message };
  }
});
const touched = computed(() => kind.value === 'owners' || (kind.value === 'governance' && !!(f.value.note || f.value.target || f.value.opId || f.value.delayHours)) || !!(f.value.to || f.value.amount || f.value.token || (f.value.data && f.value.data !== '0x')));
const maxThreshold = computed(() => {
  if (!safe.value || !safe.value.isSafe) return 1;
  const n = safe.value.owners.length;
  return f.value.ownerAction === 'add' ? n + 1 : f.value.ownerAction === 'remove' ? Math.max(1, n - 1) : n;
});

const busy = ref('');
const plain = (tx) => ({ to: tx.to, value: tx.value.toString(), data: tx.data, operation: 0, nonce: tx.nonce.toString() });
async function approve(tx) {
  const json = typedDataJson(safeTxTypedData({ chainId: info.value.chainId, safe: safeAddr.value, tx }));
  return signTypedData(json);
}
watch(safeAddr, () => loadGov(), { immediate: true });
async function propose() {
  if (draft.value.error || !draft.value.tx) return toast(draft.value.error || 'Fill in the transaction.');
  busy.value = 'propose';
  try {
    const signature = await approve(draft.value.tx);
    await post('/multisig/propose', { safe: safeAddr.value, tx: plain(draft.value.tx), signature, note: f.value.note });
    toast('Proposed and signed. Other owners can sign it now.');
    f.value = { ...f.value, to: '', amount: '', data: '0x', owner: '', newOwner: '', note: '' };
    await loadSafe();
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
  }
}
async function signProposal(p) {
  busy.value = p.safeTxHash;
  try {
    const signature = await approve(normalizeTx(p.tx));
    await post('/multisig/sign', { safeTxHash: p.safeTxHash, signature });
    toast('Signed.');
    await loadSafe(true);
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
  }
}
async function reject(p) {
  busy.value = p.safeTxHash;
  try {
    const tx = normalizeTx({ to: safeAddr.value, value: 0n, data: '0x', nonce: BigInt(p.nonce) });
    const signature = await approve(tx);
    await post('/multisig/propose', { safe: safeAddr.value, tx: plain(tx), signature, note: `Reject the transaction with nonce ${p.nonce}` });
    toast('Rejection proposed. It needs the same number of signatures.');
    await loadSafe(true);
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
  }
}
const canExecute = (p) => safe.value && p.nonce === safe.value.nonce && (p.confirmations >= p.threshold || (isOwner.value && p.confirmations >= p.threshold - 1 && !p.signatures.some((s) => s.owner === me.value)));
async function execute(p) {
  busy.value = p.safeTxHash;
  try {
    await connect();
    await ensureChain();
    const tx = normalizeTx(p.tx);
    const { signatures } = packSignatures(p.signatures, { executor: isOwner.value ? me.value : undefined, threshold: p.threshold });
    const call = execCall({ safe: safeAddr.value, tx, signatures });
    const sim = await post('/call', { to: call.to, data: call.data, from: me.value });
    if (sim.error) throw new Error(explainSafeError(sim.error) || sim.error);
    const hash = await sendTransaction({ to: call.to, data: call.data });
    toast('Executing…');
    const r = await waitForReceipt(hash);
    if (!r) throw new Error('No receipt yet. Check the transaction in a minute.');
    const ok = r.status === '0x1' && r.logs.some((l) => {
      try {
        return decodeEventLog({ abi: SAFE_ABI, data: l.data, topics: l.topics }).eventName === 'ExecutionSuccess';
      } catch {
        return false;
      }
    });
    toast(ok ? 'Executed.' : 'The transaction did not succeed. See the history.');
    await loadSafe();
  } catch (e) {
    toast(explainSafeError(e) || walletError(e));
  } finally {
    busy.value = '';
  }
}

onMounted(async () => {
  await loadInfo();
  if (c.value) {
    try {
      proxyCode.value = await read(c.value.SafeProxyFactory.address, FACTORY_ABI, 'proxyCreationCode');
    } catch {}
  }
  if (wallet.account || (await restoreAccount())) {
    chainOk.value = true;
    loadMine();
  }
  await loadSafe();
  timer = setInterval(() => safeAddr.value && !busy.value && loadSafe(true), 8000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div>
    <PageHead :crumbs="safeAddr ? [{ to: '/multisig', label: 'Multisig' }, short(safeAddr, 8, 6)] : ['Multisig']" title="Multisig"
      :sub="`Wallets on ${chainName()} that need several people to approve each transaction (Safe ${info ? info.version : '1.4.1'}). Approvals are signatures in each owner's wallet; nothing moves until enough owners have signed.`" />
    <div class="wrap">
      <ErrorState v-if="infoError" :message="infoError" />
      <Loading v-else-if="!info" />
      <div v-else-if="!info.available" class="card"><div class="card-b mg-na">
        <Icon name="shield" />
        <div>
          <h3>Multisig is not available on {{ chainName() }} yet</h3>
          <p>No Safe contracts are registered for this network.</p>
        </div>
      </div></div>

      <div v-else class="mg-grid">
        <div class="mg-main">
          <section class="card"><div class="card-b mg-row">
            <template v-if="!wallet.account || !chainOk">
              <button v-if="hasWallet()" class="btn primary" type="button" @click="doConnect"><Icon name="wallet" />Connect wallet</button>
              <span v-else class="faint">No browser wallet found. Install MetaMask (or another EVM wallet), then reload this page.</span>
              <span class="faint">Owners connect the wallet that holds their owner key.</span>
            </template>
            <template v-else>
              <span>Connected <Addr :address="me" /></span>
              <span v-if="mySafes && mySafes.length" class="faint">Owner of {{ mySafes.length }} Safe{{ mySafes.length > 1 ? 's' : '' }}</span>
            </template>
            <label class="mg-open">
              <input v-model="openInput" class="mono" placeholder="Open a Safe: 0x…" spellcheck="false" autocomplete="off" @keydown.enter.prevent="openSafe">
              <button class="btn" type="button" @click="openSafe">Open</button>
            </label>
          </div></section>

          <template v-if="!safeAddr">
            <section v-if="mySafes && mySafes.length" class="card">
              <div class="card-h"><h2>Your Safes</h2></div>
              <div class="table-wrap"><table>
                <thead><tr><th>Safe</th><th>Owners</th><th>Threshold</th><th>Created in block</th></tr></thead>
                <tbody>
                  <tr v-for="s in mySafes" :key="s.address">
                    <td><RouterLink class="mono" :to="`/multisig/${s.address}`">{{ s.address }}</RouterLink></td>
                    <td>{{ s.owners }}</td><td>{{ s.threshold }} of {{ s.owners }}</td>
                    <td><RouterLink :to="`/block/${s.created}`">{{ s.created }}</RouterLink></td>
                  </tr>
                </tbody>
              </table></div>
            </section>

            <section class="card mg-create"><div class="card-b stack-sm">
              <h2>Create a Safe</h2>
              <label class="field">
                <span class="field-row">Owners <small class="faint">one address per line</small>
                  <button v-if="me" class="btn sm" type="button" @click="addMe"><Icon name="user" />Add my address</button></span>
                <textarea v-model="ownersText" rows="5" spellcheck="false" placeholder="0x1111…1111&#10;0x2222…2222&#10;0x3333…3333" />
              </label>
              <label class="field mg-th">
                <span>Signatures needed (threshold)</span>
                <select v-model.number="threshold">
                  <option v-for="n in Math.max(1, ownerCheck.owners.length)" :key="n" :value="n">{{ n }} of {{ Math.max(1, ownerCheck.owners.length) }}</option>
                </select>
              </label>
              <ul v-if="ownersText.trim() && ownerCheck.errors.length" class="mg-errs"><li v-for="e in ownerCheck.errors" :key="e" class="t-bad">{{ e }}</li></ul>
              <p v-if="predicted" class="mg-p">The Safe will be created at <b class="mono">{{ predicted }}</b>. Anyone may pay for the creation; only the owners above control it.</p>
              <p class="mg-p faint">Use 2 of 3 or 3 of 5 for funds that matter, with each owner key in a different person's own wallet, on their own device. A threshold of 1 is a shared wallet, not a multisig.</p>
              <div class="mg-row">
                <button class="btn primary" type="button" :disabled="creating || !!ownerCheck.errors.length || !hasWallet()" @click="createSafe">
                  <Icon name="shield" />{{ creating ? 'Creating…' : 'Create Safe' }}</button>
              </div>
            </div></section>
          </template>

          <template v-else>
            <ErrorState v-if="safeError" :message="safeError" />
            <Loading v-else-if="!safe" />
            <div v-else-if="!safe.isSafe" class="card"><div class="card-b mg-na"><Icon name="info" /><div><h3>Not an OysBio Safe</h3><p>{{ safe.reason }}</p></div></div></div>
            <template v-else>
              <section class="card"><div class="card-b">
                <div class="mg-head">
                  <div>
                    <div class="mg-label">Safe</div>
                    <div class="mg-addr mono">{{ safe.address }} <CopyBtn :text="safe.address" label="Copy Safe address" /></div>
                  </div>
                  <div class="mg-bal"><div class="mg-label">Balance</div><b><CoinMark /> {{ fmt(safe.balance) }} {{ symbol }}</b></div>
                </div>
                <dl class="mg-facts">
                  <div><dt>Threshold</dt><dd><b>{{ safe.threshold }} of {{ safe.owners.length }}</b> owners must sign</dd></div>
                  <div><dt>Nonce</dt><dd>{{ safe.nonce }} <span class="faint">(transactions executed)</span></dd></div>
                  <div><dt>Version</dt><dd>Safe {{ safe.version }}</dd></div>
                  <div v-if="safe.created"><dt>Created</dt><dd><RouterLink :to="`/tx/${safe.created.tx}`">block {{ safe.created.block }}</RouterLink></dd></div>
                </dl>
                <template v-if="safe.tokens && safe.tokens.length">
                  <div class="mg-label">Tokens</div>
                  <ul class="mg-tokens">
                    <li v-for="t in safe.tokens" :key="t.address"><b>{{ fmt(t.balance, t.decimals ?? 18) }}</b> <RouterLink :to="`/token/${t.address}`">{{ t.symbol || short(t.address, 6, 4) }}</RouterLink></li>
                  </ul>
                </template>
                <div class="mg-label">Owners</div>
                <ul class="mg-owners"><li v-for="o in safe.owners" :key="o"><Addr :address="o" full /><span v-if="o === me" class="pill">you</span></li></ul>
                <p class="mg-p faint">To fund the Safe, send {{ symbol }} or tokens to its address from any wallet. <RouterLink :to="`/address/${safe.address}`">All transactions of this address</RouterLink></p>
              </div></section>

              <section class="card"><div class="card-b stack-sm">
                <h2>New transaction</h2>
                <p v-if="!isOwner" class="mg-p faint">Only an owner can propose and sign. {{ me ? 'The connected wallet is not an owner of this Safe.' : 'Connect an owner wallet.' }}</p>
                <template v-else>
                  <div class="seg mg-seg" role="tablist" aria-label="Transaction type">
                    <button type="button" :class="{ on: kind === 'send' }" @click="kind = 'send'">Send {{ symbol }}</button>
                    <button type="button" :class="{ on: kind === 'token' }" @click="kind = 'token'">Send token</button>
                    <button type="button" :class="{ on: kind === 'owners' }" @click="kind = 'owners'">Owners and threshold</button>
                    <button type="button" :class="{ on: kind === 'custom' }" @click="kind = 'custom'">Contract call</button>
                    <button v-if="govRole" type="button" :class="{ on: kind === 'governance' }" @click="kind = 'governance'">Governance</button>
                  </div>
                  <template v-if="kind === 'governance'">
                    <label class="field"><span>Action</span>
                      <select v-model="f.govAction">
                        <template v-if="govRole.proposerOf.length">
                          <option value="queue-send">Queue: pay {{ symbol }} from the timelock</option>
                          <option value="queue-token">Queue: pay a token from the timelock</option>
                          <option value="queue-unpause" :disabled="!gov.pausable.length">Queue: unpause a contract</option>
                          <option value="queue-delay">Queue: change the timelock delay</option>
                          <option value="queue-call">Queue: other contract call</option>
                        </template>
                        <option v-if="govRole.cancellerOf.length" value="cancel">Cancel a queued operation</option>
                        <option v-if="govRole.guardianOf.length" value="pause">Pause a contract now (guardian)</option>
                      </select></label>
                    <label v-if="f.govAction.startsWith('queue') && govRole.proposerOf.length > 1" class="field"><span>Timelock</span>
                      <select v-model="f.timelock"><option v-for="t in govRole.proposerOf" :key="t.address" :value="t.address">{{ t.label }}</option></select></label>
                    <template v-if="f.govAction === 'queue-send' || f.govAction === 'queue-token' || f.govAction === 'queue-call'">
                      <label v-if="f.govAction === 'queue-token'" class="field"><span>Token contract</span><input v-model="f.token" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off">
                        <small v-if="f.tokenInfo && f.tokenInfo.error" class="err-text">{{ f.tokenInfo.error }}</small><small v-else-if="f.tokenInfo" class="faint">{{ f.tokenInfo.symbol }}</small></label>
                      <label class="field"><span>{{ f.govAction === 'queue-call' ? 'Contract' : 'Recipient' }}</span><input v-model="f.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                      <label class="field mg-amt"><span>Amount{{ f.govAction === 'queue-call' ? ' (' + symbol + ', optional)' : '' }}</span><input v-model="f.amount" inputmode="decimal" placeholder="e.g. 10" autocomplete="off"></label>
                      <label v-if="f.govAction === 'queue-call'" class="field"><span>Call data (hex)</span><textarea v-model="f.data" rows="3" class="mono" spellcheck="false" /></label>
                    </template>
                    <label v-if="f.govAction === 'queue-unpause' || f.govAction === 'pause'" class="field"><span>Contract</span>
                      <select v-model="f.target"><option value="" disabled>Pick a contract</option><option v-for="p in (f.govAction === 'pause' ? govRole.guardianOf : gov.pausable)" :key="p.address" :value="p.address">{{ p.name }} ({{ p.paused ? 'paused' : 'active' }})</option></select></label>
                    <label v-if="f.govAction === 'queue-delay'" class="field mg-amt"><span>New delay (hours)</span><input v-model="f.delayHours" inputmode="numeric" placeholder="48" autocomplete="off"></label>
                    <label v-if="f.govAction === 'cancel'" class="field"><span>Queued operation</span>
                      <select v-model="f.opId"><option value="" disabled>Pick an operation</option><option v-for="o in gov.operations.filter((x) => x.status === 'queued' || x.status === 'ready')" :key="o.id" :value="o.id">{{ o.title || o.calls[0].text }} ({{ o.status }})</option></select></label>
                    <p class="mg-p faint">{{ f.govAction === 'pause' ? 'Pausing takes effect as soon as this Safe transaction runs. Unpausing later needs a queued proposal (48 hours).' : f.govAction === 'cancel' ? 'A cancelled operation can never run. Queue it again if it was a mistake.' : 'After the owners sign and execute this, the action waits in the timelock in public view; then anyone can run it from the Governance page.' }}</p>
                  </template>
                  <label v-if="kind === 'token'" class="field"><span>Token contract</span><input v-model="f.token" class="mono" list="mg-tokens" placeholder="0x… or pick a token the Safe holds" spellcheck="false" autocomplete="off">
                    <datalist id="mg-tokens"><option v-for="t in safe.tokens || []" :key="t.address" :value="t.address">{{ t.symbol }}</option></datalist>
                    <small v-if="f.tokenInfo && !f.tokenInfo.error" class="faint">{{ f.tokenInfo.symbol }} · Safe balance {{ fmt(f.tokenInfo.balance, f.tokenInfo.decimals) }}</small>
                    <small v-else-if="f.tokenInfo" class="err-text">{{ f.tokenInfo.error }}</small></label>
                  <template v-if="kind !== 'owners' && kind !== 'governance'">
                    <label class="field"><span>{{ kind === 'custom' ? 'Contract' : 'Recipient' }}</span><input v-model="f.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label class="field mg-amt"><span>Amount ({{ kind === 'token' ? (f.tokenInfo && f.tokenInfo.symbol) || 'token' : symbol }}){{ kind === 'custom' ? ', optional' : '' }}</span><input v-model="f.amount" inputmode="decimal" placeholder="e.g. 10" autocomplete="off"></label>
                    <label v-if="kind === 'custom'" class="field"><span>Call data (hex)</span><textarea v-model="f.data" rows="3" class="mono" spellcheck="false" /></label>
                  </template>
                  <template v-else-if="kind === 'owners'">
                    <label class="field mg-th"><span>Change</span>
                      <select v-model="f.ownerAction"><option value="add">Add an owner</option><option value="remove">Remove an owner</option><option value="replace">Replace an owner</option><option value="threshold">Change the threshold</option></select></label>
                    <label v-if="f.ownerAction === 'add'" class="field"><span>New owner</span><input v-model="f.owner" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label v-if="f.ownerAction === 'remove' || f.ownerAction === 'replace'" class="field"><span>Owner</span>
                      <select v-model="f.owner"><option value="" disabled>Pick an owner</option><option v-for="o in safe.owners" :key="o" :value="o">{{ o }}</option></select></label>
                    <label v-if="f.ownerAction === 'replace'" class="field"><span>New owner</span><input v-model="f.newOwner" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label v-if="f.ownerAction !== 'replace'" class="field mg-th"><span>Threshold afterwards</span>
                      <select v-model.number="f.newThreshold"><option v-for="n in maxThreshold" :key="n" :value="n">{{ n }} of {{ maxThreshold }}</option></select></label>
                  </template>
                  <div class="mg-row">
                    <label class="field mg-nonce"><span>Nonce</span><input v-model="nonce" inputmode="numeric"></label>
                    <label class="field mg-note"><span>Note for the other owners (optional, public)</span><input v-model="f.note" maxlength="200" autocomplete="off"></label>
                  </div>
                  <p v-if="draft.error && touched" class="err-text mg-p">{{ draft.error }}</p>
                  <div v-else-if="draft.tx" class="mg-preview">
                    <b>{{ draft.text }}</b>
                    <span class="faint">Nonce {{ draft.tx.nonce }}. Your wallet shows the details to sign: to, value, data and the Safe address. Signing is free and sends nothing.</span>
                    <span v-if="draft.replaces.length" class="t-warn">Another transaction already waits with nonce {{ draft.tx.nonce }}: only one of them can ever be executed.</span>
                  </div>
                  <div class="mg-row"><button class="btn primary" type="button" :disabled="!!busy || !!draft.error" @click="propose"><Icon name="pen" />{{ busy === 'propose' ? 'Check your wallet…' : 'Sign and propose' }}</button></div>
                </template>
              </div></section>

              <section class="card">
                <div class="card-h"><h2>Waiting for signatures or execution</h2></div>
                <div v-if="!safe.queue.length" class="card-b faint">Nothing waiting.</div>
                <ul v-else class="mg-queue">
                  <li v-for="p in safe.queue" :key="p.safeTxHash" :class="{ ready: p.status === 'ready' }">
                    <div class="mg-q-main">
                      <span class="mg-nonce-b">#{{ p.nonce }}</span>
                      <div class="mg-q-text">
                        <b>{{ describe(p.tx) }}</b>
                        <span v-if="p.note" class="faint">“{{ p.note }}”</span>
                        <span class="faint mono">{{ short(p.safeTxHash, 10, 8) }}</span>
                      </div>
                      <span class="mg-conf" :class="p.confirmations >= p.threshold ? 't-ok' : ''"><b>{{ p.confirmations }}</b> of {{ p.threshold }} signed</span>
                    </div>
                    <div class="mg-sigs">
                      <span v-for="o in safe.owners" :key="o" class="mg-sig" :class="{ on: p.signatures.some((s) => s.owner === o) }">
                        <Icon :name="p.signatures.some((s) => s.owner === o) ? 'check' : 'clock'" />{{ short(o, 6, 4) }}{{ o === me ? ' (you)' : '' }}</span>
                    </div>
                    <div class="mg-row">
                      <button v-if="isOwner && !p.signatures.some((s) => s.owner === me)" class="btn sm" type="button" :disabled="!!busy" @click="signProposal(p)"><Icon name="pen" />Sign</button>
                      <button v-if="canExecute(p)" class="btn primary sm" type="button" :disabled="!!busy" @click="execute(p)"><Icon name="arrowRight" />{{ busy === p.safeTxHash ? 'Working…' : p.confirmations >= p.threshold ? 'Execute' : 'Approve and execute' }}</button>
                      <span v-else-if="p.nonce > safe.nonce" class="faint">Waits for nonce {{ safe.nonce }} first</span>
                      <button v-if="isOwner && !(p.tx.to === safe.address && p.tx.data === '0x' && p.tx.value === '0')" class="btn sm" type="button" :disabled="!!busy" @click="reject(p)"><Icon name="x" />Reject</button>
                    </div>
                  </li>
                </ul>
              </section>

              <section class="card">
                <div class="card-h"><h2>History</h2></div>
                <div v-if="!safe.history.length" class="card-b faint">No transactions executed yet.</div>
                <div v-else class="table-wrap"><table>
                  <thead><tr><th>Nonce</th><th>Transaction</th><th>Result</th><th>Tx</th></tr></thead>
                  <tbody>
                    <tr v-for="h in safe.history" :key="h.txHash">
                      <td>{{ h.nonce }}</td>
                      <td>{{ h.to ? describe({ to: h.to, value: h.value, data: h.data, nonce: h.nonce }) : '' }}</td>
                      <td><span :class="h.success ? 't-ok' : 't-bad'">{{ h.success ? 'Executed' : 'Failed' }}</span></td>
                      <td><RouterLink class="mono" :to="`/tx/${h.txHash}`">{{ short(h.txHash, 10, 6) }}</RouterLink></td>
                    </tr>
                  </tbody>
                </table></div>
              </section>
            </template>
          </template>
        </div>

        <aside class="mg-side">
          <section class="card"><div class="card-b mg-help">
            <h3>How it works</h3>
            <ul>
              <li>A Safe has several owners and a threshold, for example 2 of 3.</li>
              <li>One owner proposes a transaction and signs it in their wallet. Signing is free.</li>
              <li>The other owners open this Safe here and sign too.</li>
              <li>When enough owners have signed, any owner executes it and pays the network fee.</li>
              <li>Each nonce runs once. To cancel a waiting transaction, owners sign a rejection with the same nonce.</li>
              <li>Proposals and signatures are kept by this explorer so owners can sign from different devices. They are public and cannot move funds on their own.</li>
            </ul>
          </div></section>
          <section class="card"><div class="card-b mg-help">
            <h3>Contracts on {{ chainName() }}</h3>
            <dl class="mg-ctr">
              <div v-for="(x, k) in c" :key="k"><dt>{{ k }}</dt><dd><RouterLink class="mono" :to="`/address/${x.address}`">{{ short(x.address, 8, 6) }}</RouterLink><Icon v-if="x.verified" name="badgeCheck" class="t-ok" /></dd></div>
            </dl>
            <p class="mg-p faint">Safe 1.4.1, unmodified: the code on {{ chainName() }} is byte-for-byte the audited code Safe deployed on Ethereum{{ isTestnet() ? '' : '' }}.</p>
          </div></section>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mg-grid { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 20px; align-items: start; }
.mg-main { display: grid; gap: 20px; min-width: 0; }
.mg-side { display: grid; gap: 20px; position: sticky; top: 84px; }
.mg-row { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; }
.mg-open { display: flex; gap: 8px; margin-left: auto; flex: 1 1 320px; max-width: 520px; }
.mg-open input { flex: 1; min-width: 0; border: 1px solid var(--border); border-radius: 9px; background: var(--surface); color: var(--text); padding: 8px 10px; font-size: 12.5px; }
.card-h h2, .mg-create h2, .card-b > h2 { margin: 0; font: 600 16px/1.3 var(--display); }
.mg-th { max-width: 260px; }
.mg-amt { max-width: 280px; }
.mg-nonce { max-width: 110px; }
.mg-note { flex: 1; min-width: 200px; }
.mg-p { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-2); }
.mg-errs { margin: 0; padding-left: 18px; font-size: 13px; }
.mg-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; align-items: flex-start; margin-bottom: 14px; }
.mg-label { font-size: 11.5px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--text-3); margin-bottom: 4px; }
.mg-addr { font-size: 14px; overflow-wrap: anywhere; display: flex; align-items: center; gap: 6px; }
.mg-bal b { font: 600 20px var(--display); font-variant-numeric: tabular-nums; }
.mg-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px 20px; margin: 0 0 14px; }
.mg-facts dt { font-size: 12px; color: var(--text-3); }
.mg-tokens { list-style: none; margin: 0 0 14px; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 13.5px; }
.mg-tokens b { font-variant-numeric: tabular-nums; }
.mg-facts dd { margin: 2px 0 0; font-size: 13.5px; }
.mg-owners { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 6px; }
.mg-owners li { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; min-width: 0; overflow-wrap: anywhere; }
.pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--brand-soft); color: var(--brand); font-weight: 600; }
.mg-seg { align-self: start; justify-self: start; flex-wrap: wrap; }
.mg-seg button { padding: 7px 14px; font-size: 13px; }
.mg-preview { display: grid; gap: 4px; padding: 12px 14px; border-radius: 10px; background: var(--surface-2); font-size: 13px; overflow-wrap: anywhere; }
.mg-queue { list-style: none; margin: 0; padding: 0; }
.mg-queue li { display: grid; gap: 10px; padding: 14px 18px; border-top: 1px solid var(--border); }
.mg-queue li.ready { box-shadow: inset 3px 0 0 var(--ok); }
.mg-q-main { display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.mg-q-text { display: grid; gap: 3px; flex: 1; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.mg-nonce-b { font: 600 13px var(--mono); color: var(--text-3); padding-top: 1px; }
.mg-conf { font-size: 13px; white-space: nowrap; }
.mg-sigs { display: flex; flex-wrap: wrap; gap: 6px; }
.mg-sig { display: inline-flex; align-items: center; gap: 4px; font: 12px var(--mono); padding: 3px 8px; border-radius: 999px; background: var(--surface-2); color: var(--text-3); }
.mg-sig.on { background: color-mix(in srgb, var(--ok) 14%, transparent); color: var(--ok); }
.mg-sig .icon { width: 12px; height: 12px; }
.mg-help h3 { margin: 0 0 12px; font: 600 14px var(--display); }
.mg-help ul { margin: 0; padding-left: 18px; display: grid; gap: 9px; color: var(--text-2); font-size: 13px; line-height: 1.5; }
.mg-ctr { display: grid; gap: 8px; margin: 0 0 12px; }
.mg-ctr div { display: flex; justify-content: space-between; gap: 10px; font-size: 12.5px; }
.mg-ctr dt { color: var(--text-3); }
.mg-ctr dd { margin: 0; display: inline-flex; gap: 6px; align-items: center; }
.mg-ctr .icon { width: 14px; height: 14px; }
.mg-na { display: flex; gap: 16px; align-items: flex-start; }
.mg-na .icon { width: 28px; height: 28px; color: var(--brand); flex: none; }
.mg-na h3 { margin: 0 0 6px; font: 600 16px var(--display); }
.mg-na p { margin: 0; color: var(--text-2); }
.t-ok { color: var(--ok); }
.t-warn { color: var(--warn); }
.t-bad { color: var(--bad); }
@media (max-width: 1020px) {
  .mg-grid { grid-template-columns: 1fr; }
  .mg-side { position: static; }
}
@media (max-width: 600px) {
  .mg-open { margin-left: 0; flex-basis: 100%; }
  .mg-queue li { padding: 14px; }
}
</style>
