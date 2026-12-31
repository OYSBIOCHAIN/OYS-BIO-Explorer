import {
  parseAbi, encodeFunctionData, decodeFunctionData, decodeErrorResult, encodeAbiParameters, getAddress, isAddress, keccak256, toHex,
  formatUnits, zeroHash, zeroAddress,
} from 'viem';
import { UNREAD_CALL, amountUnits, approvalSentence, withChain } from './multisig-core.js';
import { FUNDS } from './pins.js';

export const GOVERNANCE_DELAY_SECONDS = 172800;

export const TIMELOCK_ABI = parseAbi([
  'function PROPOSER_ROLE() view returns (bytes32)',
  'function EXECUTOR_ROLE() view returns (bytes32)',
  'function CANCELLER_ROLE() view returns (bytes32)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function getMinDelay() view returns (uint256)',
  'function getTimestamp(bytes32 id) view returns (uint256)',
  'function getOperationState(bytes32 id) view returns (uint8)',
  'function isOperation(bytes32 id) view returns (bool)',
  'function isOperationPending(bytes32 id) view returns (bool)',
  'function isOperationReady(bytes32 id) view returns (bool)',
  'function isOperationDone(bytes32 id) view returns (bool)',
  'function hashOperation(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt) pure returns (bytes32)',
  'function hashOperationBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt) pure returns (bytes32)',
  'function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)',
  'function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)',
  'function execute(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt) payable',
  'function executeBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt) payable',
  'function cancel(bytes32 id)',
  'function updateDelay(uint256 newDelay)',
  'function grantRole(bytes32 role, address account)',
  'function revokeRole(bytes32 role, address account)',
  'event CallScheduled(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data, bytes32 predecessor, uint256 delay)',
  'event CallExecuted(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data)',
  'event CallSalt(bytes32 indexed id, bytes32 salt)',
  'event Cancelled(bytes32 indexed id)',
  'event MinDelayChange(uint256 oldDuration, uint256 newDuration)',
  'event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)',
  'event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)',
  'error TimelockInsufficientDelay(uint256 delay, uint256 minDelay)',
  'error TimelockUnexpectedOperationState(bytes32 operationId, bytes32 expectedStates)',
  'error TimelockUnexecutedPredecessor(bytes32 predecessorId)',
  'error TimelockUnauthorizedCaller(address caller)',
  'error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)',
]);

export const PAUSABLE_ABI = parseAbi([
  'function paused() view returns (bool)',
  'function admin() view returns (address)',
  'function guardian() view returns (address)',
  'function pause()',
  'function unpause()',
  'function setGuardian(address newGuardian)',
  'function transferAdmin(address newAdmin)',
  'event Paused(address indexed by)',
  'event Unpaused(address indexed by)',
  'event AdminChanged(address indexed previousAdmin, address indexed newAdmin)',
  'event GuardianChanged(address indexed previousGuardian, address indexed newGuardian)',
  'error EnforcedPause()',
  'error NotAdmin(address caller)',
  'error NotGuardian(address caller)',
]);

// the fee vault: only its owner, a timelock, can take the collected fees out
export const VAULT_ABI = parseAbi([
  'function owner() view returns (address)',
  'function balance() view returns (uint256)',
  'function withdraw(address to, uint256 amount)',
  'function withdrawAll(address to)',
  'function withdrawToken(address token, address to, uint256 amount)',
  'function transferOwnership(address newOwner)',
  'function acceptOwnership()',
]);
const VAULTS = new Set(Object.values(FUNDS).map((x) => x.feeVault).filter(Boolean));

const ERC20 = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function increaseAllowance(address spender, uint256 addedValue) returns (bool)',
  'function transferFrom(address from, address to, uint256 amount) returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
]);

export const ROLES = {
  DEFAULT_ADMIN: zeroHash,
  PROPOSER: keccak256(toHex('PROPOSER_ROLE')),
  EXECUTOR: keccak256(toHex('EXECUTOR_ROLE')),
  CANCELLER: keccak256(toHex('CANCELLER_ROLE')),
};
export const ROLE_NAME = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [v, k]));

export const OPERATION_STATE = ['unset', 'waiting', 'ready', 'done'];

export const saltOf = (text) => keccak256(toHex(String(text)));

