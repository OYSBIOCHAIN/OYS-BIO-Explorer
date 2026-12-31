<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { encodeFunctionData, decodeFunctionResult, formatUnits, getAddress, isAddress, parseAbi } from 'viem';
import Icon from '../components/Icon.vue';
import Addr from '../components/Addr.vue';
import CoinMark from '../components/CoinMark.vue';
import Ago from '../components/Ago.vue';
import { PageHead, Loading, ErrorState } from '../components/Ui.js';
import { api } from '../lib/api.js';
import { net } from '../lib/net.js';
import { wallet, connect, ensureChain, hasWallet, restoreAccount, rpcCall, sendTransaction, waitForReceipt, walletError } from '../lib/wallet.js';
import { chainName, isTestnet, toast, store } from '../lib/store.js';
import { group } from '../lib/format.js';
import { fundsMismatch } from '../lib/pins.js';
import {
  CSV_TEMPLATE, parseList, checkRows, mergeDuplicates, toCsv, planBatches, callFor, batchIdOf, explainRevert, checkReceipt, beforeSending, findPaid,
} from '../lib/multisend-core.js';

const ERC20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
]);
const PAGE = 50;
const STORE_KEY = `oys_multisend_job_${net.key || 'main'}`;

const info = ref(null);
const infoError = ref('');
async function loadInfo() {
  try {
    const got = await api(`/multisend${wallet.account ? `?address=${wallet.account}` : ''}`);
    // the contract that receives the approval is built into this page; a server that names another one is refused, so a changed
    // server cannot point approvals elsewhere
    const bad = got && got.available && got.contract ? fundsMismatch(got.chainId, 'multiSender', got.contract.address) : null;
    if (bad) throw new Error(bad);
    info.value = got;
    infoError.value = '';
  } catch (e) {
    infoError.value = e.message;
  }
}
const contract = computed(() => (info.value && info.value.contract ? info.value.contract.address : null));
const symbol = computed(() => (store.stats ? store.stats.network.symbol : 'OYS'));

const chainOk = ref(false);
const nativeBalance = ref(null);
async function doConnect() {
  try {
    await connect();
    await ensureChain();
    chainOk.value = true;
    await Promise.all([refreshBalances(), loadInfo()]);
  } catch (e) {
    toast(walletError(e));
  }
}
watch(() => wallet.account, () => {
  invalidate();
  if (chainOk.value) refreshBalances();
  loadInfo();
});
watch(() => wallet.chainId, (id) => {
  if (info.value && id != null && id !== info.value.chainId) {
    chainOk.value = false;
    invalidate();
  }
});

const asset = ref('native');
const tokenInput = ref('');
const token = ref(null);
const tokenError = ref('');
const tokenBalance = ref(null);
const allowance = ref(null);
const tokenOptions = ref([]);
const native = computed(() => asset.value === 'native');
const paused = computed(() => !!(info.value && info.value.pause && info.value.pause.paused));
const decimals = computed(() => (native.value ? 18 : token.value ? token.value.decimals : 18));
const unit = computed(() => (native.value ? symbol.value : token.value ? token.value.symbol : ''));

async function loadTokenOptions() {
  const list = [];
  try {
    const r = await api('/tokens');
    for (const t of r.tokens || []) if ((t.kind || 'erc20').toLowerCase().includes('20')) list.push({ address: t.address, label: `${t.symbol || '?'} · ${t.name || t.address}` });
  } catch {
  }
  for (const t of (info.value && info.value.testTokens) || []) if (!list.some((x) => x.address === t.address)) list.push({ address: t.address, label: `${t.symbol} · ${t.name} (test token)` });
  tokenOptions.value = list;
}

async function call(to, abi, functionName, args = []) {
  const data = encodeFunctionData({ abi, functionName, args });
  const out = await rpcCall('eth_call', [{ to, data }, 'latest']);
  return decodeFunctionResult({ abi, functionName, data: out });
}
async function pickToken() {
  tokenError.value = '';
  token.value = null;
  tokenBalance.value = null;
  allowance.value = null;
  invalidate();
  const a = tokenInput.value.trim();
  if (!a) return;
  if (!isAddress(a, { strict: false })) {
    tokenError.value = 'Not a valid token address.';
    return;
  }
  const address = getAddress(a);
  try {
    const t = await api(`/token/${address.toLowerCase()}`).catch(() => null);
    const meta = t && (t.token || t);
    if (meta && meta.decimals != null && meta.symbol) {
      token.value = { address, name: meta.name || meta.symbol, symbol: meta.symbol, decimals: Number(meta.decimals) };
    } else if (chainOk.value) {
      const [dec, sym, name] = await Promise.all([call(address, ERC20, 'decimals'), call(address, ERC20, 'symbol'), call(address, ERC20, 'name').catch(() => '')]);
      token.value = { address, name: name || sym, symbol: sym, decimals: Number(dec) };
    } else {
      tokenError.value = 'Connect your wallet to read this token.';
      return;
    }
    if (token.value.decimals > 36) throw new Error('Unusual token: more than 36 decimals.');
    await refreshBalances();
  } catch (e) {
    token.value = null;
    tokenError.value = `This address does not look like an ERC-20 token (${e.shortMessage || e.message}).`;
  }
}
watch(asset, () => {
  invalidate();
  if (!native.value && !tokenOptions.value.length) loadTokenOptions();
});

async function refreshBalances() {
  if (!wallet.account || !chainOk.value) return;
  try {
    nativeBalance.value = BigInt(await rpcCall('eth_getBalance', [wallet.account, 'latest']));
    if (token.value && contract.value) {
      tokenBalance.value = await call(token.value.address, ERC20, 'balanceOf', [wallet.account]);
      allowance.value = await call(token.value.address, ERC20, 'allowance', [wallet.account, contract.value]);
    }
  } catch (e) {
    toast(walletError(e));
  }
}

const mode = ref('equal');
const equalAmount = ref('');
const pasted = ref('');
const rows = ref([]);
const allowDuplicates = ref(false);
const onlyProblems = ref(false);
const page = ref(1);
const rowErrors = ref({});

