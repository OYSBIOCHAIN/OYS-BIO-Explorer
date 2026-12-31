import { decodeErrorResult, decodeEventLog, encodeFunctionData, getAddress, isAddress, keccak256, parseUnits, stringToHex, formatUnits } from 'viem';
import { MULTISEND_ABI } from './multisend-abi.js';

export { MULTISEND_ABI };
export const ZERO = '0x0000000000000000000000000000000000000000';

export const CSV_TEMPLATE =
  'address,amount\n' +
  '0x1111111111111111111111111111111111111111,1.5\n' +
  '0x2222222222222222222222222222222222222222,20\n' +
  '0x3333333333333333333333333333333333333333,0.25\n';

export function parseList(text) {
  const rows = [];
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const parts = line.split(/[,;\t]|\s+/).map((p) => p.trim().replace(/^"(.*)"$/, '$1')).filter((p, j) => p !== '' || j === 0);
    if (i === 0 || !rows.length) {
      if (/^(address|recipient|wallet|to)$/i.test(parts[0] || '')) return;
    }
    rows.push({ line: i + 1, address: parts[0] || '', amount: parts[1] || '', extra: parts.length > 2, extraNumeric: parts.slice(2).some((p) => /^[+-]?[\d.]+[a-z$€]{0,10}$/i.test(p)) });
  });
  return rows;
}

const addrCache = new Map();
function normAddress(raw) {
  const hit = addrCache.get(raw);
  if (hit) return hit;
  let res;
  if (!raw) res = { ok: false, error: 'Address missing' };
  else if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) res = { ok: false, error: 'Not a valid address' };
  else {
    const address = getAddress(raw.toLowerCase());
    const body = raw.slice(2);
    res = { ok: true, address, key: address.toLowerCase(), badChecksum: /[a-f]/.test(body) && /[A-F]/.test(body) && raw !== address };
  }
  if (addrCache.size > 250000) addrCache.clear();
  addrCache.set(raw, res);
  return res;
}
const unitCache = new Map();
function unitsOf(text, decimals) {
  const k = `${decimals}|${text}`;
  let v = unitCache.get(k);
  if (!v) {
    v = toUnits(text, decimals);
    if (unitCache.size > 250000) unitCache.clear();
    unitCache.set(k, v);
  }
  return v;
}

export function checkRows(rows, { mode, decimals, equalAmount, contract, token, sender, allowDuplicates = false }) {
  checkDecimals(decimals);
  const seen = new Map();
  let equal = null;
  if (mode === 'equal') equal = toUnits(equalAmount, decimals);
  const c = contract ? contract.toLowerCase() : null;
  const t = token ? token.toLowerCase() : null;
  const me = sender ? sender.toLowerCase() : null;
  const out = rows.map((r, i) => {
    const errors = [];
    const warnings = [];
    let address = String(r.address || '').trim();
    const a = normAddress(address);
    if (!a.ok) errors.push(a.error);
    else {
      if (a.badChecksum) errors.push('Checksum (upper/lower case) does not match: typo?');
      address = a.address;
      if (address === ZERO) errors.push('Zero address');
      if (a.key === c) errors.push('This is the Multi-Send contract itself');
      if (a.key === t) warnings.push('This is the token contract');
      if (a.key === me) warnings.push('Your own address');
    }
    let value = null;
    if (mode === 'equal') {
      value = equal.value;
      if (r.amount !== '' && r.amount != null) warnings.push('Amount in the list is ignored (equal amount)');
    } else {
      const v = unitsOf(String(r.amount ?? '').trim(), decimals);
      if (v.error) errors.push(v.error);
      value = v.value;
    }
    if (r.extraNumeric) errors.push('Extra numeric column: use a dot as the decimal point and no thousands separator');
    else if (r.extra) warnings.push('Extra columns ignored');
    let duplicateOf = null;
    if (a.ok && seen.has(a.key)) {
      duplicateOf = seen.get(a.key);
      (allowDuplicates ? warnings : errors).push(`Duplicate of row ${duplicateOf + 1}`);
    } else if (a.ok) seen.set(a.key, i);
    return { ...r, address, value, errors, warnings, duplicateOf };
  });
  const valid = out.filter((r) => !r.errors.length);
  const total = valid.reduce((s, r) => s + (r.value || 0n), 0n);
  return {
    rows: out,
    count: out.length,
    validCount: valid.length,
    invalidCount: out.length - valid.length,
    duplicates: out.filter((r) => r.duplicateOf != null).length,
    total,
    equalError: mode === 'equal' ? equal.error : null,
    ok: out.length > 0 && valid.length === out.length && !(mode === 'equal' && equal.error),
  };
}