export function operationId({ target, value = 0n, data = '0x', predecessor = zeroHash, salt = zeroHash }) {
  return keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [getAddress(target), BigInt(value), data, predecessor, salt],
  ));
}
export function batchOperationId({ targets, values, payloads, predecessor = zeroHash, salt = zeroHash }) {
  return keccak256(encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint256[]' }, { type: 'bytes[]' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [targets.map((t) => getAddress(t)), values.map((v) => BigInt(v)), payloads, predecessor, salt],
  ));
}

// An address a person typed or pasted: its capital and small letters must fit (EIP-55), otherwise a letter is wrong.
// viem's getAddress alone would write the wrong address down as if it were right.
function typedAddress(v, what) {
  const a = String(v ?? '').trim();
  if (!isAddress(a, { strict: false })) throw new Error(`The ${what} must be an address (0x followed by 40 hex characters).`);
  if (!isAddress(a)) throw new Error(`The ${what} ${a} has a typing error: its capital and small letters do not fit. Copy it again from the source.`);
  return getAddress(a);
}

// a delay in whole seconds: an empty field is no delay of zero
function delayOf(v) {
  const s = String(v ?? '').trim();
  if (!/^[1-9]\d{0,9}$/.test(s)) throw new Error('The delay must be a whole number of seconds above 0.');
  return BigInt(s);
}

function checkAction(a) {
  const target = typedAddress(a.target, 'target');
  const data = a.data && a.data !== '' ? String(a.data) : '0x';
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) throw new Error('The call data must be hex (0x...).');
  if (typeof a.value === 'string' && !a.value.trim()) throw new Error('Enter the amount.'); // BigInt('') is 0
  const value = BigInt(a.value ?? 0);
  if (value < 0n) throw new Error('The amount cannot be negative.');
  return { target, value, data: data.toLowerCase() };
}

// chainId (optional, on every call below): the wallet signs the call for this chain only.
export function scheduleTx({ timelock, action, predecessor = zeroHash, salt, delay = GOVERNANCE_DELAY_SECONDS, chainId }) {
  const a = checkAction(action);
  if (!salt) throw new Error('A salt is required (use saltOf("<proposal title and date>")).');
  return withChain({
    to: typedAddress(timelock, 'timelock'),
    value: 0n,
    data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'schedule', args: [a.target, a.value, a.data, predecessor, salt, delayOf(delay)] }),
    id: operationId({ ...a, predecessor, salt }),
  }, chainId);
}
// The coins an action sends come from the balance of the timelock. attachValue: true sends them along with the execute call
// instead, for a timelock that holds none.
export function executeTx({ timelock, action, predecessor = zeroHash, salt, attachValue = false, chainId }) {
  const a = checkAction(action);
  return withChain({ to: typedAddress(timelock, 'timelock'), value: attachValue ? a.value : 0n, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'execute', args: [a.target, a.value, a.data, predecessor, salt] }) }, chainId);
}
export function cancelTx({ timelock, id, chainId }) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(id))) throw new Error('The operation id is 0x followed by 64 hex characters.');
  return withChain({ to: typedAddress(timelock, 'timelock'), value: 0n, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'cancel', args: [id] }) }, chainId);
}

export const actions = {
  sendNative: ({ to, amount }) => ({ target: typedAddress(to, 'recipient'), value: amountUnits(amount, 18), data: '0x' }),
  sendToken: ({ token, to, amount, decimals }) => ({ target: typedAddress(token, 'token'), value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [typedAddress(to, 'recipient'), amountUnits(amount, decimals)] }) }),
  pause: ({ contract }) => ({ target: typedAddress(contract, 'contract'), value: 0n, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'pause' }) }),
  unpause: ({ contract }) => ({ target: typedAddress(contract, 'contract'), value: 0n, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'unpause' }) }),
  setGuardian: ({ contract, guardian }) => ({ target: typedAddress(contract, 'contract'), value: 0n, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'setGuardian', args: [typedAddress(guardian, 'guardian')] }) }),
  vaultWithdraw: ({ vault, to, amount }) => ({ target: typedAddress(vault, 'fee vault'), value: 0n, data: encodeFunctionData({ abi: VAULT_ABI, functionName: 'withdraw', args: [typedAddress(to, 'recipient'), amountUnits(amount, 18)] }) }),
  updateDelay: ({ timelock, seconds }) => ({ target: typedAddress(timelock, 'timelock'), value: 0n, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'updateDelay', args: [delayOf(seconds)] }) }),
  grantRole: ({ timelock, role, account }) => ({ target: typedAddress(timelock, 'timelock'), value: 0n, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'grantRole', args: [ROLES[role] || role, typedAddress(account, 'account')] }) }),
  revokeRole: ({ timelock, role, account }) => ({ target: typedAddress(timelock, 'timelock'), value: 0n, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'revokeRole', args: [ROLES[role] || role, typedAddress(account, 'account')] }) }),
  call: ({ target, value = 0n, data }) => checkAction({ target, value, data }),
};

