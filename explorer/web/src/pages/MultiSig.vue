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
import { wallet, connect, ensureChain, hasWallet, restoreAccount, sendTransaction, signTypedData, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { FUNDS, safeMismatch } from '../lib/pins.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { chainName, isTestnet, store, toast } from '../lib/store.js';
import { short } from '../lib/format.js';
import {
  SAFE_ABI, FACTORY_ABI, ERC20_ABI, checkOwners, createSafeCall, predictSafeAddress, safeTxTypedData, typedDataJson, normalizeTx,
  packSignatures, execCall, templates, describeTx, explainSafeError, safeTxHash, queueExport, queueImportList, replacements,
  isRejection, readyInOrder, rowMismatch,
} from '../lib/multisig-core.js';
import { pqFromApi } from '../lib/pq-core.js';
import { VAULT_ABI, actions as govActions, scheduleTx, cancelTx, saltOf, decodeTimelockTx, describeAction, describeOperation, describeTimelock, GOVERNANCE_DELAY_SECONDS } from '../lib/governance-core.js';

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
// the Safe checks owner signatures with ecrecover, which gives
// nothing for a hybrid account. Such an owner approves on chain (approveHash, a normal transaction from the account) instead of
// signing; the explorer reads the approval from the Safe. The answer comes from /api/pq-account (the node).
const myPq = ref(null);
const hybrid = computed(() => !!(myPq.value && myPq.value.active && myPq.value.enrolled && myPq.value.address.toLowerCase() === me.value));
watch(me, async (a) => {
  myPq.value = null;
  if (!a) return;
  const got = pqFromApi(await api(`/pq-account/${a}`).catch(() => null), a);
  if (me.value === a) myPq.value = got;
}, { immediate: true });
const usableSigs = (p) => p.signatures.filter((s) => s.usable !== false);
const hasMine = (p) => usableSigs(p).some((s) => s.owner === me.value);
async function approveOnChain(hash) {
  const who = wallet.account || (await connect());
  await ensureChain();
  const tx = await sendTransaction({ to: safeAddr.value, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'approveHash', args: [hash] }), expect: who });
  toast('Approving on chain…');
  const r = await waitForReceipt(tx);
  if (!r) throw new Error('No receipt yet. Check the transaction in a minute, then press the button again.');
  if (r.status !== '0x1') throw new Error('The approval did not succeed on chain.');
}

const tokenMeta = ref({});
const onList = (token) => ((info.value && info.value.listed) || []).includes(String(token).toLowerCase());
// the calls a timelock is asked to queue: their tokens are named too
function inner(tx) {
  const d = decodeTimelockTx(tx, tx.to);
  return d ? (d.kind === 'schedule' ? [d.action] : d.calls || []).slice(0, 20).map((x) => ({ to: x.target, data: x.data })) : [];
}
async function loadTokenMeta() {
  const outer = [...(safe.value.queue || []).map((p) => p.tx), ...(safe.value.history || []).filter((h) => h.data)];
  const txs = [...outer, ...outer.flatMap(inner)];
  for (const t of txs) {
    const to = String(t.to || '').toLowerCase();
    if (!t.data || t.data === '0x' || tokenMeta.value[to] !== undefined || to === safeAddr.value) continue;
    try {
      decodeFunctionData({ abi: ERC20_ABI, data: t.data });
      tokenMeta.value[to] = null;
      const [sym, dec] = await Promise.all([read(to, ERC20_ABI, 'symbol'), read(to, ERC20_ABI, 'decimals')]);
      tokenMeta.value = { ...tokenMeta.value, [to]: { symbol: sym, decimals: Number(dec), listed: onList(to) } };
    } catch {
      tokenMeta.value[to] = null;
    }
  }
}
// what a transaction does: { text, warn, to, sent, fn, bytes } (lib/multisig-core.js). Signers read it here before their wallet
// shows it as plain numbers, so nothing that is signed may be missing: where it goes, the coins with it, the call.
const explain = (tx) => {
  const tokens = Object.fromEntries(Object.entries(tokenMeta.value).filter(([, v]) => v));
  const base = describeTx({ safe: safeAddr.value, tx: { ...tx, nonce: tx.nonce ?? 0 }, symbol: symbol.value, tokens });
  const also = base.sent && base.kind !== 'send' ? `, together with ${base.sent}` : '';
  try {
    if (gov.value && gov.value.available) {
      const words = { symbol: symbol.value, names: govNames.value, tokens };
      for (const t of gov.value.timelocks) {
        const say = describeTimelock(decodeTimelockTx(tx, t.address), { label: t.label, operations: gov.value.operations, ...words });
        if (say) return { ...base, text: say.text + also, warn: say.warn };
      }
      const p = gov.value.pausable.find((x) => x.address === String(tx.to).toLowerCase());
      if (p && tx.data && tx.data !== '0x') {
        const say = describeAction({ target: tx.to, value: tx.value, data: tx.data }, words);
        return { ...base, text: say.text, warn: say.warn };
      }
    }
  } catch {
  }
  return base;
};
const facts = (tx) => {
  try {
    return explain(tx);
  } catch {
    return { text: 'This page cannot read this transaction', warn: 'Do not sign it before you know what it does.', to: tx.to, sent: null, fn: null, bytes: 0 };
  }
};
const describe = (tx) => facts(tx).text;
// null, or why a waiting transaction is refused: its hash is computed here, never taken from the server
const refused = (p) => rowMismatch({ chainId: info.value.chainId, safe: safeAddr.value, p });
// the Safe's queue with what each transaction does, and what else waits with the same nonce
const queue = computed(() => {
  const list = (safe.value && safe.value.queue) || [];
  return list.map((p) => {
    const twins = list.filter((x) => x.nonce === p.nonce && x.safeTxHash !== p.safeTxHash);
    const rejected = !isRejection(p.tx, safeAddr.value) && twins.some((x) => isRejection(x.tx, safeAddr.value) && x.confirmations >= x.threshold && !refused(x));
    return { ...p, says: facts(p.tx), bad: refused(p), shares: twins.length > 0, rejected };
  });
});
// what ran, and what lost its nonce to another transaction and can never run
const past = computed(() => (!safe.value || !safe.value.isSafe ? [] : [
  ...(safe.value.history || []).map((h) => ({ ...h, key: h.txHash + h.safeTxHash, result: h.success ? 'Executed' : 'Failed' })),
  ...(safe.value.replaced || []).map((p) => ({ ...p.tx, nonce: p.nonce, key: p.safeTxHash, result: 'Replaced' })),
].sort((a, b) => (b.nonce ?? 0) - (a.nonce ?? 0))));