const checked = computed(() => {
  const c = checkRows(rows.value, {
    mode: mode.value, decimals: decimals.value, equalAmount: equalAmount.value, contract: contract.value,
    token: native.value ? null : token.value && token.value.address, sender: wallet.account, allowDuplicates: allowDuplicates.value,
  });
  for (const [i, msg] of Object.entries(rowErrors.value)) if (c.rows[i]) c.rows[i].errors.push(msg);
  if (Object.keys(rowErrors.value).length) {
    c.invalidCount = c.rows.filter((r) => r.errors.length).length;
    c.validCount = c.count - c.invalidCount;
    c.ok = false;
  }
  return c;
});
const shown = computed(() => {
  const all = checked.value.rows.map((r, i) => ({ ...r, i }));
  const list = onlyProblems.value ? all.filter((r) => r.errors.length || r.warnings.length) : all;
  return { list: list.slice((page.value - 1) * PAGE, page.value * PAGE), pages: Math.max(1, Math.ceil(list.length / PAGE)), total: list.length };
});
watch([mode, equalAmount, allowDuplicates, decimals], () => invalidate());
watch(rows, () => invalidate(), { deep: true });

function applyPasted() {
  const parsed = parseList(pasted.value);
  if (!parsed.length) {
    toast('No recipients found in the text.');
    return;
  }
  rows.value = parsed;
  page.value = 1;
  rowErrors.value = {};
  if (mode.value === 'equal' && parsed.some((r) => r.amount)) mode.value = 'custom';
  toast(`${parsed.length} recipient${parsed.length === 1 ? '' : 's'} loaded`);
}
async function uploadCsv(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) {
    toast('File too large (5 MB at most).');
    return;
  }
  pasted.value = await f.text();
  applyPasted();
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const addRow = () => {
  rows.value.push({ line: null, address: '', amount: '' });
  page.value = Math.ceil(rows.value.length / PAGE);
};
const removeRow = (i) => rows.value.splice(i, 1);
function mergeDupes() {
  const before = rows.value.length;
  rows.value = mergeDuplicates(rows.value, { mode: mode.value, decimals: decimals.value });
  toast(`${before - rows.value.length} duplicate${before - rows.value.length === 1 ? '' : 's'} merged`);
}
function dropInvalid() {
  const keep = checked.value.rows.map((r, i) => (r.errors.length ? null : rows.value[i])).filter(Boolean);
  const n = rows.value.length - keep.length;
  rows.value = keep;
  rowErrors.value = {};
  page.value = 1;
  toast(`${n} row${n === 1 ? '' : 's'} removed`);
}

function fmt(v, d = decimals.value) {
  if (v == null) return '—';
  const neg = v < 0n;
  const [i, f = ''] = formatUnits(neg ? -v : v, d).split('.');
  let frac = f;
  if (i !== '0') frac = f.slice(0, 6);
  else {
    const lead = f.length - f.replace(/^0+/, '').length;
    frac = f.slice(0, lead + 4);
  }
  frac = frac.replace(/0+$/, '');
  return (neg ? '-' : '') + group(i) + (frac ? '.' + frac : '');
}
const total = computed(() => checked.value.total);
const enoughToken = computed(() => native.value || tokenBalance.value == null || tokenBalance.value >= total.value);
const needsApproval = computed(() => !native.value && allowance.value != null && allowance.value < total.value);

const maxShare = ref(0.5);
const plan = ref(null);
const planning = ref(false);
const planProgress = ref('');
const planError = ref('');
const confirmed = ref(false);
function invalidate() {
  if (running.value) return;
  plan.value = null;
  planError.value = '';
  confirmed.value = false;
}
const jobId = ref('');
const estimateFor = (start, end) => {
  const c = callFor({ native: native.value, mode: mode.value, token: token.value && token.value.address, rows: checked.value.rows, start, end, batchId: batchIdOf(jobId.value, 0) });
  return rpcCall('eth_estimateGas', [{ from: wallet.account, to: contract.value, data: c.data, ...(c.value > 0n ? { value: '0x' + c.value.toString(16) } : {}) }]).then(BigInt);
};
function revertData(e) {
  let x = e;
  for (let i = 0; x && i < 6; i++) {
    if (typeof x.data === 'string' && x.data.startsWith('0x')) return x.data;
    if (x.data && typeof x.data.data === 'string') return x.data.data;
    x = x.cause || x.error;
  }
  return null;
}
async function prepare() {
  planError.value = '';
  plan.value = null;
  rowErrors.value = {};
  if (!checked.value.ok) return;
  planning.value = true;
  try {
    await ensureChain();
    await refreshBalances();
    if (!native.value && !enoughToken.value) throw new Error(`Your ${unit.value} balance is lower than the total.`);
    if (needsApproval.value) {
      const data = encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [contract.value, total.value] });
      const g = BigInt(await rpcCall('eth_estimateGas', [{ from: wallet.account, to: token.value.address, data }]));
      const gasPrice = BigInt(await rpcCall('eth_gasPrice'));
      plan.value = { approval: { amount: total.value, gas: g, fee: g * gasPrice }, batches: [], gasPrice };
      return;
    }
    jobId.value = crypto.randomUUID();
    const head = await rpcCall('eth_getBlockByNumber', ['latest', false]);
    const blockGasLimit = BigInt(head.gasLimit);
    const batches = await planBatches({
      count: checked.value.count, estimate: estimateFor, blockGasLimit, maxBlockShare: maxShare.value, headroom: 1.2,
      onProgress: (d, n) => (planProgress.value = `${group(d)} of ${group(n)} recipients estimated`),
    });
    const gasPrice = BigInt(await rpcCall('eth_gasPrice'));
    const est = batches.reduce((s, b) => s + b.gasEstimate, 0n);
    const lim = batches.reduce((s, b) => s + b.gasLimit, 0n);
    plan.value = { batches, gasPrice, blockGasLimit, feeEstimate: est * gasPrice, feeMax: lim * gasPrice, jobId: jobId.value };
    if (native.value && nativeBalance.value != null && nativeBalance.value < total.value + plan.value.feeMax) {
      planError.value = `Your balance (${fmt(nativeBalance.value, 18)} ${symbol.value}) does not cover the total plus fees (${fmt(total.value + plan.value.feeMax, 18)} ${symbol.value}).`;
    }
  } catch (e) {
    const data = revertData(e);
    const why = explainRevert(data);
    if (why.name === 'NativeTransferFailed' || why.name === 'InvalidRecipient') {
      const idx = rows.value.findIndex((r) => r.address && why.args[1] && String(r.address).toLowerCase() === String(why.args[1]).toLowerCase());
      if (idx >= 0) rowErrors.value = { [idx]: why.name === 'NativeTransferFailed' ? 'This address cannot receive OYS (a contract that rejects payments)' : 'Not allowed as recipient' };
    }
    planError.value = data ? why.message : walletError(e);
  } finally {
    planning.value = false;
    planProgress.value = '';
  }
}
const approving = ref(false);
async function approve() {
  const me = wallet.account; // the account at the click
  approving.value = true;
  try {
    const data = encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [contract.value, total.value] });
    const hash = await sendTransaction({ to: token.value.address, data, gas: (plan.value.approval.gas * 12n) / 10n, expect: me });
    toast('Approval sent, waiting for the block…');
    const r = await waitForReceipt(hash);
    if (!r || r.status !== '0x1') throw new Error('The approval failed or did not confirm.');
    await refreshBalances();
    if (allowance.value < total.value) throw new Error('The approval did not reach the required amount.');
    toast(`Approved ${fmt(total.value)} ${unit.value}`);
    await prepare();
  } catch (e) {
    toast(walletError(e));
  } finally {
    approving.value = false;
  }
}