const fmtDelay = (s) => {
  const n = Number(s);
  if (n % 86400 === 0) return `${n / 86400} day${n === 86400 ? '' : 's'}`;
  if (n % 3600 === 0) return `${n / 3600} hours`;
  return `${n} seconds`;
};

/**
 * What a call does, in one sentence, and the facts under it: kind, text, to, sent (coins that travel with it, or null), fn (the
 * first four bytes of the data, or null), bytes. tokens: { address: { symbol, decimals, listed } }; a token that is not marked
 * as listed is named with its address, because anyone can give a token any name.
 */
export function describeAction({ target, value = 0n, data = '0x' }, { symbol = 'OYS', tokens = {}, names = {} } = {}) {
  const t = getAddress(target);
  const name = names[t.toLowerCase()] || t;
  const v = BigInt(value);
  const sent = v > 0n ? `${formatUnits(v, 18)} ${symbol}` : null;
  const facts = { to: t, sent, fn: data && data.length >= 10 ? data.slice(0, 10).toLowerCase() : null, bytes: data ? (data.length - 2) / 2 : 0, warn: null };
  if (!data || data === '0x') return { ...facts, kind: 'send', text: `Send ${formatUnits(v, 18)} ${symbol} to ${name}` };
  const d = sentenceOf({ t, name, data, tokens, names, symbol });
  // a call this page knows may carry coins too: they are part of what runs
  return { ...facts, kind: d.kind, text: sent ? `${d.text}, together with ${sent} sent to ${name}` : d.text, warn: d.warn || null };
}
function sentenceOf({ t, name, data, tokens, names, symbol }) {
  if (VAULTS.has(t.toLowerCase())) {
    try {
      const d = decodeFunctionData({ abi: VAULT_ABI, data });
      const a = d.args || [];
      const who = (x) => names[x.toLowerCase()] || x;
      if (d.functionName === 'withdraw') return { kind: 'send', text: `Withdraw ${formatUnits(a[1], 18)} ${symbol} from the fee vault to ${who(a[0])}` };
      if (d.functionName === 'withdrawAll') return { kind: 'send', text: `Withdraw everything (all ${symbol}) from the fee vault to ${who(a[0])}`, warn: 'This empties the fee vault.' };
      if (d.functionName === 'withdrawToken') {
        const tok = tokens[a[0].toLowerCase()];
        return { kind: 'token', text: `Withdraw ${tok ? `${formatUnits(a[2], tok.decimals)} ${tok.symbol}${tok.listed ? '' : ` (token ${a[0]}, not on the OysBio list)`}` : `${a[2]} units of token ${a[0]}`} from the fee vault to ${who(a[1])}` };
      }
      if (d.functionName === 'transferOwnership') return { kind: 'call', text: `Name ${who(a[0])} as the next owner of the fee vault`, warn: `Once ${who(a[0])} accepts, it can take everything out of the fee vault.` };
      if (d.functionName === 'acceptOwnership') return { kind: 'call', text: 'Take over the ownership of the fee vault' };
    } catch {}
  }
  for (const abi of [PAUSABLE_ABI, TIMELOCK_ABI, ERC20]) {
    let d;
    try {
      d = decodeFunctionData({ abi, data });
    } catch {
      continue;
    }
    const a = d.args || [];
    switch (d.functionName) {
      case 'pause': return { kind: 'pause', text: `Pause ${name}` };
      case 'unpause': return { kind: 'pause', text: `Unpause ${name}` };
      case 'setGuardian': return { kind: 'pause', text: `Set the guardian of ${name} to ${names[a[0].toLowerCase()] || a[0]}` };
      case 'transferAdmin': return { kind: 'pause', text: `Hand the admin role of ${name} to ${names[a[0].toLowerCase()] || a[0]}` };
      case 'updateDelay': return { kind: 'timelock', text: `Change the timelock delay to ${fmtDelay(a[0])}, on ${name}`, warn: a[0] < BigInt(GOVERNANCE_DELAY_SECONDS) ? `With a delay under ${fmtDelay(GOVERNANCE_DELAY_SECONDS)} there is less time to notice and cancel a wrong operation.` : null };
      case 'grantRole': return { kind: 'timelock', text: `Grant ${ROLE_NAME[a[0]] || a[0]} on ${name} to ${names[a[1].toLowerCase()] || a[1]}`, warn: a[1].toLowerCase() === t.toLowerCase() ? null : `${names[a[1].toLowerCase()] || a[1]} keeps this right until it is revoked.` };
      case 'revokeRole': return { kind: 'timelock', text: `Revoke ${ROLE_NAME[a[0]] || a[0]} on ${name} from ${names[a[1].toLowerCase()] || a[1]}` };
      case 'cancel': return { kind: 'timelock', text: `Cancel operation ${a[0]}` };
      case 'transfer': {
        const tok = tokens[t.toLowerCase()];
        return { kind: 'token', text: tok ? `Send ${formatUnits(a[1], tok.decimals)} ${tok.symbol}${tok.listed ? '' : ` (token ${t}, not on the OysBio list)`} to ${names[a[0].toLowerCase()] || a[0]}` : `Token transfer of ${a[1]} units to ${a[0]} (token ${t})` };
      }
      case 'approve': case 'increaseAllowance': case 'transferFrom': case 'setApprovalForAll':
        return approvalSentence({ fn: d.functionName, args: a, token: t, tok: tokens[t.toLowerCase()], label: (x) => names[String(x).toLowerCase()] || x });
      default:
        break;
    }
  }
  return { kind: 'call', text: `Contract call to ${name} (${(data.length - 2) / 2} bytes of data)`, warn: UNREAD_CALL };
}