const ownersText = ref('');
const EXTRA = { module: 'Module: can move everything without a signature', guard: 'Guard: can block every transaction', handler: 'Fallback handler: not the OysBio one' };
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
    const who = wallet.account || (await connect());
    // the factory, the Safe and its handler must be the ones built into this page for this chain
    const bad = safeMismatch((await ensureChain()).chainId, c.value);
    if (bad) throw new Error(bad);
    const call = createSafeCall({ factory: c.value.SafeProxyFactory.address, singleton: c.value.SafeL2.address, fallbackHandler: c.value.CompatibilityFallbackHandler.address, owners: ownerCheck.value.owners, threshold: ownerCheck.value.threshold, saltNonce: saltNonce.value });
    const hash = await sendTransaction({ to: call.to, data: call.data, expect: who });
    toast('Creating the Safe…');
    const r = mustSucceed(await waitForReceipt(hash), 'The creation transaction failed.');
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
// the fee vault pays out only on the order of its owner, a timelock: the Safe that proposes in that timelock can queue it
const vaultOwner = ref('');
const feeVault = computed(() => { const x = info.value && FUNDS[Number(info.value.chainId)]; return x ? x.feeVault : null; });
watch(feeVault, async (v) => { vaultOwner.value = v ? String(await read(v, VAULT_ABI, 'owner').catch(() => '')).toLowerCase() : ''; }, { immediate: true });
const vaultLock = computed(() => (govRole.value && vaultOwner.value && govRole.value.proposerOf.find((t) => t.address === vaultOwner.value)) || null);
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
const opText = (o) => {
  const t = describeOperation(o, { symbol: symbol.value, names: govNames.value }) || 'This page cannot check what it does';
  return t.length > 160 ? `${t.slice(0, 160)}…` : t;
};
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
    // a late answer for an earlier address is dropped
    if (f.value.token === t) f.value.tokenInfo = { symbol: sym, decimals: Number(dec), balance: bal, listed: onList(t.trim()) };
    tokenMeta.value = { ...tokenMeta.value, [t.trim().toLowerCase()]: { symbol: sym, decimals: Number(dec), listed: onList(t.trim()) } };
  } catch {
    if (f.value.token === t) f.value.tokenInfo = { error: 'Not an ERC-20 token.' };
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
        const tl = a === 'queue-vault' ? vaultLock.value : r.proposerOf.find((t) => t.address === v.timelock) || r.proposerOf[0];
        if (!tl) throw new Error('This Safe cannot queue in a timelock.');
        if (!v.note.trim()) throw new Error('Give the proposal a title (the note): it is shown on the Governance page.');
        let action;
        if (a === 'queue-send') {
          if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
          action = govActions.sendNative({ to: v.to.trim(), amount: v.amount.trim() });
        } else if (a === 'queue-vault') {
          if (!(Number(v.amount) > 0)) throw new Error('Enter the amount.');
          action = govActions.vaultWithdraw({ vault: feeVault.value, to: v.to.trim(), amount: v.amount.trim() });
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
    const says = explain(full);
    return { tx: full, text: says.text, warn: says.warn, replaces: (s.queue || []).filter((p) => p.nonce === n) };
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
    if (hybrid.value) {
      await approveOnChain(safeTxHash({ chainId: info.value.chainId, safe: safeAddr.value, tx: draft.value.tx }));
      await post('/multisig/propose', { safe: safeAddr.value, tx: plain(draft.value.tx), approvedBy: me.value, note: f.value.note });
    } else {
      const signature = await approve(draft.value.tx);
      await post('/multisig/propose', { safe: safeAddr.value, tx: plain(draft.value.tx), signature, note: f.value.note });
    }
    toast(hybrid.value ? 'Proposed and approved on chain. Other owners can sign it now.' : 'Proposed and signed. Other owners can sign it now.');
    f.value = { ...f.value, to: '', amount: '', data: '0x', owner: '', newOwner: '', note: '' };
    await loadSafe();
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
  }
}
// ?pay=send|timelock|vault&to=…&amount=…&note=…: a payment prepared on another page fills the form; nothing is proposed or signed
// before an owner has checked it and pressed the button
const prepared = computed(() => {
  const q = route.query;
  const way = { send: 'send', timelock: 'queue-send', vault: 'queue-vault' }[q.pay];
  const to = String(q.to || '');
  const amount = String(q.amount || '');
  if (!way || !isAddress(to) || !/^\d{1,12}(\.\d{1,18})?$/.test(amount) || !(Number(amount) > 0)) return null;
  return { way, to: getAddress(to), amount, note: String(q.note || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) };
});
let filled = '';
watch([prepared, isOwner, govRole, vaultLock], () => {
  const p = prepared.value;
  const key = JSON.stringify([safeAddr.value, p]);
  if (!p || !isOwner.value || filled === key || (p.way !== 'send' && !govRole.value) || (p.way === 'queue-vault' && !vaultLock.value)) return;
  filled = key;
  kind.value = p.way === 'send' ? 'send' : 'governance';
  f.value = { ...f.value, to: p.to, amount: p.amount, note: p.note, ...(p.way === 'send' ? {} : { govAction: p.way }) };
}, { immediate: true });
// ?replace=<old>-<new>,…: the owner changes of this link as transactions, at the next nonce of the Safe. One that already waits
// (the same content, so the same hash) is not proposed again; other transactions in the queue stop it, because the order counts.
const swapPlan = computed(() => {
  const q = route.query.replace;
  if (!q || !safe.value || !safe.value.isSafe || !info.value) return null;
  try {
    const list = replacements({ safe: safeAddr.value, owners: safe.value.owners, query: q, nonce: safe.value.nonce }).map((x) => ({ ...x, hash: safeTxHash({ chainId: info.value.chainId, safe: safeAddr.value, tx: x.tx }).toLowerCase() }));
    const waits = (safe.value.queue || []).map((p) => p.safeTxHash.toLowerCase());
    if (list.length && waits.some((h) => !list.some((x) => x.hash === h))) return { list, error: 'Another transaction waits in this Safe. Execute or reject it first.' };
    // the owner the first change takes out cannot sign the later ones: its signature would no longer count
    if (list.length > 1 && me.value === list[0].oldOwner.toLowerCase()) return { list, error: `This wallet is replaced first, so it cannot sign the second change. Connect another owner wallet.` };
    const mine = (h) => (safe.value.queue || []).some((p) => p.safeTxHash.toLowerCase() === h && hasMine(p));
    return { list, open: list.filter((x) => !mine(x.hash)) };
  } catch (e) {
    return { list: [], error: e.message };
  }
});
async function proposeSwaps() {
  busy.value = 'swaps';
  try {
    for (const x of swapPlan.value.open) {
      const signature = await approve(x.tx);
      await post('/multisig/propose', { safe: safeAddr.value, tx: plain(x.tx), signature, note: 'Owner change' });
    }
    toast('Signed. The other owners can sign now.');
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
    await loadSafe(true);
  }
}
// every waiting transaction from the next nonce on that has its signatures: executed one after the other
const ready = computed(() => (!safe.value || !safe.value.isSafe || !info.value ? { list: [], choose: null }
  : readyInOrder({ queue: safe.value.queue, nonce: safe.value.nonce, safe: safeAddr.value, sound: (p) => !refused(p) })));