async function revoke() {
  const me = wallet.account;
  approving.value = true;
  try {
    const data = encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [contract.value, 0n] });
    const hash = await sendTransaction({ to: token.value.address, data, expect: me });
    const r = await waitForReceipt(hash);
    if (!r || r.status !== '0x1') throw new Error('The transaction failed or did not confirm.');
    await refreshBalances();
    invalidate();
    toast('Approval set to 0');
  } catch (e) {
    toast(walletError(e));
  } finally {
    approving.value = false;
  }
}

const job = ref(null);
const running = ref(false);
const stopAsked = ref(false);
let unsaved = false; // the stored job is older than the one on the page
function saveJob() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(job.value, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    unsaved = false;
  } catch {
    unsaved = true;
  }
}
const recipientsDone = computed(() => (job.value ? job.value.batches.filter((b) => b.status === 'confirmed').reduce((s, b) => s + b.count, 0) : 0));
const jobTotal = computed(() => (job.value ? job.value.batches.reduce((s, b) => s + b.count, 0) : 0));
const jobFinished = computed(() => job.value && job.value.batches.every((b) => b.status === 'confirmed'));

// One run at a time over all tabs of this browser: two tabs with the same job would both pay its remaining batches
async function alone(fn) {
  if (!navigator.locks) return fn();
  return navigator.locks.request(STORE_KEY, { ifAvailable: true }, (lock) => (lock ? fn() : toast('A Multi-Send is already running, here or in another tab. Nothing was sent.')));
}
const start = () => alone(startNow);
const retry = () => alone(retryNow);
async function startNow() {
  if (!plan.value || !plan.value.batches.length || !confirmed.value || running.value) return;
  running.value = true;
  const rowsNow = checked.value.rows;
  // the block where the job starts: from there on the chain can tell which batches were paid (findPaid)
  let fromBlock;
  try {
    fromBlock = Number(await rpcCall('eth_blockNumber', []));
    if (!Number.isSafeInteger(fromBlock)) throw new Error('The chain did not answer. Nothing was sent; try again.');
  } catch (e) {
    running.value = false;
    toast(walletError(e));
    return;
  }
  if (!plan.value || !confirmed.value) { // the list was changed while the chain was asked
    running.value = false;
    return;
  }
  running.value = false; // runFrom sets it again, in the same step
  confirmed.value = false; // a finished plan is not sent again without a new check
  job.value = {
    fromBlock, id: plan.value.jobId, createdAt: Date.now(), chainId: info.value.chainId, contract: contract.value, sender: wallet.account,
    asset: native.value ? symbol.value : unit.value, token: native.value ? null : token.value.address, decimals: decimals.value, mode: mode.value,
    total: total.value.toString(), batches: plan.value.batches.map((b) => {
      const c = callFor({ native: native.value, mode: mode.value, token: token.value && token.value.address, rows: rowsNow, start: b.start, end: b.end, batchId: batchIdOf(plan.value.jobId, b.index) });
      return { index: b.index, start: b.start, end: b.end, count: c.count, total: c.total.toString(), value: c.value.toString(), data: c.data, gasLimit: b.gasLimit.toString(), batchId: batchIdOf(plan.value.jobId, b.index), status: 'queued', hash: null, block: null, error: '' };
    }),
  };
  saveJob();
  await runFrom(0);
}
// again: a job that is continued. Another tab may have paid any batch since, so the chain is asked about each one
async function runFrom(first, again = false) {
  running.value = true;
  stopAsked.value = false;
  try {
    for (const b of job.value.batches.slice(first)) {
      if (b.status === 'confirmed') continue;
      if (stopAsked.value) {
        b.status = 'stopped';
        continue;
      }
      if (b.hash || b.asked || again) {
        // undefined: no answer. A batch is sent again only when the chain has said that it was not paid.
        const none = () => undefined;
        const receipt = b.hash ? await rpcCall('eth_getTransactionReceipt', [b.hash]).catch(none) : null;
        const mined = receipt && receipt.blockNumber;
        const pending = b.hash && !mined ? await rpcCall('eth_getTransactionByHash', [b.hash]).catch(none) : null;
        // a stored job without a start block: its hash decides alone
        const log = mined || pending || job.value.fromBlock == null ? null
          : await findPaid(rpcCall, { contract: job.value.contract, batchId: b.batchId, sender: job.value.sender, fromBlock: job.value.fromBlock }).catch(none);
        const next = log === undefined && !b.hash ? 'unsure' : beforeSending({ hash: b.hash, receipt, pending, log, asked: b.asked, sure: b.sure });
        if (next === 'unsure') {
          b.status = 'unknown';
          b.error = 'The chain did not answer, so this batch was not sent again. Try again in a minute.';
          saveJob();
          break;
        }
        if (next === 'confirm') {
          b.sure = true; // the next Continue asks the chain once more, then sends
          b.status = 'stopped';
          b.error = b.hash ? 'The chain no longer knows the earlier transaction of this batch, and shows no payment. If your wallet still lists it as pending, cancel it there first. Then press Continue once more.' : 'Your wallet was asked for this batch before and the chain shows no payment yet. If the request is still open or waiting in your wallet, do not send it again. Otherwise press Continue once more.';
          saveJob();
          break;
        }
        if (next === 'settle' || next === 'paid') {
          const r = next === 'settle' ? receipt : await rpcCall('eth_getTransactionReceipt', [log.transactionHash]).catch(none);
          if (r && r.blockNumber) {
            b.hash = r.transactionHash || b.hash;
            settle(b, r);
          } else {
            b.hash = log.transactionHash;
            b.status = 'pending';
          }
          saveJob();
          if (b.status !== 'confirmed') break;
          continue;
        }
        if (next === 'resend') b.hash = null; // it failed on the chain: nobody was paid
        if (next === 'wait') {
          b.sure = false;
          b.status = 'pending';
          b.error = 'Still waiting for the earlier transaction of this batch; it was not sent again.';
          const r2 = await waitForReceipt(b.hash, { isStopped: () => stopAsked.value });
          if (r2) settle(b, r2);
          saveJob();
          if (b.status !== 'confirmed') break;
          continue;
        }
      }
      b.status = 'wallet';
      b.error = '';
      b.sure = false;
      b.asked = true; // kept before the wallet opens: a reload in the middle must not forget the request
      saveJob();
      try {
        b.hash = await sendTransaction({ to: job.value.contract, data: b.data, value: BigInt(b.value), gas: BigInt(b.gasLimit), expect: job.value.sender });
      } catch (e) {
        b.asked = false;
        b.status = e && e.code === 4001 ? 'rejected' : 'failed';
        b.error = walletError(e);
        saveJob();
        break;
      }
      b.asked = false;
      b.status = 'pending';
      saveJob();
      const r = await waitForReceipt(b.hash);
      if (!r) {
        b.status = 'unknown';
        b.error = 'No receipt yet. Check the transaction link before retrying; it is not sent again while it can still confirm.';
        saveJob();
        break;
      }
      settle(b, r);
      saveJob();
      if (b.status !== 'confirmed') break;
    }
  } finally {
    running.value = false;
    await refreshBalances();
    loadInfo();
  }
}
function settle(b, r) {
  const ok = checkReceipt(r, { contract: job.value.contract, batchId: b.batchId, sender: job.value.sender, token: job.value.token, count: b.count, total: BigInt(b.total) });
  b.block = parseInt(r.blockNumber, 16);
  b.gasUsed = parseInt(r.gasUsed, 16);
  b.status = ok.ok ? 'confirmed' : 'failed';
  b.error = ok.ok ? '' : ok.reason;
}
async function retryNow() {
  if (running.value) return;
  try { // another tab may have gone on with this job
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!unsaved && saved && saved.id === job.value.id) job.value = saved;
  } catch {
  }
  const i = job.value.batches.findIndex((b) => b.status !== 'confirmed');
  if (i < 0) return;
  try {
    await connect();
    if (wallet.account !== job.value.sender) {
      toast(`Switch your wallet to ${job.value.sender}, the account that started this job.`);
      return;
    }
    await ensureChain();
  } catch (e) {
    toast(walletError(e));
    return;
  }
  for (const b of job.value.batches.slice(i)) if (b.status !== 'confirmed' && !b.hash) b.status = 'queued';
  await runFrom(i, true);
}
function clearJob() {
  job.value = null;
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
  }
}
const STATUS = {
  queued: ['Queued', ''], wallet: ['Confirm in wallet', 'b-warn'], pending: ['Waiting for block', 'b-warn'], confirmed: ['Confirmed', 'b-ok'],
  failed: ['Failed', 'b-bad'], rejected: ['Cancelled in wallet', 'b-bad'], stopped: ['Not sent', ''], unknown: ['No receipt yet', 'b-warn'],
};
const txLink = (h) => `/tx/${h}`;