const warnings = (list) => [...new Set(list.filter(Boolean))].join(' ') || null;
const callsText = (says) => says.length === 1 ? says[0].text : says.map((x, i) => `${i + 1}. ${x.text}`).join('; ');

/** What a queued operation does, or null when its calls do not give its id. op: { id, calls, predecessor, salt } */
export function describeOperation(op, opts = {}) {
  try {
    const calls = op.calls, base = { predecessor: op.predecessor, salt: op.salt };
    const ids = [batchOperationId({ targets: calls.map((c) => c.target), values: calls.map((c) => c.value), payloads: calls.map((c) => c.data), ...base })];
    if (calls.length === 1) ids.push(operationId({ ...calls[0], ...base }));
    if (!ids.includes(String(op.id).toLowerCase())) return null;
    return callsText(calls.slice(0, 3).map((c) => describeAction(c, opts))) + (calls.length > 3 ? `; and ${calls.length - 3} more` : '');
  } catch {
    return null;
  }
}

/**
 * What a call of a timelock does: { text, warn }, or null for a call that is not one of these. d: decodeTimelockTx(...);
 * operations: the queued ones, for the words of a cancel.
 */
export function describeTimelock(d, { label = 'the timelock', operations = [], ...opts } = {}) {
  if (!d) return null;
  if (d.kind === 'cancel') {
    const op = operations.find((o) => String(o.id).toLowerCase() === d.id.toLowerCase() && (o.status === 'queued' || o.status === 'ready'));
    const what = op ? describeOperation(op, opts) : null;
    return { text: `Cancel queued operation ${d.id} in ${label}${what ? `: ${what}` : ''}`, warn: what ? null : 'This page does not find this operation among the queued ones. Compare its whole number before you sign.' };
  }
  if (!d.action && !d.calls) return null;
  const says = (d.action ? [d.action] : d.calls).map((c) => describeAction(c, opts));
  const after = d.predecessor && d.predecessor !== zeroHash ? `It can run only after operation ${d.predecessor} has run.` : null;
  if (d.delay === undefined) return { text: `Run ${d.action ? '' : `${says.length} queued calls `}in ${label}: ${callsText(says)}`, warn: warnings([...says.map((x) => x.warn), after]) };
  return {
    text: `Queue ${d.kind === 'schedule' ? '' : `${says.length} calls `}in ${label} (${Number(d.delay) / 3600} h): ${callsText(says)}`,
    warn: warnings([...says.map((x) => x.warn), after]),
  };
}