const readyRow = computed(() => ready.value.list);
async function executeRow() {
  for (let left = readyRow.value.length; left > 0 && readyRow.value.length; left--) {
    const p = readyRow.value[0];
    if (!(await execute(p))) return; // execute() has said why
    // the answer of the explorer is up to 15 seconds old; the next one is taken from the new state (its signatures too)
    for (let i = 0; i < 15 && safe.value.nonce <= p.nonce; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      await loadSafe(true);
    }
    if (safe.value.nonce <= p.nonce) return;
  }
}
async function signProposal(p) {
  busy.value = p.safeTxHash;
  try {
    const bad = refused(p);
    if (bad) throw new Error(bad);
    if (hybrid.value) {
      await approveOnChain(safeTxHash({ chainId: info.value.chainId, safe: safeAddr.value, tx: p.tx }));
      await post('/multisig/sign', { safeTxHash: p.safeTxHash, approvedBy: me.value });
      toast('Approved on chain.');
    } else {
      const signature = await approve(normalizeTx(p.tx));
      await post('/multisig/sign', { safeTxHash: p.safeTxHash, signature });
      toast('Signed.');
    }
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
    const note = `Reject the transaction with nonce ${p.nonce}`;
    if (hybrid.value) {
      await approveOnChain(safeTxHash({ chainId: info.value.chainId, safe: safeAddr.value, tx }));
      await post('/multisig/propose', { safe: safeAddr.value, tx: plain(tx), approvedBy: me.value, note });
    } else {
      const signature = await approve(tx);
      await post('/multisig/propose', { safe: safeAddr.value, tx: plain(tx), signature, note });
    }
    toast('Rejection proposed. It needs the same number of signatures.');
    await loadSafe(true);
  } catch (e) {
    toast(walletError(e));
  } finally {
    busy.value = '';
  }
}
// the waiting transactions and their signatures as a file the owners keep, and that file loaded again (for example into a
// restored or another explorer). Each transaction is checked against its own Safe hash here, and the server checks every
// signature again against the Safe on chain before it keeps it.
function exportQueue() {
  const text = JSON.stringify(queueExport({ chainId: info.value.chainId, safe: safeAddr.value, queue: safe.value.queue }), null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `safe-${safeAddr.value.slice(0, 10)}-queue.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importQueue(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  busy.value = 'import';
  try {
    if (file.size > 2_000_000) throw new Error('That file is too large for a Safe queue.');
    const list = queueImportList(JSON.parse(await file.text()), { chainId: info.value.chainId, safe: safeAddr.value, hashOf: safeTxHash });
    let kept = 0, lost = 0;
    const load = (p, s) => post('/multisig/propose', { safe: safeAddr.value, tx: p.tx, signature: s, note: p.note }).then(() => true, () => false);
    for (const p of list) {
      const left = [];
      for (const s of p.signatures) { if (await load(p, s)) kept++; else left.push(s); }
      // an owner with no room for a new transaction can still sign it once another owner's signature has brought it in
      for (const s of left) { if (left.length < p.signatures.length && await load(p, s)) kept++; else lost++; }
    }
    toast(`${kept} signature${kept === 1 ? '' : 's'} loaded${lost ? `, ${lost} refused (already executed, replaced or not from an owner)` : ''}.`);
    await loadSafe(true);
  } catch (e) {
    toast(e.message || 'That file could not be read.');
  } finally {
    busy.value = '';
  }
}
const canExecute = (p) => safe.value && p.nonce === safe.value.nonce && (p.confirmations >= p.threshold || (isOwner.value && p.confirmations >= p.threshold - 1 && !hasMine(p)));
async function execute(p) {
  busy.value = p.safeTxHash;
  try {
    const bad = refused(p);
    if (bad) throw new Error(bad);
    const who = wallet.account || (await connect());
    await ensureChain();
    const tx = normalizeTx(p.tx);
    const { signatures } = packSignatures(p.signatures, { executor: isOwner.value ? me.value : undefined, threshold: p.threshold });
    const call = execCall({ safe: safeAddr.value, tx, signatures });
    const sim = await post('/call', { to: call.to, data: call.data, from: me.value });
    if (sim.error) throw new Error(explainSafeError(sim.error) || sim.error);
    const hash = await sendTransaction({ to: call.to, data: call.data, expect: who });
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
    return ok;
  } catch (e) {
    toast(explainSafeError(e) || walletError(e));
  } finally {
    busy.value = '';
  }
}

onMounted(async () => {
  await loadInfo();
  if (c.value) {
    try { // no address is foretold for contracts this page does not know: money could be sent there before the Safe is made
      if (!safeMismatch((await network()).chainId, c.value)) proxyCode.value = await read(c.value.SafeProxyFactory.address, FACTORY_ABI, 'proxyCreationCode');
    } catch {}
  }
  if (wallet.account || (await restoreAccount())) {
    chainOk.value = true;
    loadMine();
  }
  await loadSafe();
  timer = everySeen(() => safeAddr.value && !busy.value && loadSafe(true), 8000);
});
onBeforeUnmount(() => clearSeen(timer));
</script>

<template>
  <div>
    <PageHead art="multisig" :crumbs="safeAddr ? [{ to: '/multisig', label: 'Multisig' }, short(safeAddr, 6, 4)] : ['Multisig']" title="Multisig." quiet="One wallet, several signers."
      :sub="`Wallets on ${chainName()} that need several people to approve each transaction (Safe ${info ? info.version : '1.4.1'}). Approvals are signatures in each owner's wallet; nothing moves until enough owners have signed.`" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="infoError" :message="infoError" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.available" class="card pg-na"><Spot k="lock" />
        <div><h3>Multisig is not available on {{ chainName() }} yet</h3><p>No Safe contracts are registered for this network.</p></div>
      </section>

      <template v-else>
        <!-- no Safe open: yours and the one you can open on the left, a new one on the right -->
        <div v-if="!safeAddr" class="pg-deal">
          <div class="pg-col">
            <section class="card pg-win mg-mine" aria-label="Your Safes">
              <div class="card-h"><h2>Your Safes</h2><span v-if="me && chainOk" class="tag-r mg-me">{{ short(me, 6, 4) }}</span></div>
              <div v-if="!wallet.account || !chainOk" class="pg-empty"><Spot k="wallet" />
                <b>Connect the wallet that holds your owner key</b>The Safes it can sign for show here.
                <button v-if="hasWallet()" class="btn primary mg-connect" type="button" @click="doConnect">Connect wallet</button>
                <p v-else class="pg-small">No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload this page.</p>
              </div>
              <p v-else-if="!mySafes || !mySafes.length" class="pg-empty"><Spot v-if="mySafes" k="empty" /><b>{{ mySafes ? 'No Safe yet' : 'Reading your Safes…' }}</b>{{ mySafes ? 'This address is not an owner of any Safe here. Create one, or open one by its address.' : '' }}</p>
              <ul v-else class="mg-safes">
                <li v-for="x in mySafes" :key="x.address"><RouterLink :to="`/multisig/${x.address}`">
                  <span class="mono">{{ short(x.address, 12, 10) }}</span><b>{{ x.threshold }} of {{ x.owners }}</b><small>since block {{ x.created }}</small><Icon name="arrowRight" /></RouterLink></li>
              </ul>
            </section>
            <section class="card" aria-label="Open a Safe">
              <div class="card-h"><h2>Open a Safe by its address</h2></div>
              <form class="mg-open" @submit.prevent="openSafe">
                <div class="field"><input v-model="openInput" class="mono" placeholder="0x…" aria-label="Safe address" spellcheck="false" autocomplete="off"></div>
                <button class="btn" type="submit">Open</button>
              </form>
            </section>
          </div>

          <section class="card iv pg-act mg-create" aria-label="Create a Safe">
            <h2>Create a Safe</h2>
            <label class="field" for="ms-owners">
              <span class="field-row"><span>Owners, one address per line</span><button v-if="me" class="btn sm" type="button" @click="addMe">Add my address</button></span>
              <textarea id="ms-owners" v-model="ownersText" rows="5" spellcheck="false" placeholder="0x1111…1111&#10;0x2222…2222&#10;0x3333…3333" />
            </label>
            <label class="field">
              <span>Signatures needed</span>
              <select v-model.number="threshold">
                <option v-for="n in Math.max(1, ownerCheck.owners.length)" :key="n" :value="n">{{ n }} of {{ Math.max(1, ownerCheck.owners.length) }}</option>
              </select>
            </label>
            <ul v-if="ownersText.trim() && ownerCheck.errors.length" class="mg-errs"><li v-for="e in ownerCheck.errors" :key="e" class="t-bad">{{ e }}</li></ul>
            <p v-if="predicted" class="pg-small">The Safe will be created at <b class="mono mg-at">{{ predicted }}</b>. Anyone may pay for the creation; only the owners above control it.</p>
            <p class="pg-small">Use 2 of 3 or 3 of 5 for funds that matter, with each owner key in a different person's own wallet, on their own device. A threshold of 1 is a shared wallet, not a multisig.</p>
            <div class="pg-do">
              <button class="btn primary pg-cta" type="button" :disabled="creating || !!ownerCheck.errors.length || !hasWallet()" @click="createSafe">{{ creating ? 'Creating…' : 'Create Safe' }}</button>
            </div>
          </section>
        </div>

        <template v-else>
          <ErrorState v-if="safeError" :message="safeError" />
          <Loading v-else-if="!safe" />
          <section v-else-if="!safe.isSafe" class="card pg-na"><Spot k="lost" /><div><h3>Not an OysBio Safe</h3><p>{{ safe.reason }}</p><RouterLink class="btn" to="/multisig">Back to your Safes</RouterLink></div></section>
          <template v-else>
            <div class="pg-deal">
              <div class="pg-col">
                <section class="card pg-win mg-this" aria-label="This Safe">
                  <div class="card-h"><h2>Safe {{ safe.version }}</h2><RouterLink class="tag-r" :to="`/address/${safe.address}`">All transactions</RouterLink></div>
                  <div class="mg-head">
                    <span>Balance</span>
                    <b>{{ fmt(safe.balance) }} <i>{{ symbol }}</i></b>
                    <div class="mg-addr mono">{{ safe.address }} <CopyBtn :text="safe.address" label="Copy Safe address" /></div>
                  </div>
                  <ul v-if="safe.tokens && safe.tokens.length" class="mg-tokens">
                    <li v-for="t in safe.tokens" :key="t.address"><span><RouterLink :to="`/token/${t.address}`">{{ t.symbol || short(t.address, 6, 4) }}</RouterLink><small v-if="t.listed === false" class="t-warn" data-test="ms-unlisted"> not on the OysBio list</small></span><b>{{ fmt(t.balance, t.decimals ?? 18) }}</b></li>
                  </ul>
                  <div class="mg-facts">
                    <div><span>Signatures needed</span><b>{{ safe.threshold }} of {{ safe.owners.length }}</b></div>
                    <div><span>Executed so far</span><b>{{ safe.nonce }}</b></div>
                    <div v-if="safe.created"><span>Created</span><b><RouterLink :to="safe.created.tx ? `/tx/${safe.created.tx}` : `/block/${safe.created.block}`">block {{ safe.created.block }}</RouterLink></b></div>
                  </div>
                </section>
                <section v-if="safe.extras && safe.extras.length" class="card" role="alert" aria-label="Added contracts" data-test="ms-extras">
                  <div class="card-h"><h2>This Safe has added contracts</h2></div>
                  <ul class="mg-owners">
                    <li v-for="x in safe.extras" :key="x.kind + x.address"><Addr :address="x.address" /><span class="t-bad">{{ EXTRA[x.kind] }}</span></li>
                  </ul>
                  <p class="mg-warn">A Safe made on this page has none of these. Do not put money in this Safe and do not sign unless you know who added them and why.</p>
                </section>
                <section class="card" aria-label="Owners">
                  <div class="card-h"><h2>Owners</h2><span class="tag-r">{{ safe.owners.length }}</span></div>
                  <ul class="mg-owners"><li v-for="o in safe.owners" :key="o"><Addr :address="o" /><span v-if="o === me" class="mg-you">you</span></li></ul>
                  <p class="pg-cap">To fund the Safe, send {{ symbol }} or tokens to its address from any wallet.</p>
                </section>
              </div>

              <section v-if="swapPlan" class="card iv pg-act mg-new" aria-label="Owner change" data-test="ms-swaps">
                <h2>Owner change</h2>
                <p v-if="!swapPlan.error && !swapPlan.list.length">The old owners of this link are no longer owners of this Safe. Nothing is left to do.</p>
                <template v-else>
                  <div v-for="x in swapPlan.list" :key="x.newOwner" class="mg-preview">
                    <b>Replace owner {{ x.oldOwner }} with {{ x.newOwner }}</b><span>Nonce {{ x.tx.nonce }}. The threshold stays {{ safe.threshold }} of {{ safe.owners.length }}.</span>
                  </div>
                  <p v-if="swapPlan.list.length" class="mg-warn">These addresses come from the link you opened. Sign only if the new addresses are wallets you made yourself: compare every character.</p>
                  <p v-if="swapPlan.error" class="pg-small t-bad" data-test="ms-swaps-error">{{ swapPlan.error }}</p>
                  <p v-else-if="isOwner && !swapPlan.open.length" class="pg-small">You have signed. {{ readyRow.length ? 'It can be executed below.' : 'The other owners sign next.' }}</p>
                  <div v-if="!me && hasWallet()" class="pg-do"><button class="btn primary pg-cta" type="button" @click="doConnect">Connect wallet</button></div>
                  <p v-else-if="!isOwner" class="pg-small">The connected wallet is not an owner of this Safe.</p>
                  <p v-else-if="hybrid" class="pg-small t-bad">A hybrid account cannot sign here. Connect another owner.</p>
                  <div v-else-if="!swapPlan.error && swapPlan.open.length" class="pg-do"><button class="btn primary pg-cta" type="button" data-test="ms-swaps-sign" :disabled="!!busy" @click="proposeSwaps">{{ busy === 'swaps' ? 'Check your wallet…' : swapPlan.open.length > 1 ? `Sign and propose all ${swapPlan.open.length}` : 'Sign and propose' }}</button></div>
                </template>
              </section>
              <section class="card iv pg-act mg-new" aria-label="New transaction">
                <h2>New transaction</h2>
                <p v-if="isOwner && hybrid" class="mg-hy" role="note" data-test="ms-hybrid">This wallet is a hybrid account (hybrid signatures, ECDSA + ML-DSA-44). The Safe cannot check its signatures, so this page approves on chain instead: proposing, approving and rejecting each send a small approveHash transaction from this account (gas applies).</p>
                <p v-if="route.query.pay && !prepared" class="mg-warn" role="alert" data-test="ms-prepared-bad">The payment in this link cannot be read: its address or its amount has a typing error. Go back to the page that made it and check them.</p>
                <div v-if="prepared" class="mg-preview" data-test="ms-prepared">
                  <b>{{ prepared.way === 'queue-vault' ? 'Withdraw from the fee vault' : 'Pay' }} {{ fmt(parseUnits(prepared.amount, 18)) }} {{ symbol }} to {{ prepared.to }}</b>
                  <span v-if="prepared.note">{{ prepared.note }}</span>
                  <span class="mg-warn">These values come from the link you opened. Compare the address and the amount before you sign.</span>
                </div>
                <template v-if="!isOwner">
                  <p>Only an owner can propose and sign. {{ me ? 'The connected wallet is not an owner of this Safe.' : 'Connect an owner wallet.' }}</p>
                  <dl class="pg-rows">
                    <div><dt>Signatures needed</dt><dd>{{ safe.threshold }} of {{ safe.owners.length }}</dd></div>
                    <div><dt>Next nonce</dt><dd>{{ safe.nonce }}</dd></div>
                    <div><dt>Waiting</dt><dd>{{ safe.queue.length }}</dd></div>
                  </dl>
                  <Spot class="iv-fill" k="lock" />
                  <div v-if="!me && hasWallet()" class="pg-do"><button class="btn primary pg-cta" type="button" @click="doConnect">Connect wallet</button></div>
                </template>
                <template v-else>
                  <div class="pg-chips" role="tablist" aria-label="Transaction type">
                    <button type="button" role="tab" :aria-selected="kind === 'send'" :class="{ on: kind === 'send' }" @click="kind = 'send'">Send {{ symbol }}</button>
                    <button type="button" role="tab" :aria-selected="kind === 'token'" :class="{ on: kind === 'token' }" @click="kind = 'token'">Send token</button>
                    <button type="button" role="tab" :aria-selected="kind === 'owners'" :class="{ on: kind === 'owners' }" @click="kind = 'owners'">Owners and threshold</button>
                    <button type="button" role="tab" :aria-selected="kind === 'custom'" :class="{ on: kind === 'custom' }" @click="kind = 'custom'">Contract call</button>
                    <button v-if="govRole" type="button" role="tab" :aria-selected="kind === 'governance'" :class="{ on: kind === 'governance' }" @click="kind = 'governance'">Governance</button>
                  </div>
                  <template v-if="kind === 'governance'">
                    <label class="field"><span>Action</span>
                      <select v-model="f.govAction">
                        <template v-if="govRole.proposerOf.length">
                          <option value="queue-send">Queue: pay {{ symbol }} from the timelock</option>
                          <option value="queue-token">Queue: pay a token from the timelock</option>
                          <option v-if="vaultLock" value="queue-vault">Queue: withdraw from the fee vault</option>
                          <option value="queue-unpause" :disabled="!gov.pausable.length">Queue: unpause a contract</option>
                          <option value="queue-delay">Queue: change the timelock delay</option>
                          <option value="queue-call">Queue: other contract call</option>
                        </template>
                        <option v-if="govRole.cancellerOf.length" value="cancel">Cancel a queued operation</option>
                        <option v-if="govRole.guardianOf.length" value="pause">Pause a contract now (guardian)</option>
                      </select></label>
                    <label v-if="f.govAction.startsWith('queue') && f.govAction !== 'queue-vault' && govRole.proposerOf.length > 1" class="field"><span>Timelock</span>
                      <select v-model="f.timelock"><option v-for="t in govRole.proposerOf" :key="t.address" :value="t.address">{{ t.label }}</option></select></label>
                    <template v-if="['queue-send', 'queue-token', 'queue-vault', 'queue-call'].includes(f.govAction)">
                      <label v-if="f.govAction === 'queue-token'" class="field"><span>Token contract</span><input v-model="f.token" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off">
                        <small v-if="f.tokenInfo && f.tokenInfo.error" class="err-text">{{ f.tokenInfo.error }}</small><small v-else-if="f.tokenInfo" class="faint">{{ f.tokenInfo.symbol }}<span v-if="!f.tokenInfo.listed" class="t-warn"> · not on the OysBio list</span></small></label>
                      <label class="field"><span>{{ f.govAction === 'queue-call' ? 'Contract' : 'Recipient' }}</span><input v-model="f.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                      <label class="field"><span>Amount <i v-if="f.govAction === 'queue-call'" class="sy">({{ symbol }}, optional)</i></span><input v-model="f.amount" inputmode="decimal" placeholder="e.g. 10" autocomplete="off"></label>
                      <label v-if="f.govAction === 'queue-call'" class="field"><span>Call data (hex)</span><textarea v-model="f.data" rows="3" class="mono" spellcheck="false" /></label>
                    </template>
                    <label v-if="f.govAction === 'queue-unpause' || f.govAction === 'pause'" class="field"><span>Contract</span>
                      <select v-model="f.target"><option value="" disabled>Pick a contract</option><option v-for="p in (f.govAction === 'pause' ? govRole.guardianOf : gov.pausable)" :key="p.address" :value="p.address">{{ p.name }} ({{ p.paused ? 'paused' : 'active' }})</option></select></label>
                    <label v-if="f.govAction === 'queue-delay'" class="field"><span>New delay (hours)</span><input v-model="f.delayHours" inputmode="numeric" placeholder="48" autocomplete="off"></label>
                    <label v-if="f.govAction === 'cancel'" class="field"><span>Queued operation</span>
                      <select v-model="f.opId"><option value="" disabled>Pick an operation</option><option v-for="o in gov.operations.filter((x) => x.status === 'queued' || x.status === 'ready')" :key="o.id" :value="o.id">{{ o.title ? `${o.title}: ` : '' }}{{ opText(o) }} ({{ o.status }})</option></select></label>
                    <p class="pg-small">{{ f.govAction === 'pause' ? 'Pausing takes effect as soon as this Safe transaction runs. Unpausing later needs a queued proposal (48 hours).' : f.govAction === 'cancel' ? 'A cancelled operation can never run. Queue it again if it was a mistake.' : 'After the owners sign and execute this, the action waits in the timelock in public view; then anyone can run it from the Governance page.' }}</p>
                  </template>
                  <label v-if="kind === 'token'" class="field"><span>Token contract</span><input v-model="f.token" class="mono" list="mg-tokens" placeholder="0x… or pick a token the Safe holds" spellcheck="false" autocomplete="off">
                    <datalist id="mg-tokens"><option v-for="t in safe.tokens || []" :key="t.address" :value="t.address">{{ t.symbol }}{{ t.listed === false ? ' (not on the OysBio list)' : '' }}</option></datalist>
                    <small v-if="f.tokenInfo && !f.tokenInfo.error" class="faint">{{ f.tokenInfo.symbol }} · Safe balance {{ fmt(f.tokenInfo.balance, f.tokenInfo.decimals) }}<span v-if="!f.tokenInfo.listed" class="t-warn"> · not on the OysBio list</span></small>
                    <small v-else-if="f.tokenInfo" class="err-text">{{ f.tokenInfo.error }}</small></label>
                  <template v-if="kind !== 'owners' && kind !== 'governance'">
                    <label class="field"><span>{{ kind === 'custom' ? 'Contract' : 'Recipient' }}</span><input v-model="f.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label class="field"><span>Amount <i class="sy">({{ kind === 'token' ? (f.tokenInfo && f.tokenInfo.symbol) || 'token' : symbol }})</i>{{ kind === 'custom' ? ', optional' : '' }}</span><input v-model="f.amount" inputmode="decimal" placeholder="e.g. 10" autocomplete="off"></label>
                    <label v-if="kind === 'custom'" class="field"><span>Call data (hex)</span><textarea v-model="f.data" rows="3" class="mono" spellcheck="false" /></label>
                  </template>
                  <template v-else-if="kind === 'owners'">
                    <label class="field"><span>Change</span>
                      <select v-model="f.ownerAction"><option value="add">Add an owner</option><option value="remove">Remove an owner</option><option value="replace">Replace an owner</option><option value="threshold">Change the threshold</option></select></label>
                    <label v-if="f.ownerAction === 'add'" class="field"><span>New owner</span><input v-model="f.owner" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label v-if="f.ownerAction === 'remove' || f.ownerAction === 'replace'" class="field"><span>Owner</span>
                      <select v-model="f.owner"><option value="" disabled>Pick an owner</option><option v-for="o in safe.owners" :key="o" :value="o">{{ o }}</option></select></label>
                    <label v-if="f.ownerAction === 'replace'" class="field"><span>New owner</span><input v-model="f.newOwner" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off"></label>
                    <label v-if="f.ownerAction !== 'replace'" class="field"><span>Threshold afterwards</span>
                      <select v-model.number="f.newThreshold"><option v-for="n in maxThreshold" :key="n" :value="n">{{ n }} of {{ maxThreshold }}</option></select></label>
                  </template>
                  <div class="mg-two">
                    <label class="field"><span>Nonce</span><input v-model="nonce" inputmode="numeric"></label>
                    <label class="field"><span>Note, public, optional</span><input v-model="f.note" maxlength="200" autocomplete="off" aria-label="Note for the other owners (optional, public)"></label>
                  </div>
                  <p v-if="draft.error && touched" class="pg-small t-bad">{{ draft.error }}</p>
                  <div v-else-if="draft.tx" class="mg-preview">
                    <b>{{ draft.text }}</b>
                    <span v-if="draft.warn" class="mg-warn" data-test="ms-draft-warn">{{ draft.warn }}</span>
                    <span>Nonce {{ draft.tx.nonce }}. Your wallet shows the details to sign: to, value, data and the Safe address. Signing is free and sends nothing.</span>
                    <span v-if="draft.replaces.length" class="t-warn">Another transaction already waits with nonce {{ draft.tx.nonce }}: only one of them can ever be executed.</span>
                  </div>
                  <div class="pg-do"><button class="btn primary pg-cta" type="button" :disabled="!!busy || !!draft.error" @click="propose">{{ busy === 'propose' ? 'Check your wallet…' : 'Sign and propose' }}</button></div>
                </template>
              </section>
            </div>

            <section class="card">
              <div class="card-h"><h2>Waiting for signatures or execution</h2><span class="tag-r">{{ safe.queue.length }}</span></div>
              <div class="mg-row" style="padding: 14px 24px" data-test="ms-backup">
                <button v-if="me && readyRow.length > 1" class="btn primary sm" type="button" data-test="ms-execute-all" :disabled="!!busy" @click="executeRow">Execute all {{ readyRow.length }} in order</button>
                <span v-if="ready.choose !== null" class="pg-small t-warn" data-test="ms-choose">More than one transaction with nonce {{ ready.choose }} is signed. Choose one of them below.</span>
                <button v-if="safe.queue.length" class="btn sm" type="button" @click="exportQueue">Save the queue as a file</button>
                <label class="btn sm" :class="{ disabled: !!busy }">Load a saved queue<input type="file" accept="application/json,.json" hidden :disabled="!!busy" @change="importQueue"></label>
              </div>
              <p v-if="!safe.queue.length" class="pg-empty"><Spot k="empty" /><b>Nothing waiting</b>A proposed transaction shows here until enough owners have signed and one of them executes it.</p>
                <ul v-else class="mg-queue">
                  <li v-for="p in queue" :key="p.safeTxHash" :class="{ ready: p.status === 'ready' }">
                    <div class="mg-q-main">
                      <span class="mg-nonce-b">#{{ p.nonce }}</span>
                      <div class="mg-q-text">
                        <b data-test="ms-says">{{ p.says.text }}</b>
                        <span v-if="p.note" class="faint">“{{ p.note }}”</span>
                        <span class="faint mono">{{ short(p.safeTxHash, 10, 8) }}</span>
                      </div>
                      <span class="mg-conf" :class="p.confirmations >= p.threshold ? 't-ok' : ''"><b>{{ p.confirmations }}</b> of {{ p.threshold }} signed</span>
                    </div>
                    <p v-if="p.bad" class="mg-warn" role="alert" data-test="ms-bad">{{ p.bad }}</p>
                    <p v-if="p.rejected" class="mg-warn" role="alert" data-test="ms-rejected">The owners have signed a rejection of this transaction. Execute the rejection, not this one.</p>
                    <p v-else-if="p.shares" class="pg-small t-warn" data-test="ms-shares">Another transaction waits with nonce {{ p.nonce }}: only one of them can ever run.</p>
                    <p v-if="p.says.warn" class="mg-warn" role="alert" data-test="ms-warn">{{ p.says.warn }}</p>
                    <dl class="mg-raw" data-test="ms-raw">
                      <div><dt>Goes to</dt><dd><RouterLink class="mono" :to="`/address/${p.tx.to}`">{{ p.tx.to }}</RouterLink></dd></div>
                      <div><dt>Coins with it</dt><dd>{{ p.says.sent || `0 ${symbol}` }}</dd></div>
                      <div v-if="p.says.bytes"><dt>Call</dt><dd><details><summary><span class="mono">{{ p.says.fn || 'no function' }}</span>, {{ p.says.bytes }} bytes of data</summary><code class="mono">{{ p.tx.data }}</code></details></dd></div>
                    </dl>
                    <div class="mg-sigs">
                      <span v-for="o in safe.owners" :key="o" class="mg-sig" :class="{ on: usableSigs(p).some((s) => s.owner === o), void: p.signatures.some((s) => s.owner === o && s.usable === false) }"
                        :title="p.signatures.some((s) => s.owner === o && s.kind === 'approved') ? 'Approved on chain (approveHash)' : p.signatures.some((s) => s.owner === o && s.usable === false) ? 'Hybrid account: this signature would fail on chain and does not count. Approve on chain instead.' : undefined">
                        <Icon :name="usableSigs(p).some((s) => s.owner === o) ? 'check' : 'clock'" />{{ short(o, 6, 4) }}{{ o === me ? ' (you)' : '' }}{{ p.signatures.some((s) => s.owner === o && s.kind === 'approved') ? ' · on chain' : '' }}</span>
                    </div>
                    <div v-if="!p.bad" class="mg-row">
                      <button v-if="isOwner && !hasMine(p)" class="btn sm" type="button" :disabled="!!busy" @click="signProposal(p)">{{ hybrid ? 'Approve on chain' : 'Sign' }}</button>
                      <button v-if="canExecute(p)" class="btn sm" :class="{ primary: !p.rejected }" type="button" :disabled="!!busy" @click="execute(p)">{{ busy === p.safeTxHash ? 'Working…' : p.confirmations >= p.threshold ? 'Execute' : 'Approve and execute' }}</button>
                      <span v-else-if="p.nonce > safe.nonce" class="faint">Waits for nonce {{ safe.nonce }} first</span>
                      <button v-if="isOwner && !(String(p.tx.to).toLowerCase() === safe.address.toLowerCase() && p.tx.data === '0x' && p.tx.value === '0')" class="btn sm" type="button" :disabled="!!busy" @click="reject(p)">Reject</button>
                    </div>
                  </li>
                </ul>
            </section>

            <section class="card">
              <div class="card-h"><h2>History</h2></div>
              <p v-if="!past.length" class="pg-empty"><b>No transactions executed yet</b>Every executed transaction shows here with its result.</p>
                <div v-else class="table-wrap rows mg-past"><table>
                  <thead><tr><th>Nonce</th><th>Transaction</th><th>Result</th><th>Tx</th></tr></thead>
                  <tbody>
                    <tr v-for="h in past" :key="h.key">
                      <td class="c-l" data-l="Nonce">{{ h.nonce }}</td>
                      <td class="c-w">{{ h.to ? describe({ to: h.to, value: h.value, data: h.data, nonce: h.nonce }) : '' }}</td>
                      <td class="c-r"><span :class="{ Executed: 't-ok', Failed: 't-bad', Replaced: 'faint' }[h.result]">{{ h.result }}</span></td>
                      <td class="c-w"><RouterLink v-if="h.txHash" class="mono" :to="`/tx/${h.txHash}`">{{ short(h.txHash, 10, 6) }}</RouterLink><span v-else class="faint">It never ran</span></td>
                    </tr>
                  </tbody>
                </table></div>
            </section>
          </template>
        </template>

        <section class="card pg-help">
          <div>
            <h3>How it works</h3>
            <ol>
              <li><b>Set it up</b>A Safe has several owners and a threshold, for example 2 of 3.</li>
              <li><b>Propose</b>One owner proposes a transaction and signs it in their wallet. Signing is free.</li>
              <li><b>Sign</b>The other owners open this Safe here and sign too.</li>
              <li><b>Execute</b>When enough owners have signed, any owner executes it and pays the network fee.</li>
              <li><b>Cancel</b>Each nonce runs once. To cancel a waiting transaction, owners sign a rejection with the same nonce.</li>
            </ol>
          </div>
          <div>
            <h3>Contracts on {{ chainName() }}</h3>
            <dl class="pg-rows mg-ctr">
              <div v-for="(x, k) in c" :key="k"><dt>{{ k }}</dt><dd><RouterLink class="mono" :to="`/address/${x.address}`">{{ short(x.address, 8, 6) }}</RouterLink><small v-if="x.verified">verified</small></dd></div>
            </dl>
            <p class="mg-note">Safe 1.4.1, unmodified: the code on {{ chainName() }} is byte-for-byte the audited code Safe deployed on Ethereum. Proposals and signatures are kept by this explorer so owners can sign from different devices. They are public and cannot move funds on their own.</p>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tag-r.mg-me { letter-spacing: 0; text-transform: none; }
.mg-connect { display: flex; width: max-content; margin: 20px auto 0; height: 48px; padding: 0 24px; }
.mg-mine { flex: 1; }
.mg-mine .pg-empty { margin-block: auto; text-wrap: balance; }
.mg-safes { margin: 0; padding: 0; list-style: none; }
.mg-safes a { display: grid; grid-template-columns: minmax(0, 1fr) 64px 130px 16px; align-items: center; gap: 4px 18px; min-height: 64px; padding: 10px 24px; border-top: 1px solid var(--hair); color: var(--t1); transition: background .2s; }
.mg-safes li:first-child a { border-top: 0; }
.mg-safes a:hover { background: rgba(232, 246, 236, .035); }
.mg-safes .mono { font-size: var(--fs-mono); overflow-wrap: anywhere; }
.mg-safes b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); }
.mg-safes small { font-size: var(--fs-small); color: var(--t3); }
.mg-safes :deep(.icon) { width: 16px; height: 16px; color: var(--t3); }
.mg-open { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 20px 24px 22px; }
.mg-open .btn { height: 48px; padding: 0 24px; }
.field-row > span { color: inherit; }
.mg-errs { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; font-size: var(--fs-small); }
.mg-at { font-size: var(--fs-small); font-weight: 500; overflow-wrap: anywhere; color: var(--t1); }
.mg-two { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 10px; }
.mg-this { flex: 1; }
.mg-head { display: grid; gap: 5px; margin-block: auto; padding: 26px 26px 24px; }
.mg-head > span { font-size: var(--fs-small); color: var(--t3); }
.mg-head > b { font: 500 var(--fs-h1)/var(--lh-h1) var(--display); letter-spacing: var(--ls-h1); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.mg-head > b i { font: 500 var(--fs-small) var(--mono); font-style: normal; letter-spacing: 0; color: var(--t3); }
.mg-addr { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: var(--fs-small); color: var(--t2); overflow-wrap: anywhere; }
.mg-tokens { margin: 0; padding: 0; list-style: none; border-top: 1px solid var(--hair); }
.mg-tokens li { display: flex; justify-content: space-between; gap: 14px; padding: 12px 26px; border-bottom: 1px solid var(--hair); font-size: var(--fs-small); }
.mg-tokens li:last-child { border-bottom: 0; }
.mg-tokens b { font-weight: 500; font-variant-numeric: tabular-nums; }
.mg-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); border-top: 1px solid var(--hair); }
.mg-facts > div { display: grid; align-content: space-between; gap: 6px; padding: 17px 14px 19px 26px; border-left: 1px solid var(--hair); }
.mg-facts > div:first-child { border-left: 0; }
.mg-facts span { font-size: var(--fs-small); color: var(--t3); }
.mg-facts b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.mg-owners { margin: 0; padding: 0; list-style: none; }
.mg-owners li { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 52px; padding: 8px 24px; border-top: 1px solid var(--hair); }
.mg-owners li:first-child { border-top: 0; }
.mg-you { padding: 3px 11px; border-radius: 999px; background: var(--fill-2); font-size: var(--fs-label); color: var(--t1); }
.mg-preview { display: grid; gap: 5px; padding: 15px 17px; border-radius: 16px; background: var(--fill-2); font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); overflow-wrap: anywhere; }
.mg-preview b { font-weight: 600; color: var(--t1); }
.mg-queue { margin: 0; padding: 0; list-style: none; }
.mg-queue li { display: grid; gap: 14px; padding: 20px 24px 22px; border-top: 1px solid var(--hair); }
.mg-queue li:first-child { border-top: 0; }
.mg-q-main { display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; }
.mg-q-text { display: grid; gap: 4px; flex: 1; min-width: 0; font-size: var(--fs-small); overflow-wrap: anywhere; }
.mg-q-text b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.mg-nonce-b { padding-top: 4px; font: 500 var(--fs-mono) var(--mono); color: var(--t3); }
.mg-conf { font-size: var(--fs-small); white-space: nowrap; color: var(--t2); }
.mg-conf b { font-weight: 500; }
.mg-warn { margin: 0; padding: 12px 15px; border-radius: 14px; background: var(--bad-soft); color: var(--bad); font-size: var(--fs-small); line-height: var(--lh-small); }
.mg-raw { margin: 0; display: grid; gap: 6px; font-size: var(--fs-small); }
.mg-raw > div { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px; }
.mg-raw dt { color: var(--t3); }
.mg-raw dd { margin: 0; color: var(--t2); overflow-wrap: anywhere; }
.mg-raw summary { cursor: pointer; }
.mg-raw code { display: block; margin-top: 8px; padding: 10px 12px; max-height: 180px; overflow: auto; border-radius: 12px; background: var(--fill-2); font-size: var(--fs-mono); line-height: var(--lh-mono); overflow-wrap: anywhere; }
.mg-sigs { display: flex; flex-wrap: wrap; gap: 6px; }
.mg-sig { display: inline-flex; align-items: center; gap: 6px; padding: 4px 11px; border-radius: 999px; border: 1px solid var(--hair-2); font: 500 var(--fs-mono) var(--mono); color: var(--t3); }
.mg-sig.on { border-color: transparent; background: var(--ok-soft); color: #d3f5e3; }
.mg-sig .icon { width: 12px; height: 12px; }
.mg-sig.void { text-decoration: line-through; opacity: .7; }
.mg-hy { margin: 0 0 12px; padding: 12px 15px; border-radius: 14px; border: 1px solid var(--hair-2); font-size: var(--fs-small); line-height: var(--lh-small); }
.mg-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mg-ctr dt { font-size: var(--fs-small); }
.mg-ctr small { margin-left: 10px; font-size: var(--fs-small); font-weight: 400; color: var(--t3); }
.mg-note { margin: 16px 0 12px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t3); }
.t-ok { color: var(--ok); }
.t-warn { color: var(--warn); }
.t-bad { color: var(--bad); }
@media (max-width: 720px) {
  .mg-safes a { grid-template-columns: minmax(0, 1fr) auto; padding: 14px 18px; }
  .mg-safes small { grid-row: 2; }
  .mg-safes :deep(.icon) { display: none; }
  .mg-open { padding: 16px 18px 18px; }
  .mg-head { padding: 20px 18px; }
  .mg-tokens li, .mg-owners li { padding-inline: 18px; }
  .mg-facts > div { padding: 14px 10px 16px 18px; }
  .mg-facts b { font-size: var(--fs-body); white-space: nowrap; }
  .mg-queue li { padding: 18px; }
}
/* the colour of what is wrong or right wins over the quiet one of .pg-small */
.pg-small:is(.t-bad, .t-bad.t-bad) { color: var(--bad); }
/* The text of a call has whole addresses in it: it wraps, so the result and the transaction stay on the page. */
.mg-past.mg-past td:nth-child(2) { min-width: 0; white-space: normal; overflow-wrap: anywhere; line-height: var(--lh-small); }
@media (max-width: 720px) {
  .btn.sm { height: 40px; padding: 0 15px; }
  .mg-ctr > div { flex-wrap: wrap; }
  .mg-ctr dd { margin-left: auto; white-space: nowrap; }
  /* a line of the history: number and result, then what it did */
  .mg-past td:is(:nth-child(1), :nth-child(3)) { order: -1; }
  .mg-past.mg-past td:nth-child(2) { display: block; }
}
</style>