// The decimals of the coin or token are required: without them "1.5" would become 2 whole units.
export function checkDecimals(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new Error('decimals must be a whole number from 0 to 77 (read decimals() of the token).');
  return decimals;
}

export function toUnits(text, decimals) {
  checkDecimals(decimals);
  const s = String(text ?? '').trim();
  if (!s) return { value: null, error: 'Amount missing' };
  if (!/^\d+(\.\d+)?$/.test(s)) return { value: null, error: 'Amount must be a number like 12.5' };
  const frac = (s.split('.')[1] || '').replace(/0+$/, '');
  if (frac.length > decimals) return { value: null, error: `At most ${decimals} decimals` };
  const value = parseUnits(s, decimals);
  if (value === 0n) return { value: 0n, error: 'Amount must be greater than 0' };
  return { value, error: null };
}

export function mergeDuplicates(rows, { mode, decimals }) {
  checkDecimals(decimals);
  const out = [];
  const at = new Map();
  for (const r of rows) {
    const key = isAddress(String(r.address).trim(), { strict: false }) ? String(r.address).trim().toLowerCase() : null;
    if (key && at.has(key)) {
      const first = out[at.get(key)];
      if (mode !== 'equal') {
        const a = toUnits(first.amount, decimals);
        const b = toUnits(r.amount, decimals);
        if (!a.error && !b.error) first.amount = formatUnits(a.value + b.value, decimals);
      }
      continue;
    }
    if (key) at.set(key, out.length);
    out.push({ ...r });
  }
  return out;
}

export function toCsv(rows, decimals) {
  return 'address,amount\n' + rows.map((r) => `${r.address},${r.value != null ? formatUnits(r.value, decimals) : r.amount}`).join('\n') + '\n';
}

export const batchIdOf = (jobId, index) => keccak256(stringToHex(`oysbio-multisend:${jobId}:${index}`));

// contract and chainId are optional: with them the result is a whole call { to, value, data, chainId } that a wallet signs for
// this chain only.
export function callFor({ native, mode, token, rows, start, end, batchId, contract, chainId }) {
  const slice = rows.slice(start, end);
  if (!slice.length) throw new Error('Batch is empty.');
  const bad = slice.findIndex((r) => (r.errors && r.errors.length) || typeof r.value !== 'bigint' || r.value <= 0n);
  if (bad >= 0) throw new Error(`Row ${start + bad + 1} did not pass the check and cannot be sent.`);
  const recipients = slice.map((r) => r.address);
  const equal = mode === 'equal';
  const amount = slice[0].value;
  const amounts = slice.map((r) => r.value);
  const total = equal ? amount * BigInt(slice.length) : amounts.reduce((s, v) => s + v, 0n);
  let data;
  if (native) {
    data = equal
      ? encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'disperseNativeEqual', args: [batchId, recipients, amount] })
      : encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'disperseNativeVariable', args: [batchId, recipients, amounts] });
  } else {
    data = equal
      ? encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'disperseTokenEqual', args: [batchId, token, recipients, amount] })
      : encodeFunctionData({ abi: MULTISEND_ABI, functionName: 'disperseTokenVariable', args: [batchId, token, recipients, amounts] });
  }
  const out = { data, value: native ? total : 0n, total, count: slice.length };
  if (contract != null) out.to = getAddress(contract);
  if (chainId != null) {
    if (!Number.isSafeInteger(Number(chainId)) || Number(chainId) <= 0) throw new Error('Bad chain id.');
    out.chainId = Number(chainId);
  }
  return out;
}

