<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { encodeFunctionData, decodeFunctionResult, formatEther, parseEther, isAddress, toHex } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, hasWallet, connect, ensureChain, restoreAccount, sendTransaction, signTypedData, waitForReceipt, walletError, walletKind } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { RELAY_FAILED, RELAY_UNKNOWN, relayReceipt, relayUnknown } from '../lib/relay-outcome.js';
import { everySeen, clearSeen } from '../lib/seen.js';
import { chainName, isTestnet, sym, toast, copy, now } from '../lib/store.js';
import { short, units, ago, group } from '../lib/format.js';
import * as P from '../lib/privacy-core.js';
import * as prover from '../lib/privacy-prover.js';
import { pinMismatch } from '../lib/pins.js';

const info = ref(null);
const events = ref(null);
const error = ref('');
const testnetPath = computed(() => (net.list.find((n) => n.key === 'testnet') || { path: '/testnet' }).path);
const S = computed(() => (info.value && info.value.symbol) || sym());
const amount = (v, max = 6) => units(v, 18, max);
const hex32 = (v) => toHex(BigInt(v), { size: 32 });

let timer = 0;
let loading = null;
async function refresh(force) {
  if (loading) return loading;
  loading = (async () => {
    try {
      const raw = await api('/privacy');
      // the pool and entrypoint must be the ones built into this page (lib/pins.js); a server naming others is refused
      const bad = raw && raw.available ? pinMismatch(raw.chainId, 'privacy', raw) : null;
      const i = bad ? { ...raw, available: false, reason: `This page does not use this pool: ${bad}.` } : raw;
      info.value = i;
      if (i.available && (force || !events.value || events.value.rev !== i.rev)) {
        events.value = await api('/privacy/events');
      }
      error.value = '';
    } catch (e) {
      if (!info.value) error.value = e.message;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// After a transaction of ours is mined, wait until the explorer has read that block, so the page
// shows the result as soon as it says "confirmed".
async function catchUp(block) {
  const want = typeof block === 'string' ? parseInt(block, 16) : Number(block);
  for (let i = 0; i < 20; i++) {
    await refresh(true);
    if (!Number.isFinite(want) || !info.value || !info.value.available || info.value.head >= want) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const keys = ref(null);
const seed = ref('');
const unlockedBy = ref('');
const unlock = reactive({ busy: false, error: '', mismatch: false, recovery: '', showRecovery: false, showSeed: false });
// only OysBio Wallet keeps the key request to this site. With any other wallet a new balance starts from a random recovery key,
// and a balance opened with a signature can be taken out but gets no new deposit.
const source = computed(() => { void wallet.account; return P.keySource(walletKind()); });
const fresh = reactive({ made: false, saved: false });
const older = ref(false); // opened with the signature of a wallet that signs for any site
const mayDeposit = computed(() => !older.value && (!fresh.made || fresh.saved));
function createKey() {
  unlock.error = '';
  try {
    const s = P.newSeed();
    keys.value = P.masterKeys(s);
    seed.value = s;
    unlockedBy.value = '';
    older.value = false;
    Object.assign(fresh, { made: true, saved: false });
    unlock.showSeed = true;
  } catch (e) {
    unlock.error = e.message;
  }
}
const fpKey = (account) => `oys_privacy_fp:${info.value.chainId}:${info.value.entrypoint}:${account}`;
const typed = () => {
  const req = P.keyRequest(info.value.chainId, info.value.entrypoint);
  return JSON.stringify({ ...req, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }], ...req.types } });
};
async function unlockWithWallet() {
  unlock.error = '';
  unlock.mismatch = false;
  unlock.busy = true;
  try {
    const account = await connect();
    await ensureChain();
    const json = typed();
    const first = P.seedFromSignature(await signTypedData(json));
    const k = P.masterKeys(first);
    let known = null;
    try {
      known = localStorage.getItem(fpKey(account));
    } catch {
    }
    if (!known) {
      const second = P.seedFromSignature(await signTypedData(json));
      if (second !== first) throw new Error('This wallet gives a different signature every time, so it could not reopen your private balance later. Use another wallet, or a recovery key.');
      try {
        localStorage.setItem(fpKey(account), k.fingerprint);
      } catch {
      }
    } else if (known !== k.fingerprint) {
      unlock.mismatch = true;
    }
    if (wallet.account !== account) throw new Error('Your wallet uses another account now. Unlock again with that account.');
    older.value = P.keySource(walletKind()) !== 'wallet';
    Object.assign(fresh, { made: false, saved: false });
    seed.value = first;
    keys.value = k;
    unlockedBy.value = account;
  } catch (e) {
    unlock.error = walletError(e);
  } finally {
    unlock.busy = false;
  }
}
function unlockWithKey() {
  unlock.error = '';
  try {
    const s = unlock.recovery.trim().toLowerCase();
    keys.value = P.masterKeys(s);
    seed.value = s;
    unlockedBy.value = '';
    unlock.recovery = '';
    unlock.showRecovery = false;
    older.value = false;
    Object.assign(fresh, { made: false, saved: false });
  } catch (e) {
    unlock.error = e.message;
  }
}
function lock() {
  keys.value = null;
  seed.value = '';
  unlockedBy.value = '';
  unlock.showSeed = false;
  unlock.mismatch = false;
  older.value = false;
  Object.assign(fresh, { made: false, saved: false });
  wd.open = '';
  back.open = '';
}
watch(() => wallet.account, (a) => {
  if (unlockedBy.value && a !== unlockedBy.value) lock();
});

const account = computed(() => {
  if (!keys.value || !events.value || !info.value || !info.value.available) return null;
  return P.scanAccount({ keys: keys.value, scope: BigInt(info.value.scope), events: { deposits: events.value.deposits, withdrawals: events.value.withdrawals, ragequits: events.value.returns } });
});
const rows = computed(() => {
  if (!account.value) return [];
  const wait = events.value.waitSeconds;
  return account.value.notes.map((n) => {
    const d = n.deposit;
    const approval = d.status;
    const eta = approval === 'waiting' ? Math.max(0, d.time + wait - Math.floor(now.value / 1000)) : 0;
    return { n, key: d.label, value: n.current.value, deposited: n.deposited, status: n.status, approval, eta, withdrawals: n.history.filter((h) => h.type === 'withdrawal').length, time: d.time, tx: d.tx, depositor: n.depositor, problem: n.problem };
  }).reverse();
});
const live = computed(() => rows.value.filter((r) => r.status === 'active'));
const total = computed(() => live.value.reduce((a, r) => a + r.value, 0n));
const ready = computed(() => live.value.filter((r) => r.approval === 'approved').reduce((a, r) => a + r.value, 0n));
const etaText = (s) => (s <= 0 ? 'any moment now' : s < 90 ? `about ${s} seconds` : `about ${Math.ceil(s / 60)} minutes`);
const waitText = computed(() => {
  const s = info.value ? info.value.approval.waitSeconds : 0;
  return s % 3600 === 0 && s >= 3600 ? `${s / 3600} hour${s === 3600 ? '' : 's'}` : s >= 120 ? `${Math.round(s / 60)} minutes` : `${s} seconds`;
});

const dep = reactive({ amount: '', busy: false, error: '', tx: '', done: false });
let usedIndex = -1; // the last number used with the keys that are open; other keys count from their own deposits
watch(keys, () => { usedIndex = -1; }, { flush: 'sync' });
async function isUsed(pre) {
  const data = encodeFunctionData({ abi: P.ENTRYPOINT_ABI, functionName: 'usedPrecommitments', args: [pre] });
  const r = await post('/call', { to: info.value.entrypoint, data });
  if (r.error) throw new Error(r.error);
  return decodeFunctionResult({ abi: P.ENTRYPOINT_ABI, functionName: 'usedPrecommitments', data: r.result });
}
async function deposit() {
  dep.error = '';
  dep.tx = '';
  dep.done = false;
  if (!mayDeposit.value) return;
  let value;
  try {
    value = parseEther(dep.amount.trim());
  } catch {
    dep.error = 'Enter an amount, for example 1.';
    return;
  }
  const min = BigInt(info.value.minimumDeposit);
  if (value < min) {
    dep.error = `The smallest deposit is ${amount(min)} ${S.value}.`;
    return;
  }
  dep.busy = true;
  try {
    const from = await connect();
    await ensureChain();
    if (unlockedBy.value && from !== unlockedBy.value) throw new Error('Your wallet switched to another address. Unlock again with that address first.');
    await refresh(true);
    const scope = BigInt(info.value.scope);
    let i = Math.max(account.value.nextDepositIndex, usedIndex + 1);
    let pre;
    for (;; i++) {
      const s = P.depositSecrets(keys.value, scope, BigInt(i));
      pre = P.precommitmentOf(s.nullifier, s.secret);
      if (!(await isUsed(pre))) break;
    }
    const hash = await sendTransaction({ to: info.value.entrypoint, data: encodeFunctionData({ abi: P.ENTRYPOINT_ABI, functionName: 'deposit', args: [pre] }), value, expect: from });
    usedIndex = i;
    dep.tx = hash;
    const r = await waitForReceipt(hash);
    if (!r) throw new Error('The deposit was sent but is not confirmed yet. Check the transaction, then reload this page.');
    if (r.status !== '0x1') throw new Error('The deposit transaction failed. Nothing was taken except the gas fee.');
    dep.amount = '';
    await catchUp(r.blockNumber);
    dep.done = true;
  } catch (e) {
    dep.error = walletError(e);
  } finally {
    dep.busy = false;
  }
}

const wd = reactive({ open: '', amount: '', to: '', mode: 'relay', busy: false, step: '', error: '', tx: '', done: false, seconds: 0 });
function openWithdraw(r) {
  if (wd.busy) return;
  back.open = '';
  Object.assign(wd, { open: wd.open === r.key ? '' : r.key, amount: formatEther(r.value), to: '', mode: info.value.relayer.available ? 'relay' : 'direct', error: '', tx: '', done: false });
  if (wd.open) prover.warm('withdraw').catch(() => {});
}
const wdRow = computed(() => rows.value.find((r) => r.key === wd.open) || null);
// the deposit fee the pool takes (vettingFeeBPS), shown before the wallet opens
const depFee = computed(() => {
  try {
    const v = parseEther(dep.amount.trim() || '0');
    return (v * BigInt((info.value && info.value.vettingFeeBPS) || 0)) / 10000n;
  } catch {
    return 0n;
  }
});
const depGets = computed(() => {
  try {
    return parseEther(dep.amount.trim() || '0') - depFee.value;
  } catch {
    return 0n;
  }
});
const wdFee = computed(() => {
  if (wd.mode !== 'relay' || !info.value.relayer.available) return 0n;
  try {
    const v = parseEther(wd.amount.trim() || '0');
    return v - P.afterFee(v, BigInt(info.value.relayer.feeBPS));
  } catch {
    return 0n;
  }
});
const wdGets = computed(() => {
  try {
    return parseEther(wd.amount.trim() || '0') - wdFee.value;
  } catch {
    return 0n;
  }
});
const progress = (target) => (p) => {
  target.step = p === 'download' ? 'Downloading the proving key (first time only)…' : 'Making the proof on this device. This takes up to a minute…';
};
async function withdraw() {
  wd.error = '';
  wd.tx = '';
  wd.done = false;
  const label = wd.open;
  let value;
  try {
    value = parseEther(wd.amount.trim());
  } catch {
    wd.error = 'Enter an amount.';
    return;
  }
  if (value <= 0n) {
    wd.error = 'Enter an amount above zero.';
    return;
  }
  if (wd.mode === 'relay' && !isAddress(wd.to.trim(), { strict: false })) {
    wd.error = 'Enter the receiving address (0x followed by 40 hex characters).';
    return;
  }
  wd.busy = true;
  wd.step = 'Reading the pool…';
  let asked = false; // the relayer was asked and has not answered yet
  let me = ''; // the account the proof of a direct withdrawal names
  const t0 = Date.now();
  try {
    await refresh(true);
    const row = rows.value.find((r) => r.key === label);
    if (!row || row.status !== 'active') throw new Error('This deposit has no private balance left.');
    const n = row.n;
    if (value > n.current.value) throw new Error(`This deposit holds ${amount(n.current.value)} ${S.value}.`);
    const set = await api('/privacy/set');
    if (!set.available) throw new Error(set.reason || 'The list of approved deposits is not available right now.');
    const list = P.parseAssociationSet(set.body);
    if (P.cidOf(new TextEncoder().encode(set.body)) !== set.cid) throw new Error('The list of approved deposits does not match its fingerprint on the chain.');
    if (!list.tree.has(n.label)) throw new Error(row.approval === 'flagged' ? 'This deposit is flagged. It can only go back to the address it came from.' : 'This deposit is not approved yet. Try again in a few minutes.');
    const state = new P.LeanTree(events.value.leaves.map(BigInt));
    const scope = BigInt(info.value.scope);
    let withdrawal;
    if (wd.mode === 'relay') {
      withdrawal = { processooor: info.value.entrypoint, data: P.relayData({ recipient: wd.to.trim(), feeRecipient: info.value.relayer.feeRecipient || info.value.relayer.address, relayFeeBPS: BigInt(info.value.relayer.feeBPS) }) };
    } else {
      me = await connect();
      await ensureChain();
      withdrawal = { processooor: me, data: '0x' };
    }
    const next = P.withdrawalSecrets(keys.value, n.label, BigInt(n.nextWithdrawIndex));
    const inputs = P.withdrawInputs({
      commitment: n.current, withdrawnValue: value, stateProof: state.proof(state.indexOf(n.current.commitment)), aspProof: list.tree.proof(list.tree.indexOf(n.label)),
      context: P.contextOf(withdrawal, scope), next,
    });
    const out = await prover.prove('withdraw', inputs, progress(wd));
    const packed = P.packProof(out.proof, out.publicSignals);
    let block = null;
    if (wd.mode === 'relay') {
      wd.step = 'Sending through the relayer…';
      asked = true;
      const r = await post('/privacy/relay', { withdrawal, proof: P.proofToJson(packed), scope: scope.toString() });
      asked = false;
      wd.tx = r.txHash;
      if (r.pending) wd.step = 'Waiting for the block…';
      block = mustSucceed(await relayReceipt(r, waitForReceipt), RELAY_FAILED).blockNumber;
    } else {
      wd.step = 'Confirm the transaction in your wallet…';
      const hash = await sendTransaction({ to: info.value.pool, data: encodeFunctionData({ abi: P.POOL_ABI, functionName: 'withdraw', args: [withdrawal, packed] }), expect: me });
      wd.tx = hash;
      wd.step = 'Waiting for the block…';
      const rc = mustSucceed(await waitForReceipt(hash), 'The withdrawal transaction failed. Your private balance is unchanged.');
      block = rc.blockNumber;
    }
    wd.seconds = Math.round((Date.now() - t0) / 1000);
    await catchUp(block);
    wd.done = true;
  } catch (e) {
    wd.error = asked && relayUnknown(e) ? RELAY_UNKNOWN : walletError(e);
  } finally {
    wd.busy = false;
    wd.step = '';
  }
}

const back = reactive({ open: '', busy: false, step: '', error: '', tx: '', done: false });
function openBack(r) {
  if (back.busy) return;
  wd.open = '';
  Object.assign(back, { open: back.open === r.key ? '' : r.key, error: '', tx: '', done: false });
}
async function giveBack() {
  back.error = '';
  back.busy = true;
  back.step = 'Checking your wallet…';
  try {
    const row = rows.value.find((r) => r.key === back.open);
    if (!row || row.status !== 'active') throw new Error('This deposit has no private balance left.');
    const me = await connect();
    await ensureChain();
    if (me !== row.depositor) {
      if (await viaDepositAddress(row.depositor)) throw new Error('This deposit came through a deposit address of the Private page. Take it back there: open Private, then Take back under Your deposits.');
      throw new Error(`Only the address that made this deposit (${short(row.depositor, 8, 6)}) can take it back. Switch your wallet to that address.`);
    }
    const out = await prover.prove('commitment', P.ragequitInputs(row.n.current), progress(back));
    back.step = 'Confirm the transaction in your wallet…';
    const hash = await sendTransaction({ to: info.value.pool, data: encodeFunctionData({ abi: P.POOL_ABI, functionName: 'ragequit', args: [P.packProof(out.proof, out.publicSignals)] }), expect: me });
    back.tx = hash;
    back.step = 'Waiting for the block…';
    const rc = mustSucceed(await waitForReceipt(hash), 'The transaction failed. Your private balance is unchanged.');
    await catchUp(rc.blockNumber);
    back.done = true;
  } catch (e) {
    back.error = walletError(e);
  } finally {
    back.busy = false;
    back.step = '';
  }
}

const rep = reactive({ busy: false, error: '', made: '', unproven: 0, text: '', checking: false, result: null, checkError: '' });
// A deposit made through an OysBio Intents deposit address (the Private page: another token, or ETH from Sepolia) has that
// address as its depositor, and the address sends the remaining balance back to the refund address of its quote for
// whoever shows a proof of it. A report must never be able to move anything, so it carries no such proof for these
// deposits. Not known to OysBio Intents (404): an ordinary depositor. Any other answer: leave the proof out.
async function viaDepositAddress(depositor) {
  try {
    await api(`/intents/status?depositAddress=${depositor}`);
    return true;
  } catch (e) {
    return e.status !== 404;
  }
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function makeReport() {
  rep.error = '';
  rep.made = '';
  rep.busy = true;
  try {
    await refresh(true);
    const notes = account.value.notes;
    if (!notes.length) throw new Error('There are no deposits made with these keys yet.');
    const tailProofs = new Map();
    rep.unproven = 0;
    for (const n of notes.filter((x) => x.status === 'active')) {
      if (await viaDepositAddress(n.depositor)) {
        rep.unproven++;
        continue;
      }
      const out = await prover.prove('commitment', P.ragequitInputs(n.current));
      tailProofs.set(hex32(n.label), P.proofToJson(P.packProof(out.proof, out.publicSignals)));
    }
    const report = P.buildReport({ chainId: info.value.chainId, entrypoint: info.value.entrypoint, pool: info.value.pool, scope: BigInt(info.value.scope), notes, tailProofs, owner: unlockedBy.value || null });
    rep.made = JSON.stringify(report, null, 2);
    download(`oysbio-private-report-${new Date().toISOString().slice(0, 10)}.json`, rep.made);
  } catch (e) {
    rep.error = e.message;
  } finally {
    rep.busy = false;
  }
}
async function onReportFile(e) {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) {
    rep.checkError = 'That file is too large to be a report.';
    return;
  }
  rep.text = await f.text();
  e.target.value = '';
  checkReport();
}
async function checkReport() {
  rep.checkError = '';
  rep.result = null;
  rep.checking = true;
  try {
    let report;
    try {
      report = JSON.parse(rep.text);
    } catch {
      throw new Error('This is not a report file (it is not valid JSON).');
    }
    if (report && report.format === P.REPORT_FORMAT && (Number(report.chainId) !== info.value.chainId || String(report.pool).toLowerCase() !== info.value.pool)) {
      throw new Error(`This report is for another network or pool (chain ID ${report.chainId}).`);
    }
    await refresh(true);
    const v = P.verifyReport(report, { deposits: events.value.deposits, withdrawals: events.value.withdrawals, ragequits: events.value.returns });
    const proofOk = new Map();
    for (const t of v.tailProofsToCheck) {
      let good = false;
      try {
        good = await prover.verify('commitment', P.unpackProof(P.proofFromJson(t.proof, P.RAGEQUIT_SIGNALS.length)));
      } catch {
        good = false;
      }
      proofOk.set(t.label, good);
    }
    const badProofs = [...proofOk.values()].filter((x) => !x).length;
    rep.result = {
      ok: v.ok && badProofs === 0, errors: [...v.errors, ...(badProofs ? [`${badProofs} proof${badProofs > 1 ? 's' : ''} of a remaining balance did not verify.`] : [])],
      owner: report.owner || null, createdAt: report.createdAt || null,
      links: v.links.map((l) => ({ ...l, tailProven: l.tail && l.tail.proof ? proofOk.get(l.label) === true : false })),
      withdrawn: v.links.flatMap((l) => l.withdrawals).reduce((a, w) => a + BigInt(w.value), 0n),
      deposited: v.links.reduce((a, l) => a + BigInt(l.value), 0n),
    };
  } catch (e) {
    rep.checkError = e.message;
  } finally {
    rep.checking = false;
  }
}

const recent = computed(() => {
  if (!events.value) return [];
  const d = events.value.deposits.map((x) => ({ type: 'Deposit', who: x.depositor, value: x.value, tx: x.tx, block: x.block, i: x.logIndex }));
  const w = events.value.withdrawals.map((x) => ({ type: x.relayed ? 'Private withdrawal' : 'Withdrawal', who: x.recipient, value: x.value, tx: x.tx, block: x.block, i: x.logIndex }));
  const q = events.value.returns.map((x) => ({ type: 'Returned', who: x.ragequitter, value: x.value, tx: x.tx, block: x.block, i: x.logIndex }));
  return [...d, ...w, ...q].sort((a, b) => b.block - a.block || b.i - a.i).slice(0, 12);
});

onMounted(async () => {
  await refresh(true);
  restoreAccount();
  timer = everySeen(() => refresh(false), 8000);
});
onBeforeUnmount(() => {
  clearSeen(timer);
  lock();
});
</script>

<template>
  <div>
    <PageHead art="privacy" :crumbs="['Privacy pool']" title="Privacy pool." quiet="Pay in, take out anywhere."
      sub="Put coins into the pool, then take them out to any address. Nothing written on the chain links the address that paid in to the address that was paid. Amounts and times stay public and can give hints." />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="error" :message="error" />
      <Loading v-else-if="!info" />
      <section v-else-if="!info.available" class="card pg-na"><Spot k="lock" />
        <div>
          <h3>{{ isTestnet() ? 'The privacy pool is not running here yet' : 'The privacy pool is on the testnet for now' }}</h3>
          <p>{{ isTestnet() ? info.reason : 'This feature is being tried out on the testnet first. It is audited internally and reaches Mainnet only after an external audit, which will be commissioned once funding is available.' }}</p>
          <a v-if="!isTestnet()" class="btn primary" :href="`${testnetPath}/privacy`">Open it on the testnet</a>
        </div>
      </section>
      <template v-else>
        <div v-if="info.testnet" class="notice warn"><b>Testnet preview.</b> Test coins only. The contracts are the audited Privacy Pools contracts, rebuilt for OysBio; the OysBio deployment itself is audited internally; an external audit will be commissioned once funding is available.</div>
        <div v-if="info.dead" class="notice err"><b>Deposits are closed.</b> The pool was wound down. Withdrawals and returns still work.</div>

        <div class="pg-deal">
          <div class="pg-col">
            <section v-if="keys" class="card" aria-label="Your private balance">
              <div class="card-h"><h2>Your private balance</h2><button class="pv-link-b" type="button" @click="lock">Lock</button></div>
              <div class="pv-total">
                <div><span>Private balance</span><b data-test="total">{{ amount(total) }} <i>{{ S }}</i></b></div>
                <div><span>Ready to withdraw</span><b data-test="ready">{{ amount(ready) }} <i>{{ S }}</i></b></div>
              </div>
              <div v-if="unlock.mismatch" class="notice warn pv-inner"><b>These are not the keys this wallet gave last time.</b> If a balance is missing, the wallet signs differently now; open it with your recovery key instead.</div>
              <div v-if="older" class="notice warn pv-inner" data-test="older-note"><b>Move this balance to a recovery key.</b> It was opened with a signature that this wallet gives to any site that asks. Withdraw it, lock this page, create a recovery key and deposit again.</div>
              <p v-if="!rows.length" class="pg-empty"><Spot k="empty" /><b>No deposits yet</b>Nothing was paid in with these keys. Make a deposit to start.</p>
              <ul v-else class="pv-notes">
                <li v-for="r in rows" :key="r.key" :data-test="`note-${r.n.depositIndex}`">
                  <div class="pv-note-h">
                    <div class="pv-amt"><b>{{ amount(r.value) }} {{ S }}</b><span v-if="r.value !== r.deposited" class="faint">of {{ amount(r.deposited) }} deposited</span></div>
                    <span v-if="r.status === 'returned'" class="badge pv-flat" title="Sent back to the address that deposited it">Returned</span>
                    <span v-else-if="r.status === 'empty'" class="badge pv-flat">Withdrawn in full</span>
                    <span v-else-if="r.status === 'unknown'" class="badge b-bad">Cannot be opened</span>
                    <span v-else-if="r.approval === 'approved'" class="badge b-ok">Ready</span>
                    <span v-else-if="r.approval === 'flagged'" class="badge b-bad">Flagged</span>
                    <span v-else class="badge b-warn">Waiting</span>
                  </div>
                  <div class="pv-meta faint">
                    Deposited {{ ago(r.time, now) }} from <RouterLink class="mono" :to="`/address/${r.depositor}`">{{ short(r.depositor, 8, 6) }}</RouterLink>
                    · <RouterLink class="mono" :to="`/tx/${r.tx}`">transaction</RouterLink><template v-if="r.withdrawals"> · {{ r.withdrawals }} withdrawal{{ r.withdrawals > 1 ? 's' : '' }}</template>
                  </div>
                  <p v-if="r.status === 'active' && r.approval === 'waiting'" class="pv-p faint">New deposits wait {{ waitText }} before they can be withdrawn privately: ready in {{ etaText(r.eta) }}.</p>
                  <p v-if="r.status === 'active' && r.approval === 'flagged'" class="pv-p err-text">This deposit was flagged and left out of the approved list. It cannot be withdrawn privately; it can go back to the address it came from.</p>
                  <p v-if="r.problem" class="pv-p err-text">{{ r.problem }}</p>
                  <div v-if="r.status === 'active'" class="pv-row">
                    <button class="btn sm primary" type="button" :disabled="r.approval !== 'approved' || wd.busy" :data-test="`withdraw-${r.n.depositIndex}`" @click="openWithdraw(r)">Withdraw</button>
                    <button class="btn sm" type="button" :disabled="back.busy" :data-test="`return-${r.n.depositIndex}`" @click="openBack(r)">Return to my address</button>
                  </div>

                  <div v-if="wd.open === r.key" class="pv-panel stack-sm">
                    <template v-if="r.status === 'active'">
                    <div class="seg pv-seg">
                      <button type="button" :class="{ on: wd.mode === 'relay' }" :disabled="!info.relayer.available || wd.busy" @click="wd.mode = 'relay'">Private, through the relayer</button>
                      <button type="button" :class="{ on: wd.mode === 'direct' }" :disabled="wd.busy" @click="wd.mode = 'direct'">To my connected wallet</button>
                    </div>
                    <label class="field"><span>Amount ({{ S }})</span>
                      <div class="pv-row"><input v-model="wd.amount" inputmode="decimal" autocomplete="off" :disabled="wd.busy" data-test="wd-amount"><button class="btn sm" type="button" :disabled="wd.busy" @click="wd.amount = formatEther(r.value)">All</button></div>
                    </label>
                    <label v-if="wd.mode === 'relay'" class="field"><span>Receiving address</span>
                      <input v-model="wd.to" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" :disabled="wd.busy" data-test="wd-to">
                      <small class="faint">Use a new address that has never sent or received anything from you. It needs no coins for gas: the relayer sends the transaction.</small>
                    </label>
                    <p v-if="wd.mode === 'relay' && !info.relayer.feeBPS" class="pv-p faint">No fee on this withdrawal{{ info.vettingFeeBPS ? `: the ${info.vettingFeeBPS / 100}% fee was taken when you deposited` : '' }}. The relayer pays the network fee. The receiver gets {{ amount(wdGets) }} {{ S }}.</p>
                    <p v-else-if="wd.mode === 'relay'" class="pv-p faint">Fee {{ info.relayer.feeBPS / 100 }}%: {{ amount(wdFee) }} {{ S }}{{ info.relayer.feeToVault ? ', paid to the OysBio vault' : '' }}. The receiver gets {{ amount(wdGets) }} {{ S }}.</p>
                    <p v-else class="pv-p t-warn">Your connected wallet sends this transaction itself and is paid. Anyone can see that address, so use this only if it has no link to the depositing address.</p>
                    <div class="pv-row">
                      <button class="btn primary" type="button" :disabled="wd.busy" data-test="wd-go" @click="withdraw">{{ wd.busy ? 'Working…' : 'Withdraw' }}</button>
                      <span v-if="wd.step" class="faint pv-step" data-test="wd-step">{{ wd.step }}</span>
                    </div>
                    </template>
                    <div v-if="wd.done" class="pv-ok" data-test="wd-done"><Spot k="done" sm /><b>Withdrawn</b><span>Transaction <RouterLink class="mono" :to="`/tx/${wd.tx}`">{{ short(wd.tx, 10, 8) }}</RouterLink> ({{ wd.seconds }} s in total).</span></div>
                    <p v-if="wd.error" class="err-text pv-p" data-test="wd-error">{{ wd.error }}</p>
                  </div>

                  <div v-if="back.open === r.key" class="pv-panel stack-sm">
                    <template v-if="r.status === 'active' && !back.done">
                    <p class="pv-p">This sends the remaining {{ amount(r.value) }} {{ S }} back to <b class="mono">{{ short(r.depositor, 8, 6) }}</b>, the address that deposited it. It is public and not private. Only that address can do it.</p>
                    <div class="pv-row">
                      <button class="btn primary" type="button" :disabled="back.busy" data-test="return-go" @click="giveBack">{{ back.busy ? 'Working…' : `Return ${amount(r.value)} ${S}` }}</button>
                      <span v-if="back.step" class="faint pv-step">{{ back.step }}</span>
                    </div>
                    </template>
                    <div v-if="back.done" class="pv-ok" data-test="return-done"><Spot k="done" sm /><b>Returned</b><span>Transaction <RouterLink class="mono" :to="`/tx/${back.tx}`">{{ short(back.tx, 10, 8) }}</RouterLink>.</span></div>
                    <p v-if="back.error" class="err-text pv-p" data-test="return-error">{{ back.error }}</p>
                  </div>
                </li>
              </ul>
              <div class="pv-keys">
                <button class="pv-link-b" type="button" data-test="show-seed" @click="unlock.showSeed = !unlock.showSeed">{{ unlock.showSeed ? 'Hide recovery key' : 'Show recovery key' }}</button>
                <div v-if="unlock.showSeed" class="pv-seed">
                  <code class="mono" data-test="seed">{{ seed }}</code>
                  <button class="btn sm" type="button" @click="copy(seed)">Copy</button>
                  <p class="pv-p t-warn">Whoever has this key can spend your private balance. Keep it offline. It opens this balance without your wallet.</p>
                </div>
              </div>
            </section>

            <section class="card" aria-label="How it works">
              <div class="card-h"><h2>How it works</h2></div>
              <dl class="pv-how">
                <div><dt>Deposit</dt><dd>Your coins join everyone else's in one contract.</dd></div>
                <div><dt>Wait</dt><dd>After {{ waitText }} the deposit joins the approved list, unless it was flagged.</dd></div>
                <div><dt>Withdraw</dt><dd>Your browser makes a zero-knowledge proof that you own one of the approved deposits, without saying which one. A relayer sends the transaction, so the receiving address needs no gas.</dd></div>
                <div><dt>What stays visible</dt><dd>Every deposit and every withdrawal, with amounts and times. Privacy comes from the crowd: wait a while, withdraw a different amount than you put in, and use a fresh address.</dd></div>
                <div><dt>Flagged deposits</dt><dd>The pool's guardian can flag a deposit that comes from stolen or sanctioned funds. A flagged deposit cannot be withdrawn privately; its owner can always take it back to the address it came from. Nobody, including OysBio, can freeze or take a deposit.</dd></div>
                <div><dt>Your keys</dt><dd>With OysBio Wallet they come from a signature that the wallet gives to this site only. With any other wallet they come from a recovery key made in your browser. If you lose the wallet and the recovery key, the coins stay in the pool for good.</dd></div>
              </dl>
              <p class="pg-cap">Pool <RouterLink class="mono" :to="`/address/${info.pool}`">{{ short(info.pool, 8, 6) }}</RouterLink>, entrypoint <RouterLink class="mono" :to="`/address/${info.entrypoint}`">{{ short(info.entrypoint, 8, 6) }}</RouterLink><template v-if="info.screen">, flag list <RouterLink class="mono" :to="`/address/${info.screen}`">{{ short(info.screen, 8, 6) }}</RouterLink></template><template v-if="info.relayer.available">, relayer <RouterLink class="mono" :to="`/address/${info.relayer.address}`">{{ short(info.relayer.address, 8, 6) }}</RouterLink> (fee {{ info.relayer.feeBPS / 100 }}%)</template>.</p>
            </section>
          </div>

          <!-- The one action of the moment: open the balance, then deposit. -->
          <section v-if="!keys" class="card iv pg-act pv-act" aria-label="Open your private balance">
            <h2>Open your private balance</h2>
            <template v-if="source === 'wallet'">
              <p>A signature from OysBio Wallet opens it. The wallet gives that signature to this site only. It stays in this browser tab, is never sent anywhere and costs nothing.</p>
              <button class="btn primary pg-cta" type="button" :disabled="unlock.busy" data-test="unlock" @click="unlockWithWallet">{{ unlock.busy ? 'Check your wallet…' : 'Unlock with OysBio Wallet' }}</button>
              <p class="pg-small">The first time, your wallet asks twice. That checks it always gives the same signature, so your balance can be opened again later.</p>
            </template>
            <template v-else>
              <p>A recovery key opens it. Your browser makes the key, and only you have it: save it, because nobody can restore it.</p>
              <button class="btn primary pg-cta" type="button" :disabled="unlock.busy" data-test="create-key" @click="createKey">Create a recovery key</button>
              <p class="pg-small">With OysBio Wallet you need no recovery key: that wallet opens your balance for this site only.</p>
            </template>
            <div><button class="pv-link-b" type="button" data-test="use-recovery" @click="unlock.showRecovery = !unlock.showRecovery">I have a recovery key</button></div>
            <div v-if="source !== 'wallet' && hasWallet()"><button class="pv-link-b" type="button" :disabled="unlock.busy" data-test="unlock-older" @click="unlockWithWallet">{{ unlock.busy ? 'Check your wallet…' : 'Open an older balance with a signature' }}</button></div>
            <label v-if="unlock.showRecovery" class="field"><span>Recovery key</span>
              <div class="pv-row"><input v-model="unlock.recovery" class="mono" type="password" placeholder="0x…" spellcheck="false" autocomplete="off" data-test="recovery-input" @keydown.enter.prevent="unlockWithKey"><button class="btn" type="button" data-test="recovery-use" @click="unlockWithKey">Open</button></div>
            </label>
            <p v-if="unlock.error" class="err-text pv-p" data-test="unlock-error">{{ unlock.error }}</p>
            <ul class="pv-facts">
              <li>Smallest deposit {{ amount(info.minimumDeposit) }} {{ S }}<template v-if="info.vettingFeeBPS">, deposit fee {{ info.vettingFeeBPS / 100 }}%</template>.</li>
              <li>A deposit is public: everyone sees your address and the amount.</li>
            </ul>
          </section>
          <section v-else class="card iv pg-act pv-act" aria-label="Deposit">
            <h2>Deposit into the pool</h2>
            <label class="field"><span>Amount</span>
              <div class="pg-amount"><input v-model="dep.amount" inputmode="decimal" autocomplete="off" placeholder="1" :disabled="dep.busy || info.dead" data-test="dep-amount" @keydown.enter.prevent="!dep.busy && mayDeposit && deposit()"><em>{{ S }}</em></div>
            </label>
            <div class="pg-chips"><button v-for="a in ['0.1', '1', '10', '100']" :key="a" type="button" :class="{ on: dep.amount === a }" :disabled="dep.busy" @click="dep.amount = a">{{ a }}</button></div>
            <p v-if="info.vettingFeeBPS && depFee > 0n" class="pg-small" data-test="dep-fee">Deposit fee {{ info.vettingFeeBPS / 100 }}%: {{ amount(depFee) }} {{ S }}, for the OysBio vault. Your private balance gets {{ amount(depGets) }} {{ S }}; withdrawing it costs no further OysBio fee.</p>
            <p class="pg-small">Round amounts hide better.</p>
            <label v-if="fresh.made" class="pv-saved"><input v-model="fresh.saved" type="checkbox" data-test="key-saved"><span>I saved my recovery key. Without it this deposit is lost.</span></label>
            <p v-if="older" class="pg-small t-warn" data-test="older-stop">This balance takes no new deposits. Withdraw it, then start again with a recovery key.</p>
            <button class="btn primary pg-cta" type="button" :disabled="dep.busy || info.dead || !mayDeposit" data-test="dep-go" @click="deposit">{{ dep.busy ? 'Check your wallet…' : 'Deposit' }}</button>
            <div v-if="dep.done" class="pv-ok" data-test="dep-done"><Spot k="done" sm /><b>Deposit confirmed</b><span>Transaction <RouterLink class="mono" :to="`/tx/${dep.tx}`">{{ short(dep.tx, 10, 8) }}</RouterLink>. It can be withdrawn privately after {{ waitText }}.</span></div>
            <p v-if="dep.error" class="err-text pv-p" data-test="dep-error">{{ dep.error }}</p>
            <ul class="pv-facts">
              <li>A deposit is public: everyone sees your address and the amount.</li>
              <li>Smallest deposit {{ amount(info.minimumDeposit) }} {{ S }}<template v-if="info.vettingFeeBPS">, deposit fee {{ info.vettingFeeBPS / 100 }}%</template>.</li>
              <li>You can take a deposit out in several parts, each to a different address.</li>
            </ul>
          </section>
        </div>

        <section class="card pg-stats" aria-label="The pool">
          <div class="pg-stat"><span>In the pool</span><b>{{ amount(info.balance, 4) }} <i>{{ S }}</i></b><small>every deposit not yet taken out</small></div>
          <div class="pg-stat"><span>Deposits</span><b>{{ group(info.counts.deposits) }}</b><small>{{ info.counts.waiting }} waiting<template v-if="info.counts.flagged">, {{ info.counts.flagged }} flagged</template></small></div>
          <div class="pg-stat"><span>Withdrawals</span><b>{{ group(info.counts.withdrawals) }}</b><small>{{ info.counts.returns }} returned to the depositor</small></div>
          <div class="pg-stat"><span>Approved list</span><b>{{ info.approval.root ? ago(info.approval.updatedAt, now) : 'Not yet' }}</b><small>deposits join after {{ waitText }}</small></div>
        </section>

        <section class="card" aria-label="Reports for an auditor">
          <div class="card-h"><h2>Reports for an auditor</h2></div>
          <div class="pv-rep" :class="{ one: !keys }">
            <div v-if="keys">
              <h3>Make a report</h3>
              <p class="pv-p">It shows, for the deposits made with these keys, every withdrawal that came from them and what is still in the pool. Give it to an auditor or a tax office when asked. It cannot be used to move your coins.</p>
              <button class="btn" type="button" :disabled="rep.busy" data-test="report-make" @click="makeReport">{{ rep.busy ? 'Preparing…' : 'Download my report' }}</button>
              <p v-if="rep.made" class="pv-p faint" data-test="report-made">Saved. Keep it private: it reveals your withdrawals.<template v-if="rep.unproven"> {{ rep.unproven }} deposit{{ rep.unproven > 1 ? 's' : '' }} made through a deposit address {{ rep.unproven > 1 ? 'are' : 'is' }} listed without a proof of the remaining balance.</template></p>
              <p v-if="rep.error" class="err-text pv-p">{{ rep.error }}</p>
            </div>
            <div>
              <h3>Check a report</h3>
              <p class="pv-p">For auditors: open a report file someone gave you. It is checked against the chain in this browser.</p>
              <div class="pv-row">
                <label class="btn">Open report file<input type="file" accept="application/json,.json" hidden data-test="report-file" @change="onReportFile"></label>
                <span v-if="rep.checking" class="faint">Checking…</span>
              </div>
              <p v-if="rep.checkError" class="err-text pv-p" data-test="report-error">{{ rep.checkError }}</p>
              <div v-if="rep.result" class="pv-result" data-test="report-result">
                <div :class="['pv-verdict', rep.result.ok ? 'good' : 'bad']"><Icon :name="rep.result.ok ? 'check' : 'x'" /><b>{{ rep.result.ok ? 'The report matches the chain' : 'The report does not hold up' }}</b></div>
                <p v-for="(er, i) in rep.result.errors" :key="i" class="err-text pv-p">{{ er }}</p>
                <p v-if="rep.result.links.length" class="pv-p">{{ rep.result.links.length }} deposit{{ rep.result.links.length > 1 ? 's' : '' }}, {{ amount(rep.result.deposited) }} {{ S }} paid in, {{ amount(rep.result.withdrawn) }} {{ S }} withdrawn.<template v-if="rep.result.owner"> Report made by <span class="mono">{{ short(rep.result.owner, 8, 6) }}</span> (stated, not proven).</template></p>
                <div v-for="l in rep.result.links" :key="l.label" class="pv-link">
                  <div><b>{{ amount(l.value) }} {{ S }}</b> deposited by <RouterLink class="mono" :to="`/address/${l.depositor}`">{{ short(l.depositor, 8, 6) }}</RouterLink> · <RouterLink class="mono" :to="`/tx/${l.tx}`">tx</RouterLink></div>
                  <div v-for="w in l.withdrawals" :key="w.tx + w.value" class="pv-sub">→ {{ amount(w.value) }} {{ S }} to <RouterLink class="mono" :to="`/address/${w.recipient}`">{{ short(w.recipient, 8, 6) }}</RouterLink><template v-if="w.fee && w.fee !== '0'"> (relay fee {{ amount(w.fee) }})</template> · <RouterLink class="mono" :to="`/tx/${w.tx}`">tx</RouterLink></div>
                  <div v-if="l.returned" class="pv-sub">↩ {{ amount(l.returned.value) }} {{ S }} returned to the depositor · <RouterLink class="mono" :to="`/tx/${l.returned.tx}`">tx</RouterLink></div>
                  <div v-if="l.tail" class="pv-sub">
                    <template v-if="l.tail.spentBy">⚠ The report says {{ amount(l.tail.value) }} {{ S }} is still in the pool, but it was withdrawn later: {{ amount(l.tail.spentBy.value) }} {{ S }} to <RouterLink class="mono" :to="`/address/${l.tail.spentBy.recipient}`">{{ short(l.tail.spentBy.recipient, 8, 6) }}</RouterLink> · <RouterLink class="mono" :to="`/tx/${l.tail.spentBy.tx}`">tx</RouterLink>. Ask for a new report.</template>
                    <template v-else-if="l.tail.returnedBy">⚠ The remaining {{ amount(l.tail.value) }} {{ S }} was returned to the depositor after this report was made.</template>
                    <template v-else-if="l.tailProven">● {{ amount(l.tail.value) }} {{ S }} still in the pool (proven, not withdrawn as of block {{ group(info.head) }}).</template>
                    <template v-else-if="l.tail.proof">✕ The proof of the remaining {{ amount(l.tail.value) }} {{ S }} is not valid.</template>
                    <template v-else>○ {{ amount(l.tail.value) }} {{ S }} should still be in the pool; the report carries no proof of it, so a later withdrawal could be missing.</template>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-h"><h2>Latest pool activity</h2><span class="tag-r">Public, like every transaction</span></div>
          <p v-if="!recent.length" class="pg-empty">Nothing yet.</p>
          <div v-else class="table-wrap rows snug pv-last"><table>
            <thead><tr><th>What</th><th>Address</th><th class="r">Amount</th><th>Block</th><th>Transaction</th></tr></thead>
            <tbody>
              <tr v-for="x in recent" :key="x.tx + x.i">
                <td class="c-l">{{ x.type }}</td>
                <td class="c-l"><RouterLink class="mono" :to="`/address/${x.who}`">{{ short(x.who, 8, 6) }}</RouterLink></td>
                <td class="r num c-r">{{ amount(x.value) }} {{ S }}</td>
                <td class="c-r" data-l="Block"><RouterLink :to="`/block/${x.block}`">{{ group(x.block) }}</RouterLink></td>
                <td class="c-w" data-l="Transaction"><RouterLink class="mono" :to="`/tx/${x.tx}`">{{ short(x.tx, 10, 8) }}</RouterLink></td>
              </tr>
            </tbody>
          </table></div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pv-link-b { display: inline-flex; border: 0; background: none; padding: 0; text-align: left; color: var(--t2); font: 500 var(--fs-small) var(--font); text-decoration: underline; text-decoration-color: var(--link); text-underline-offset: 4px; cursor: pointer; }
.pv-link-b:hover { color: var(--t1); }
.pv-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.pv-row input { flex: 1 1 200px; min-width: 0; }
.field .pv-row .btn { height: 48px; }
.pv-p { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.pv-p.faint { font-size: var(--fs-small); color: var(--t3); }

/* the panel that acts: unlock, then deposit */
.pv-act { align-self: start; position: sticky; top: 92px; }
.pv-facts { margin: 4px 0 0; padding: 0; list-style: none; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.pv-facts li { padding: 10px 0; border-top: 1px solid var(--hair); }
.pv-act .pg-chips { align-items: center; }
.pv-ok { display: grid; gap: 4px; padding: 16px 18px; border-radius: 18px; background: var(--ok-soft); color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); }
.pv-ok b { color: var(--ok); font-weight: 500; }
.pv-ok a, .pv-facts a { color: var(--t1); }

/* the balance and the deposits behind it */
.pv-total { display: grid; grid-template-columns: 1.25fr 1fr; }
.pv-total > div { display: grid; gap: 10px; padding: 24px 26px 26px; min-width: 0; }
.pv-total > div + div { border-left: 1px solid var(--hair); }
.pv-total span { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.pv-total b { font: 500 var(--fs-h2)/1 var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pv-total b i { font: 500 var(--fs-small) var(--font); font-style: normal; letter-spacing: 0; color: var(--t3); }
.pv-inner { margin: 0 18px 18px; }
.pv-total + .pg-empty, .pv-inner + .pg-empty { border-top: 1px solid var(--hair); }
.pv-notes { list-style: none; margin: 0; padding: 0; }
.pv-notes > li { padding: 18px 26px 20px; border-top: 1px solid var(--hair); display: grid; gap: 9px; }
.pv-note-h { display: flex; justify-content: space-between; gap: 10px; align-items: center; flex-wrap: wrap; }
.pv-amt { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.pv-amt b { font: 500 var(--fs-h3) var(--display); letter-spacing: var(--ls-h3); font-variant-numeric: tabular-nums; }
.pv-amt span, .pv-meta { font-size: var(--fs-small); color: var(--t3); }
.pv-note-h .badge .icon { display: none; }
.pv-flat { background: var(--fill-2); color: var(--t2); }
.pv-panel { margin-top: 6px; padding: 18px 20px 20px; border-radius: 20px; background: var(--fill); }
.pv-seg { align-self: start; flex-wrap: wrap; }
.pv-step { font-size: var(--fs-small); color: var(--t3); }
.pv-keys { display: grid; gap: 14px; justify-items: start; padding: 16px 26px 20px; border-top: 1px solid var(--hair); }
.pv-saved { display: flex; gap: 10px; align-items: flex-start; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.pv-saved input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--ok); }
.pv-seed { display: grid; gap: 10px; justify-items: start; }
.pv-seed code { word-break: break-all; padding: 11px 14px; border-radius: 14px; background: rgba(2, 14, 13, .45); border: 1px solid var(--hair); font-size: var(--fs-mono); }

/* how it works: the name of the row, then what it says */
.pv-how { margin: 0; padding: 4px 26px 8px; }
.pv-how > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 4px 22px; padding: 16px 0; border-top: 1px solid var(--hair); font-size: var(--fs-small); line-height: var(--lh-small); }
.pv-how > div:first-child { border-top: 0; }
.pv-how dt { color: var(--t1); font-weight: 500; }
.pv-how dd { margin: 0; color: var(--t2); }
.pg-cap a { color: var(--t2); }

/* reports for an auditor */
.pv-rep { display: grid; grid-template-columns: 1fr 1fr; }
.pv-rep > div { display: grid; align-content: start; justify-items: start; gap: 14px; padding: 24px 26px 26px; min-width: 0; }
.pv-rep > div + div { border-left: 1px solid var(--hair); }
.pv-rep h3 { margin: 0; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.pv-rep.one { grid-template-columns: minmax(0, 1fr); }
.pv-result { display: grid; gap: 12px; width: 100%; }
.pv-verdict { display: flex; align-items: center; gap: 8px; padding: 13px 18px; border-radius: 16px; font-size: var(--fs-small); }
.pv-verdict b { font-weight: 500; }
.pv-verdict.good { background: var(--ok-soft); color: var(--ok); }
.pv-verdict.bad { background: var(--bad-soft); color: var(--bad); }
.pv-verdict .icon { display: none; }
.pv-link { padding: 14px 0 0; border-top: 1px solid var(--hair); display: grid; gap: 6px; font-size: var(--fs-small); color: var(--t2); }
.pv-link b { font-weight: 500; color: var(--t1); }
.pv-sub { padding-left: 14px; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }
.t-warn, .pg-small.t-warn { color: var(--warn); }

@media (max-width: 370px) { .pv-last td:nth-child(1) { flex-basis: 34% !important; } }
@media (max-width: 1020px) {
  .pv-act { position: static; order: -1; }
}
@media (max-width: 720px) {
  .pv-last td:is(:nth-child(1), :nth-child(3)) { order: -1; }
  .pv-total { grid-template-columns: minmax(0, 1fr); }
  .pv-total > div { padding: 18px 18px 20px; }
  .pv-total > div + div { border-left: 0; border-top: 1px solid var(--hair); }
  .pv-total b { font-size: var(--fs-h2); }
  .pv-inner { margin: 0 12px 12px; }
  .pv-notes > li, .pv-keys { padding-inline: 18px; }
  .pv-panel { padding: 16px; }
  .pv-how { padding: 2px 18px 6px; }
  .pv-how > div { grid-template-columns: minmax(0, 1fr); gap: 3px; padding: 13px 0; }
  .pv-rep { grid-template-columns: minmax(0, 1fr); }
  .pv-rep > div { padding: 20px 18px 22px; }
  .pv-rep > div + div { border-left: 0; border-top: 1px solid var(--hair); }
}
</style>