onMounted(async () => {
  await loadInfo();
  // connected in the top bar already and on this network: no second "Connect wallet"
  try {
    if (info.value && info.value.available && (wallet.account || (await restoreAccount())) && Number(await rpcCall('eth_chainId', [])) === info.value.chainId) {
      chainOk.value = true;
      refreshBalances();
    }
  } catch {}
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && saved.batches && saved.chainId === (info.value && info.value.chainId)) {
      job.value = saved;
      for (const b of saved.batches) if (b.status === 'wallet') b.status = b.hash ? 'pending' : 'stopped';
    }
  } catch {
  }
});
</script>

<template>
  <div>
    <PageHead art="multisend" :crumbs="['Multi-Send']" title="Multi-Send." quiet="One list, everyone paid."
      :sub="`Send ${symbol} or an ERC-20 token to many addresses on ${chainName()}. Long lists are split into several transactions by their real gas cost, and your wallet asks you to confirm each one.`" />
    <div class="wrap desk pg-wrap">
      <ErrorState v-if="infoError" :message="infoError" />
      <Loading v-else-if="!info" />

      <section v-else-if="!info.available" class="card pg-na"><Spot k="lock" />
        <div>
          <h3>Multi-Send is not available on {{ chainName() }} yet</h3>
          <p v-if="!isTestnet()">The contract is being tested on the Testnet. It is audited internally and goes live on Mainnet only after an external audit, which will be commissioned once funding is available, and written approval.</p>
          <p v-else>No Multi-Send contract is registered for this network.</p>
          <a v-if="!isTestnet()" class="btn" href="/testnet/multisend">Try it on the Testnet</a>
        </div>
      </section>

      <template v-else>
        <div v-if="paused" class="notice err" role="alert"><b>Multi-Send is paused.</b> The guardian stopped this contract as an emergency measure. No batch can be sent until governance unpauses it, which goes through the 48-hour timelock in public view. Your funds are not affected: the contract never holds any. <RouterLink to="/governance">See governance and the pause history</RouterLink></div>

        <div class="pg-deal">
          <div class="pg-col">
            <section class="card" aria-label="What to send">
              <div class="card-h"><h2>What to send</h2><span v-if="wallet.account && chainOk && nativeBalance != null" class="tag-r ms-bal">{{ fmt(nativeBalance, 18) }} {{ symbol }} held</span></div>
              <div class="card-b stack-sm">
                <div class="pg-chips" role="tablist" aria-label="Asset">
                  <button type="button" role="tab" :aria-selected="native" :class="{ on: native }" @click="asset = 'native'">{{ symbol }}, the coin</button>
                  <button type="button" role="tab" :aria-selected="!native" :class="{ on: !native }" @click="asset = 'token'">ERC-20 token</button>
                </div>
              <div v-if="!native" class="stack-sm">
                <label class="field">
                  <span>Token contract</span>
                  <div class="ms-inline">
                    <input v-model="tokenInput" class="mono" list="ms-tokens" placeholder="0x… or pick from the list" spellcheck="false" autocomplete="off" @change="pickToken" @keydown.enter.prevent="pickToken">
                    <button class="btn" type="button" @click="pickToken">Load</button>
                  </div>
                  <datalist id="ms-tokens"><option v-for="t in tokenOptions" :key="t.address" :value="t.address">{{ t.label }}</option></datalist>
                  <small v-if="tokenError" class="err-text">{{ tokenError }}</small>
                </label>
                <div v-if="token" class="ms-token">
                  <b>{{ token.symbol }}</b><span class="faint">{{ token.name }} · {{ token.decimals }} decimals</span>
                  <span v-if="tokenBalance != null">Balance <b>{{ fmt(tokenBalance) }}</b></span>
                  <span v-if="allowance != null">Approved for Multi-Send <b>{{ fmt(allowance) }}</b></span>
                  <button v-if="allowance && !running && !approving" class="btn sm" type="button" @click="revoke">Set approval to 0</button>
                </div>
              </div>
              </div>
            </section>

            <section class="card ms-who" aria-label="Who gets it">
              <div class="card-h"><h2>Who gets it</h2><span class="tag-r">{{ rows.length ? `${group(checked.count)} recipients` : 'One per line' }}</span></div>
              <div class="card-b stack-sm">
                <div class="pg-chips" role="tablist" aria-label="Distribution">
                  <button type="button" role="tab" :aria-selected="mode === 'equal'" :class="{ on: mode === 'equal' }" @click="mode = 'equal'">Same amount for everyone</button>
                  <button type="button" role="tab" :aria-selected="mode === 'custom'" :class="{ on: mode === 'custom' }" @click="mode = 'custom'">Amount per recipient</button>
                </div>
                <div v-if="mode === 'equal'" class="field">
                  <span>Amount for each</span>
                  <div class="pg-amount"><input v-model="equalAmount" type="text" inputmode="decimal" placeholder="0" autocomplete="off" aria-label="Amount per recipient"><em>{{ unit || 'token' }}</em></div>
                  <small v-if="checked.equalError && equalAmount" class="err-text">{{ checked.equalError }}</small>
                </div>
                <div class="field">
                  <span class="field-row"><span>Paste addresses{{ mode === 'custom' ? ' and amounts' : '' }}</span>
                    <span class="ms-actions">
                      <span class="upload btn sm">Upload CSV<input type="file" accept=".csv,.txt,text/csv,text/plain" aria-label="Upload CSV" @change="uploadCsv"></span>
                      <button class="btn sm" type="button" @click="download('multisend-template.csv', CSV_TEMPLATE)">CSV template</button>
                    </span>
                  </span>
                  <textarea v-model="pasted" rows="6" spellcheck="false" aria-label="Paste a list, one per line" :placeholder="mode === 'custom' ? '0x1111…1111, 1.5\n0x2222…2222, 20' : '0x1111…1111\n0x2222…2222'" />
                </div>
                <div class="ms-row">
                  <button class="btn primary" type="button" :disabled="!pasted.trim()" @click="applyPasted">Load list</button>
                  <button class="btn" type="button" @click="addRow">Add a row</button>
                  <span class="pg-small">Loading replaces the table. Decimals use a dot (12.5).</span>
                </div>

              <template v-if="rows.length">
                <div class="ms-stats">
                  <span><b>{{ group(checked.count) }}</b> recipients</span>
                  <span :class="checked.invalidCount ? 't-bad' : 't-ok'"><b>{{ group(checked.invalidCount) }}</b> with errors</span>
                  <span v-if="checked.duplicates" class="t-warn"><b>{{ group(checked.duplicates) }}</b> duplicates</span>
                  <span>Total <b>{{ fmt(total) }} {{ unit }}</b></span>
                </div>
                <div class="ms-row">
                  <label class="check"><input v-model="onlyProblems" type="checkbox" @change="page = 1"> Show only rows with problems</label>
                  <label class="check"><input v-model="allowDuplicates" type="checkbox"> Allow duplicates (paid once per row)</label>
                  <button v-if="checked.duplicates" class="btn sm" type="button" @click="mergeDupes">Merge duplicates</button>
                  <button v-if="checked.invalidCount" class="btn sm" type="button" @click="dropInvalid">Remove rows with errors</button>
                  <button class="btn sm" type="button" @click="download('multisend-list.csv', toCsv(checked.rows, decimals))">Export</button>
                  <button class="btn sm" type="button" @click="rows = []; rowErrors = {}">Clear</button>
                </div>
                <div class="table-wrap rows ms-list">
                  <table class="ms-table">
                    <thead><tr><th class="r">#</th><th>Address</th><th>Amount <i v-if="unit" class="sy">({{ unit }})</i></th><th>Check</th><th /></tr></thead>
                    <tbody>
                      <tr v-for="r in shown.list" :key="r.i" :class="{ bad: r.errors.length, warn: !r.errors.length && r.warnings.length }">
                        <td class="r faint c-l" data-l="Row">{{ r.i + 1 }}</td>
                        <td class="c-w"><input v-model="rows[r.i].address" class="mono ms-cell" spellcheck="false" autocomplete="off" :aria-invalid="!!r.errors.length" :aria-label="`Address ${r.i + 1}`"></td>
                        <td class="c-l">
                          <input v-if="mode === 'custom'" v-model="rows[r.i].amount" class="ms-cell ms-num" inputmode="decimal" :aria-label="`Amount ${r.i + 1}`">
                          <span v-else class="faint">{{ r.value != null ? fmt(r.value) : '—' }}</span>
                        </td>
                        <td class="ms-msg c-r">
                          <span v-for="e in r.errors" :key="e" class="t-bad">{{ e }}</span>
                          <span v-for="w in r.warnings" :key="w" class="t-warn">{{ w }}</span>
                          <span v-if="!r.errors.length && !r.warnings.length" class="t-ok"><Icon name="check" />OK</span>
                        </td>
                        <td class="c-r"><button class="btn sm icon-only" type="button" :aria-label="`Remove row ${r.i + 1}`" @click="removeRow(r.i)"><Icon name="x" /></button></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div v-if="shown.pages > 1" class="ms-row ms-pager">
                  <button class="btn sm" type="button" aria-label="Previous page" :disabled="page <= 1" @click="page--"><Icon name="chevL" /></button>
                  <span class="faint">Page {{ page }} of {{ shown.pages }} · {{ group(shown.total) }} rows</span>
                  <button class="btn sm" type="button" aria-label="Next page" :disabled="page >= shown.pages" @click="page++"><Icon name="chevR" /></button>
                </div>
              </template>
              </div>
            </section>
          </div>

          <section class="card iv pg-act ms-go" :class="{ long: rows.length > 0 }" aria-label="Review and send">
            <div class="ms-total"><span>You send</span><b>{{ fmt(total) }} <i>{{ unit }}</i></b></div>
            <dl class="pg-rows">
              <div><dt>Recipients</dt><dd>{{ group(checked.count) }}</dd></div>
              <div><dt>Your balance</dt><dd :class="{ 't-bad': (native && nativeBalance != null && nativeBalance < total) || !enoughToken }">{{ native ? (nativeBalance != null ? `${fmt(nativeBalance, 18)} ${symbol}` : '—') : tokenBalance != null ? `${fmt(tokenBalance)} ${unit}` : '—' }}</dd></div>
              <div v-if="!native"><dt>Approved</dt><dd :class="{ 't-warn': needsApproval }">{{ allowance != null ? `${fmt(allowance)} ${unit}` : '—' }}</dd></div>
              <div><dt>Transactions</dt><dd>{{ plan && plan.batches.length ? plan.batches.length : '—' }}</dd></div>
              <div><dt>Network fee</dt><dd>{{ plan && plan.batches.length ? `about ${fmt(plan.feeEstimate, 18)} ${symbol}` : '—' }}</dd></div>
            </dl>
            <label class="field">
              <span>Gas per transaction, at most</span>
              <select v-model.number="maxShare" @change="invalidate">
                <option :value="0.25">25% of a block</option>
                <option :value="0.5">50% of a block (default)</option>
                <option :value="0.75">75% of a block</option>
              </select>
            </label>
            <div v-if="planError" class="notice err"><b>Cannot send yet.</b> {{ planError }}</div>
            <div v-if="plan && plan.approval" class="notice ms-approve">
              <b>First, approve exactly {{ fmt(plan.approval.amount) }} {{ unit }}</b>
              Multi-Send may then move this amount from your wallet, and no more. The approval is its own transaction (about {{ group(plan.approval.gas) }} gas, ≈ {{ fmt(plan.approval.fee, 18) }} {{ symbol }} fee). After it confirms, the batches are estimated.
            </div>
            <div class="pg-do">
              <template v-if="!wallet.account || !chainOk">
                <button v-if="hasWallet()" class="btn primary pg-cta" type="button" @click="doConnect">Connect wallet</button>
                <p class="pg-small">{{ hasWallet() ? `Your wallet is switched to ${chainName()} (chain ID ${info.chainId}) if needed.` : 'No browser wallet found. Install OysBio Wallet or another EVM wallet, then reload this page.' }}</p>
              </template>
              <button v-else-if="plan && plan.approval" class="btn primary pg-cta" type="button" :disabled="approving" @click="approve">{{ approving ? 'Waiting for the approval…' : `Approve ${fmt(plan.approval.amount)} ${unit}` }}</button>
              <template v-else-if="plan && plan.batches.length">
                <label class="check ms-confirm"><input v-model="confirmed" type="checkbox"> I checked the network, the asset, every address and amount. Transfers on a blockchain cannot be undone.</label>
                <button class="btn primary pg-cta" type="button" :disabled="paused || !confirmed || running || !!planError" @click="start">Send {{ plan.batches.length }} transaction{{ plan.batches.length === 1 ? '' : 's' }}</button>
                <p class="pg-small">Your wallet asks you to confirm each one. The full plan is below.</p>
              </template>
              <button v-else class="btn primary pg-cta" type="button" :disabled="paused || !checked.ok || planning || running || (!native && !token)" @click="prepare">{{ planning ? 'Estimating gas…' : 'Estimate gas and prepare' }}</button>
              <p v-if="planProgress" class="pg-small">{{ planProgress }}</p>
              <p v-else-if="rows.length && !checked.ok" class="pg-small">Fix or remove the rows with errors first.</p>
            </div>
          </section>
        </div>

        <section v-if="job" class="card">
          <div class="card-h"><h2>Progress</h2><span class="tag-r">{{ jobFinished ? 'Done' : running ? 'Sending' : 'Stopped' }}</span></div>
          <div class="card-b stack-sm">
              <div class="ms-bar" role="progressbar" :aria-valuenow="recipientsDone" aria-valuemin="0" :aria-valuemax="jobTotal"><i :style="{ width: `${jobTotal ? (recipientsDone / jobTotal) * 100 : 0}%` }" /></div>
              <div class="ms-stats">
                <span><b>{{ group(recipientsDone) }}</b> of {{ group(jobTotal) }} recipients paid</span>
                <span>{{ job.batches.filter((b) => b.status === 'confirmed').length }} of {{ job.batches.length }} transactions confirmed</span>
                <span v-if="jobFinished" class="t-ok"><Icon name="check" />Done</span>
              </div>
              <div class="table-wrap rows">
                <table>
                  <thead><tr><th>Batch</th><th>Recipients</th><th>Status</th><th>Transaction</th><th class="r">Gas used</th></tr></thead>
                  <tbody>
                    <tr v-for="b in job.batches" :key="b.index">
                      <td class="c-l" data-l="Batch">{{ b.index + 1 }}</td>
                      <td class="c-r" data-l="Recipients">{{ group(b.start + 1) }}–{{ group(b.end) }}</td>
                      <td class="c-w"><span :class="['badge', STATUS[b.status][1]]">{{ STATUS[b.status][0] }}</span><div v-if="b.error" class="faint ms-err">{{ b.error }}</div></td>
                      <td class="c-w"><RouterLink v-if="b.hash" class="mono" :to="txLink(b.hash)">{{ b.hash.slice(0, 12) }}…</RouterLink><span v-else class="faint">—</span><span v-if="b.block" class="faint"> · block {{ group(b.block) }}</span></td>
                      <td class="r mono c-w" data-l="Gas used">{{ b.gasUsed ? group(b.gasUsed) : '—' }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div class="ms-row">
                <button v-if="running" class="btn" type="button" :disabled="stopAsked" @click="stopAsked = true">{{ stopAsked ? 'Stopping after this batch…' : 'Stop after this batch' }}</button>
                <button v-if="!running && !jobFinished" class="btn primary" type="button" @click="retry">Continue with the remaining batches</button>
                <button v-if="!running" class="btn" type="button" @click="clearJob">Close</button>
              </div>
              <p class="faint ms-hint">Batches already confirmed are never sent again. A batch whose transaction is still pending is waited for, not repeated.</p>
          </div>
        </section>

        <section v-if="plan && plan.batches.length" class="card">
          <div class="card-h"><h2>The plan, before you sign</h2><span class="tag-r">{{ plan.batches.length }} transaction{{ plan.batches.length === 1 ? '' : 's' }}</span></div>
                <dl class="ms-preview">
                  <div><dt>Network</dt><dd>{{ chainName() }} · chain ID {{ info.chainId }}</dd></div>
                  <div><dt>Contract</dt><dd><Addr :address="contract" /> <span v-if="info.contract.verified" class="badge b-ok"><Icon name="badgeCheck" />Verified</span> <span class="faint">v{{ info.contract.version }}</span></dd></div>
                  <div v-if="info.pause"><dt>Emergency pause</dt><dd>{{ info.pause.paused ? 'Paused' : 'Active' }} <span class="faint">· the guardian ({{ info.pause.guardianLabel || info.pause.guardian }}) can pause at once; only the timelock ({{ info.pause.adminLabel || info.pause.admin }}) can unpause</span></dd></div>
                  <div><dt>Asset</dt><dd>{{ native ? `${symbol} (native)` : `${token.symbol} · ${token.address}` }}</dd></div>
                  <div><dt>Recipients</dt><dd>{{ group(checked.count) }} · {{ mode === 'equal' ? `${equalAmount} ${unit} each` : 'amount per recipient' }}</dd></div>
                  <div><dt>Total sent</dt><dd><b>{{ fmt(total) }} {{ unit }}</b></dd></div>
                  <div><dt>Transactions</dt><dd>{{ plan.batches.length }} (each at most {{ Math.round(maxShare * 100) }}% of the {{ group(plan.blockGasLimit) }} gas block limit)</dd></div>
                  <div><dt>Gas price</dt><dd>{{ fmt(plan.gasPrice, 9) }} gwei</dd></div>
                  <div><dt>Network fee</dt><dd>≈ {{ fmt(plan.feeEstimate, 18) }} {{ symbol }} <span class="faint">(at most {{ fmt(plan.feeMax, 18) }} if every batch used its full gas limit)</span></dd></div>
                  <div v-if="native"><dt>Balance after</dt><dd>≈ {{ fmt(nativeBalance - total - plan.feeEstimate, 18) }} {{ symbol }}</dd></div>
                </dl>
                <div class="table-wrap rows">
                  <table>
                    <thead><tr><th>Batch</th><th>Recipients</th><th class="r">Gas estimate</th><th class="r">Gas limit</th><th class="r">Fee ≈</th></tr></thead>
                    <tbody>
                      <tr v-for="b in plan.batches" :key="b.index">
                        <td class="c-l" data-l="Batch">{{ b.index + 1 }}</td><td class="c-r" data-l="Recipients">{{ group(b.start + 1) }}–{{ group(b.end) }} <span class="faint">({{ b.end - b.start }})</span></td>
                        <td class="r mono c-w" data-l="Gas estimate">{{ group(b.gasEstimate) }}</td><td class="r mono c-w" data-l="Gas limit">{{ group(b.gasLimit) }}</td><td class="r c-w" data-l="Fee ≈">{{ fmt(b.gasEstimate * plan.gasPrice, 18) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
        </section>

        <section v-if="info.history && info.history.length" class="card ms-hist">
          <div class="card-h"><h2>Your recent Multi-Send transactions</h2></div>
          <ul>
            <li v-for="h in info.history.slice(0, 10)" :key="h.hash">
              <RouterLink class="mono" :to="txLink(h.hash)">{{ h.hash.slice(0, 14) }}…</RouterLink>
              <span :class="h.status === 1 ? 't-ok' : 't-bad'">{{ h.status === 1 ? 'Success' : 'Failed' }}</span>
              <span class="faint"><Ago :ts="h.timestamp" /></span>
            </li>
          </ul>
        </section>

        <section class="card pg-help">
          <div>
            <h3>How it works</h3>
            <ol>
              <li><b>All or nothing</b>If one transfer in a transaction fails, nobody in that batch is paid.</li>
              <li><b>Split by gas</b>Batches are sized by real gas estimates, never a fixed count, and stay under your share of the block gas limit.</li>
              <li><b>Exact approval</b>For a token, you approve exactly the total. Tokens go straight from your wallet to each recipient; the contract never holds them.</li>
            </ol>
          </div>
          <div>
            <h3>Good to know</h3>
            <ul>
              <li>Tokens that take a fee on every transfer deliver less than the listed amounts.</li>
              <li>The contract has no withdraw function and keeps nothing; OysBio can only pause it. <RouterLink :to="`/address/${contract}`">View its verified source</RouterLink>.</li>
              <li v-if="isTestnet()">Testnet: coins and test tokens have no value.</li>
            </ul>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.tag-r.ms-bal { letter-spacing: 0; text-transform: none; }
.ms-who { flex: 1; }
.ms-row { display: flex; align-items: center; gap: 10px 12px; flex-wrap: wrap; }
.ms-inline { display: flex; gap: 8px; }
.ms-inline input { flex: 1; min-width: 0; }
.ms-inline .btn { height: 48px; padding: 0 22px; }
.ms-actions { display: inline-flex; gap: 8px; flex-wrap: wrap; }
.field-row > span:first-child { color: inherit; }
.ms-token { display: flex; flex-wrap: wrap; gap: 6px 20px; align-items: baseline; padding: 15px 18px; border-radius: 16px; background: var(--fill); font-size: var(--fs-small); color: var(--t2); }
.ms-token b { font-weight: 500; color: var(--t1); }
.ms-go.long { align-self: start; position: sticky; top: 92px; }
.ms-total { display: grid; gap: 4px; }
.ms-total > span { font-size: var(--fs-small); color: var(--t2); }
.ms-total > b { font: 500 var(--fs-h2)/var(--lh-h2) var(--display); letter-spacing: var(--ls-h2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ms-total > b i { font: 500 var(--fs-body) var(--font); font-style: normal; letter-spacing: 0; color: var(--t3); }
.ms-approve b { display: block; margin-bottom: 4px; font-weight: 600; }
.ms-stats { display: flex; flex-wrap: wrap; gap: 8px 24px; padding-top: 18px; border-top: 1px solid var(--hair); font-size: var(--fs-small); color: var(--t2); }
.ms-stats b { font-weight: 500; color: var(--t1); font-variant-numeric: tabular-nums; }
.ms-who .table-wrap { margin: 0 -24px -24px; border-top: 1px solid var(--hair); }
.ms-who .table-wrap:has(+ .ms-pager) { margin-bottom: 0; }
.ms-table td { vertical-align: middle; padding-block: 8px; }
.ms-cell { width: 100%; min-width: 0; height: 38px; padding: 0 11px; border: 1px solid var(--hair-2); border-radius: 11px; background: rgba(2, 14, 13, .35); color: var(--t1); font: inherit; font-size: var(--fs-small); outline: 0; }
.ms-cell.mono { font-family: var(--mono); min-width: 22ch; }
.ms-num { max-width: 150px; text-align: right; font-variant-numeric: tabular-nums; }
.ms-cell:focus { border-color: var(--t1); }
tr.bad .ms-cell[aria-invalid="true"] { border-color: rgba(255, 155, 147, .5); background: var(--bad-soft); }
.ms-msg { min-width: 130px; font-size: var(--fs-small); }
.ms-msg span { display: block; }
.ms-msg .icon { display: none; }
.ms-pager { justify-content: center; }
.ms-hint { margin: 0; font-size: var(--fs-small); }
.ms-preview { display: grid; grid-template-columns: 1fr 1fr; margin: 0; overflow: hidden; }
.ms-preview div { display: grid; align-content: start; gap: 5px; min-width: 0; padding: 16px 24px 18px; box-shadow: -1px 0 0 var(--hair), 0 -1px 0 var(--hair); }
.ms-preview dt { font: 500 var(--fs-label)/var(--lh-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ms-preview dd { margin: 0; font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.ms-preview + .table-wrap { border-top: 1px solid var(--hair); }
.ms-confirm { align-items: flex-start; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); }
.ms-confirm input { flex: none; width: 18px; height: 18px; margin-top: 1px; accent-color: #072e2b; }
.ms-bar { height: 4px; border-radius: 4px; background: var(--fill-2); overflow: hidden; }
.ms-bar i { display: block; height: 100%; border-radius: 4px; background: #d3f5e3; transition: width .4s ease; }
.ms-bar + .ms-stats { padding-top: 0; border-top: 0; }
.ms-err { font-size: var(--fs-small); margin-top: 3px; max-width: 42ch; }
.ms-hist ul { margin: 0; padding: 0; list-style: none; }
.ms-hist li { display: grid; grid-template-columns: minmax(0, 1fr) 120px 140px; gap: 10px; padding: 13px 24px; border-top: 1px solid var(--hair); font-size: var(--fs-small); }
.ms-hist li:first-child { border-top: 0; }
.t-ok { color: var(--ok); }
.t-warn { color: var(--warn); }
.t-bad { color: var(--bad); }
@media (max-width: 1020px) { .ms-go.long { position: static; } }
/* where the card has the room, the whole address is in sight: it is what the person checks before paying */
@media (min-width: 1300px), (min-width: 760px) and (max-width: 1020px) {
  .ms-list .ms-cell.mono { min-width: calc(42ch + 11px); padding: 0 9px; font-size: var(--fs-label); letter-spacing: -.02em; }
  .ms-list.ms-list.ms-list :is(th, td) { padding-inline: 7px; }
  .ms-list.ms-list.ms-list :is(th, td):first-child { padding-left: 20px; }
  .ms-list.ms-list.ms-list :is(th, td):last-child { padding-right: 18px; }
  .ms-list .ms-msg { min-width: 84px; white-space: normal; }
}
@media (max-width: 720px) {
  .ms-preview { grid-template-columns: 1fr; }
  .ms-preview div { padding: 14px 18px 15px; }
  .ms-who .table-wrap { margin: 0 -18px -18px; }
  .ms-total > b { font-size: var(--fs-h2); }
  .ms-hist li { grid-template-columns: minmax(0, 1fr) auto; padding: 12px 18px; }
}
@media (max-width: 720px) {
  .btn.sm { height: 40px; padding: 0 15px; }
  .btn.sm.icon-only { width: 40px; padding: 0; }
  /* a row of the list: its number and the cross, the whole address on one line, then the amount and the check */
  .ms-list td:is(:nth-child(1), :nth-child(5)) { order: -1; }
  .ms-list .ms-cell { height: 44px; }
  .ms-list .ms-cell.mono { min-width: 0; padding: 0 8px; font-size: var(--fs-label); letter-spacing: -.02em; }
  .ms-list .ms-num { max-width: 150px; text-align: left; }
  .ms-list .ms-msg { min-width: 0; max-width: 170px; }
}
</style>