export async function planBatches({ count, estimate, blockGasLimit, maxBlockShare = 0.5, headroom = 1.2, onProgress }) {
  if (!(count > 0)) return [];
  if (!(maxBlockShare > 0 && maxBlockShare <= 0.9)) throw new Error('Safety margin must leave 10% to 100% of a block unused.');
  const cap = Math.floor(Number(blockGasLimit) * maxBlockShare);
  const budget = cap / headroom;
  const est = async (s, e) => {
    const g = Number(await estimate(s, e));
    if (!Number.isFinite(g) || g <= 0) throw new Error('The gas estimate is not a valid number.');
    return g;
  };
  const g1 = await est(0, 1);
  if (g1 > budget) throw new Error(`One transfer needs ${g1.toLocaleString()} gas, more than the ${Math.floor(budget).toLocaleString()} allowed per batch.`);
  const probe = Math.min(count, 16);
  const gp = probe > 1 ? await est(0, probe) : g1;
  let per = probe > 1 ? Math.max(1, (gp - g1) / (probe - 1)) : g1;
  let base = Math.max(0, g1 - per);
  const batches = [];
  let start = 0;
  while (start < count) {
    let size = Math.max(1, Math.min(count - start, Math.floor((budget - base) / per)));
    let g = 0;
    for (let tries = 0; ; tries++) {
      g = await est(start, start + size);
      if (g <= budget) break;
      if (size === 1) throw new Error(`Recipient ${start + 1} alone needs more gas than a batch may use.`);
      if (tries > 12) throw new Error('Could not find a batch size that fits the gas limit.');
      size = Math.max(1, Math.floor(size * (budget / g) * 0.97));
    }
    if (size > 1) per = Math.max(per, (g - base) / size);
    batches.push({ index: batches.length, start, end: start + size, gasEstimate: BigInt(Math.ceil(g)), gasLimit: BigInt(Math.min(Math.ceil(g * headroom), Number(blockGasLimit))) });
    start += size;
    if (onProgress) onProgress(start, count);
  }
  return batches;
}

const ERROR_TEXT = {
  NoRecipients: () => 'The list is empty.',
  LengthMismatch: (a) => `Recipients (${a[0]}) and amounts (${a[1]}) differ in number.`,
  InvalidRecipient: (a) => `Recipient ${Number(a[0]) + 1} of the batch is not allowed (${a[1]}).`,
  ZeroAmount: (a) => `Amount ${Number(a[0]) + 1} of the batch is zero.`,
  ValueMismatch: (a) => `The OYS sent (${a[1]}) does not match the total (${a[0]}).`,
  NativeTransferFailed: (a) => `Recipient ${Number(a[0]) + 1} of the batch (${a[1]}) cannot receive OYS (a contract that rejects payments).`,
  InvalidToken: (a) => `${a[0]} is not a token contract.`,
  InsufficientBalance: (a) => `Balance too low: needs ${a[0]}, has ${a[1]} (base units).`,
  InsufficientAllowance: (a) => `Approval too low: needs ${a[0]}, approved ${a[1]} (base units).`,
  ReentrancyGuardReentrantCall: () => 'A recipient tried to call Multi-Send again during the transfer.',
  SafeERC20FailedOperation: (a) => `The token refused the transfer (${a[0]}).`,
  ReceivedMismatch: (a) => `Recipient ${Number(a[0]) + 1} would receive ${a[2]} instead of ${a[1]} (base units): this token takes a fee or changes balances on transfer, so nothing was sent.`,
  EnforcedPause: () => 'Multi-Send is paused (emergency). Sending is blocked until governance unpauses it through the 48-hour timelock.',
};

export function explainRevert(data) {
  if (!data || data === '0x') return { name: null, args: [], message: 'The transaction would fail (no reason given).' };
  try {
    const e = decodeErrorResult({ abi: MULTISEND_ABI, data });
    const f = ERROR_TEXT[e.errorName];
    return { name: e.errorName, args: e.args || [], message: f ? f(e.args || []) : e.errorName };
  } catch {
    return { name: null, args: [], message: 'The transaction would fail.' };
  }
}