export function decodeTimelockTx({ to, data }, timelock) {
  if (!timelock || !to || String(to).toLowerCase() !== String(timelock).toLowerCase() || !data || data === '0x') return null;
  let d;
  try {
    d = decodeFunctionData({ abi: TIMELOCK_ABI, data });
  } catch {
    return null;
  }
  const a = d.args;
  if (d.functionName === 'schedule') {
    const action = { target: a[0], value: a[1], data: a[2] };
    return { kind: 'schedule', action, predecessor: a[3], salt: a[4], delay: a[5], id: operationId({ ...action, predecessor: a[3], salt: a[4] }) };
  }
  if (d.functionName === 'scheduleBatch') {
    const calls = a[0].map((target, i) => ({ target, value: a[1][i], data: a[2][i] }));
    return { kind: 'scheduleBatch', calls, predecessor: a[3], salt: a[4], delay: a[5], id: batchOperationId({ targets: a[0], values: a[1], payloads: a[2], predecessor: a[3], salt: a[4] }) };
  }
  if (d.functionName === 'cancel') return { kind: 'cancel', id: a[0] };
  if (d.functionName === 'execute') {
    const action = { target: a[0], value: a[1], data: a[2] };
    return { kind: 'execute', action, id: operationId({ ...action, predecessor: a[3], salt: a[4] }) };
  }
  if (d.functionName === 'executeBatch') {
    const calls = a[0].map((target, i) => ({ target, value: a[1][i], data: a[2][i] }));
    return { kind: 'executeBatch', calls, id: batchOperationId({ targets: a[0], values: a[1], payloads: a[2], predecessor: a[3], salt: a[4] }) };
  }
  return { kind: d.functionName };
}

export function operationStatus({ timestamp, now, cancelled = false }) {
  const ts = BigInt(timestamp || 0);
  if (cancelled) return 'cancelled';
  if (ts === 0n) return 'unset';
  if (ts === 1n) return 'executed';
  return BigInt(now) >= ts ? 'ready' : 'queued';
}

export function timeLeft(seconds) {
  let s = Math.max(0, Math.floor(Number(seconds)));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}

export function governanceErrorName(e) {
  for (let x = e; x; x = x.cause) {
    if (x.data && typeof x.data === 'object' && x.data.errorName) return x.data.errorName;
    const raw = typeof x.data === 'string' ? x.data : typeof x.raw === 'string' ? x.raw : null;
    if (raw && /^0x[0-9a-fA-F]{8}/.test(raw)) {
      try {
        return decodeErrorResult({ abi: [...TIMELOCK_ABI, ...PAUSABLE_ABI], data: raw }).errorName;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function explainGovernanceError(e) {
  const m = (governanceErrorName(e) || '') + ' ' + String((e && (e.shortMessage || e.message)) || e);
  if (/TimelockInsufficientDelay/.test(m)) return 'The delay is shorter than the timelock minimum (48 hours).';
  if (/TimelockUnexpectedOperationState/.test(m)) return 'The operation is not in the right state (not queued yet, still waiting, already executed or cancelled).';
  if (/TimelockUnexecutedPredecessor/.test(m)) return 'An earlier operation this one depends on has not run yet.';
  if (/TimelockUnauthorizedCaller/.test(m)) return 'Only the timelock itself can do this: queue it as a proposal.';
  if (/AccessControlUnauthorizedAccount/.test(m)) return 'This account does not have the role for this action.';
  if (/EnforcedPause/.test(m)) return 'The contract is paused.';
  if (/NotAdmin/.test(m)) return 'Only the admin (the governance timelock) can do this.';
  if (/NotGuardian/.test(m)) return 'Only the guardian or the admin can pause.';
  return null;
}

export { zeroHash, zeroAddress };