/**
 * What to do with a batch before it is sent (again). receipt, pending: what the chain answered for the hash of the batch
 * (null: the chain knows none), or undefined when no answer came. log: the BatchDispersed event of this batch and sender
 * (null: none, undefined: not read). asked: the wallet was asked for this batch and the page never got the answer.
 * sure: the person was asked ('confirm') and wants it sent. A transaction the chain no longer knows can still be sent again by
 * the wallet that holds it, so it is asked about too. Ask the chain again before the second answer.
 *   'settle' a receipt is there · 'resend' the earlier transaction failed on the chain, so nobody was paid
 *   'wait' it is still on its way · 'paid' the event is on the chain · 'confirm' ask the person first
 *   'send' · 'unsure' not every answer came: send nothing
 */
export function beforeSending({ hash, receipt, pending, log, asked = false, sure = false }) {
  if (log) return 'paid';
  if (hash) {
    if (receipt === undefined) return 'unsure';
    if (receipt && receipt.blockNumber) return receipt.status === '0x1' ? 'settle' : 'resend';
    if (pending === undefined) return 'unsure';
    if (pending) return 'wait';
  }
  if ((hash || asked) && log === undefined) return 'unsure';
  return (hash || asked) && !sure ? 'confirm' : 'send';
}

const BATCH_TOPIC = keccak256(stringToHex('BatchDispersed(bytes32,address,address,uint256,uint256)'));
const LOG_STEP = 5000; // blocks per request, below the limit of the public RPC
/** The payment of a batch on the chain, found by its event (batch and sender are indexed). -> log, or null when there is none */
export async function findPaid(rpc, { contract, batchId, sender, fromBlock }) {
  // without a real start block no block would be read, and "not paid" would be the answer
  const from = typeof fromBlock === 'bigint' ? Number(fromBlock) : fromBlock;
  if (!Number.isSafeInteger(from) || from < 0) throw new Error('fromBlock must be the number of the block where the job started.');
  const head = Number(await rpc('eth_blockNumber', []));
  const hex = (n) => '0x' + n.toString(16);
  const topics = [BATCH_TOPIC, batchId, '0x' + String(sender).toLowerCase().slice(2).padStart(64, '0')];
  if (!Number.isSafeInteger(head) || head < from) throw new Error('The chain gave no usable answer.');
  for (let at = from; at <= head; at += LOG_STEP) {
    const logs = await rpc('eth_getLogs', [{ address: contract, topics, fromBlock: hex(at), toBlock: hex(Math.min(head, at + LOG_STEP - 1)) }]);
    if (!Array.isArray(logs)) throw new Error('The chain gave no usable answer.');
    if (logs.length) return logs[0];
  }
  return null;
}

export function checkReceipt(receipt, { contract, batchId, sender, token, count, total }) {
  if (!receipt) return { ok: false, reason: 'No receipt' };
  if (receipt.status !== 'success' && receipt.status !== '0x1' && receipt.status !== 1) return { ok: false, reason: 'The transaction failed on chain (reverted).' };
  let summary = null;
  let transfers = 0;
  for (const log of receipt.logs || []) {
    if (!log.address || log.address.toLowerCase() !== contract.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: MULTISEND_ABI, data: log.data, topics: log.topics });
      if (ev.eventName === 'BatchDispersed') summary = ev.args;
      if (ev.eventName === 'Dispersed' && ev.args.batchId === batchId) transfers++;
    } catch {
    }
  }
  if (!summary) return { ok: false, reason: 'The transaction has no Multi-Send result event.' };
  const want = (token || ZERO).toLowerCase();
  if (summary.batchId !== batchId || summary.sender.toLowerCase() !== sender.toLowerCase() || summary.token.toLowerCase() !== want ||
      summary.recipients !== BigInt(count) || summary.total !== total || transfers !== count) {
    return { ok: false, reason: 'The result event does not match the batch that was sent.' };
  }
  return { ok: true, reason: '' };
}
