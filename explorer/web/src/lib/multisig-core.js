import {
  parseAbi, encodeFunctionData, decodeFunctionData, getAddress, isAddress, keccak256, encodePacked, concat, pad, toHex,
  getContractAddress, hashTypedData, recoverTypedDataAddress, formatUnits, parseUnits, zeroAddress,
} from 'viem';

export const SAFE_VERSION = '1.4.1';
export const SENTINEL = '0x0000000000000000000000000000000000000001';
export const MAX_OWNERS = 20;

export const SAFE_ABI = parseAbi([
  'function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function VERSION() view returns (string)',
  'function isOwner(address owner) view returns (bool)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool success)',
  'function addOwnerWithThreshold(address owner, uint256 _threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 _threshold)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 _threshold)',
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'event ExecutionFailure(bytes32 indexed txHash, uint256 payment)',
  'event SafeMultiSigTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures, bytes additionalInfo)',
  'event SafeReceived(address indexed sender, uint256 value)',
]);
export const FACTORY_ABI = parseAbi([
  'function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
  'function proxyCreationCode() pure returns (bytes)',
  'event ProxyCreation(address indexed proxy, address singleton)',
]);
export const ERC20_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
]);

const SAFE_TX_TYPES = {
  SafeTx: [
    { type: 'address', name: 'to' },
    { type: 'uint256', name: 'value' },
    { type: 'bytes', name: 'data' },
    { type: 'uint8', name: 'operation' },
    { type: 'uint256', name: 'safeTxGas' },
    { type: 'uint256', name: 'baseGas' },
    { type: 'uint256', name: 'gasPrice' },
    { type: 'address', name: 'gasToken' },
    { type: 'address', name: 'refundReceiver' },
    { type: 'uint256', name: 'nonce' },
  ],
};

export function checkOwners(owners, threshold) {
  const errors = [];
  const list = [];
  const seen = new Set();
  for (const raw of owners) {
    const a = String(raw || '').trim();
    if (!a) continue;
    if (!isAddress(a, { strict: false })) {
      errors.push(`"${a}" is not an address.`);
      continue;
    }
    const lc = a.toLowerCase();
    if (lc === zeroAddress || lc === SENTINEL) errors.push(`${a} cannot be an owner.`);
    else if (seen.has(lc)) errors.push(`${getAddress(a)} is listed twice.`);
    else {
      seen.add(lc);
      list.push(getAddress(a));
    }
  }
  if (!list.length) errors.push('Add at least one owner.');
  if (list.length > MAX_OWNERS) errors.push(`At most ${MAX_OWNERS} owners.`);
  const t = Number(threshold);
  if (!Number.isInteger(t) || t < 1 || t > list.length) errors.push(`The threshold must be between 1 and ${Math.max(1, list.length)}.`);
  return { owners: list, threshold: t, errors };
}

export function setupData({ owners, threshold, fallbackHandler }) {
  return encodeFunctionData({
    abi: SAFE_ABI, functionName: 'setup',
    args: [owners.map((o) => getAddress(o)), BigInt(threshold), zeroAddress, '0x', getAddress(fallbackHandler), zeroAddress, 0n, zeroAddress],
  });
}

export function createSafeCall({ factory, singleton, fallbackHandler, owners, threshold, saltNonce }) {
  const initializer = setupData({ owners, threshold, fallbackHandler });
  return {
    to: getAddress(factory),
    data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createProxyWithNonce', args: [getAddress(singleton), initializer, BigInt(saltNonce)] }),
    initializer,
  };
}

export function predictSafeAddress({ factory, singleton, initializer, saltNonce, proxyCreationCode }) {
  const salt = keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer), BigInt(saltNonce)]));
  const bytecode = concat([proxyCreationCode, pad(getAddress(singleton), { size: 32 })]);
  return getContractAddress({ opcode: 'CREATE2', from: getAddress(factory), salt, bytecode });
}

// A number from a request body: a bigint, a safe integer, or a decimal / 0x hex string of at most 78 digits. BigInt() on a
// string of millions of digits blocks the server for seconds (audit 3 Dec 2026, E2).
function big(v, what) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(v)) return BigInt(v);
  throw new Error(`Bad ${what}.`);
}

export function normalizeTx(tx) {
  const to = String(tx.to || '');
  if (!isAddress(to, { strict: false })) throw new Error('Enter the recipient address (0x followed by 40 hex characters).');
  const data = tx.data && tx.data !== '' ? String(tx.data) : '0x';
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) throw new Error('The call data must be hex (0x...).');
  if (data.length > 2 + 2 * 65536) throw new Error('The call data is larger than 64 KB.');
  const value = big(tx.value ?? 0, 'amount');
  if (value < 0n) throw new Error('The amount cannot be negative.');
  const operation = Number(tx.operation ?? 0);
  if (operation !== 0) throw new Error('Only plain calls are supported (no delegatecall).');
  const nonce = big(tx.nonce, 'nonce');
  if (nonce < 0n) throw new Error('Bad nonce.');
  for (const k of ['safeTxGas', 'baseGas', 'gasPrice']) if (big(tx[k] ?? 0, k) !== 0n) throw new Error(`${k} must be 0 (gas refunds are not used).`);
  for (const k of ['gasToken', 'refundReceiver']) if (String(tx[k] ?? zeroAddress).toLowerCase() !== zeroAddress) throw new Error(`${k} must be the zero address.`);
  return { to: getAddress(to), value, data: data.toLowerCase(), operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce };
}

export function safeTxTypedData({ chainId, safe, tx }) {
  return { domain: { chainId: Number(chainId), verifyingContract: getAddress(safe) }, types: SAFE_TX_TYPES, primaryType: 'SafeTx', message: normalizeTx(tx) };
}
export const safeTxHash = (args) => hashTypedData(safeTxTypedData(args));

export function typedDataJson(td) {
  return JSON.stringify(
    { ...td, types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...td.types } },
    (_, v) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

export function normalizeSignature(sig) {
  const s = String(sig || '');
  if (!/^0x[0-9a-fA-F]{130}$/.test(s)) throw new Error('The wallet returned a malformed signature.');
  let v = parseInt(s.slice(130), 16);
  if (v < 27) v += 27;
  if (v !== 27 && v !== 28) throw new Error('Unsupported signature type.');
  return (s.slice(0, 130) + v.toString(16)).toLowerCase();
}
export async function signerOf({ chainId, safe, tx, signature }) {
  return getAddress(await recoverTypedDataAddress({ ...safeTxTypedData({ chainId, safe, tx }), signature: normalizeSignature(signature) }));
}

export function packSignatures(sigs, { executor, threshold } = {}) {
  const map = new Map(sigs.map((s) => [getAddress(s.owner).toLowerCase(), normalizeSignature(s.signature)]));
  if (executor && !map.has(executor.toLowerCase()) && (!threshold || map.size < threshold)) {
    map.set(executor.toLowerCase(), pad(getAddress(executor), { size: 32 }) + '0'.repeat(64) + '01');
  }
  const owners = [...map.keys()].sort();
  const used = threshold ? owners.slice(0, Math.max(threshold, 0)) : owners;
  return { signatures: '0x' + used.map((o) => map.get(o).slice(2)).join(''), owners: used };
}

export function execCall({ safe, tx, signatures }) {
  const t = normalizeTx(tx);
  return {
    to: getAddress(safe),
    data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'execTransaction', args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, signatures] }),
  };
}

export function prevOwner(owners, owner) {
  const i = owners.findIndex((o) => o.toLowerCase() === owner.toLowerCase());
  if (i < 0) throw new Error(`${owner} is not an owner of this Safe.`);
  return i === 0 ? SENTINEL : getAddress(owners[i - 1]);
}
export const templates = {
  sendNative: ({ to, amount }) => ({ to, value: parseUnits(String(amount), 18), data: '0x' }),
  sendToken: ({ token, to, amount, decimals }) => ({ to: token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [getAddress(to), parseUnits(String(amount), decimals)] }) }),
  addOwner: ({ safe, owner, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [getAddress(owner), BigInt(threshold)] }) }),
  removeOwner: ({ safe, owners, owner, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'removeOwner', args: [prevOwner(owners, owner), getAddress(owner), BigInt(threshold)] }) }),
  replaceOwner: ({ safe, owners, oldOwner, newOwner }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'swapOwner', args: [prevOwner(owners, oldOwner), getAddress(oldOwner), getAddress(newOwner)] }) }),
  changeThreshold: ({ safe, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'changeThreshold', args: [BigInt(threshold)] }) }),
};

export function describeTx({ safe, tx, symbol = 'OYS', tokens = {} }) {
  const t = normalizeTx(tx);
  const self = t.to.toLowerCase() === String(safe).toLowerCase();
  if (t.data === '0x') return { kind: 'send', text: `Send ${formatUnits(t.value, 18)} ${symbol} to ${t.to}` };
  try {
    if (self) {
      const d = decodeFunctionData({ abi: SAFE_ABI, data: t.data });
      const a = d.args;
      if (d.functionName === 'addOwnerWithThreshold') return { kind: 'owners', text: `Add owner ${a[0]}, threshold ${a[1]}` };
      if (d.functionName === 'removeOwner') return { kind: 'owners', text: `Remove owner ${a[1]}, threshold ${a[2]}` };
      if (d.functionName === 'swapOwner') return { kind: 'owners', text: `Replace owner ${a[1]} with ${a[2]}` };
      if (d.functionName === 'changeThreshold') return { kind: 'owners', text: `Change threshold to ${a[0]}` };
    }
    const d = decodeFunctionData({ abi: ERC20_ABI, data: t.data });
    if (d.functionName === 'transfer') {
      const tok = tokens[t.to.toLowerCase()];
      return { kind: 'token', text: tok ? `Send ${formatUnits(d.args[1], tok.decimals)} ${tok.symbol} to ${d.args[0]}` : `Token transfer of ${d.args[1]} units to ${d.args[0]} (token ${t.to})` };
    }
  } catch {
  }
  return { kind: 'call', text: `Contract call to ${t.to}${t.value ? ` with ${formatUnits(t.value, 18)} ${symbol}` : ''} (${(t.data.length - 2) / 2} bytes of data)` };
}

const GS = {
  GS000: 'Could not finish the initialization.', GS001: 'The threshold must be set first.', GS010: 'Not enough gas to run the transaction.',
  GS011: 'Could not pay the gas costs with ether.', GS012: 'Could not pay the gas costs with the token.', GS013: 'The transaction itself failed (the call reverted).',
  GS020: 'Not enough signatures.', GS021: 'Bad signature data pointer.', GS022: 'Bad signature data pointer.', GS023: 'Bad signature data length.',
  GS024: 'A contract signature is invalid.', GS025: 'An owner has not approved this transaction.', GS026: 'A signer is not an owner, or the signatures are not sorted.',
  GS030: 'Only owners can approve a hash.', GS031: 'Only the Safe itself can call this.',
  GS200: 'The Safe is already set up.', GS201: 'The threshold cannot be higher than the number of owners.', GS202: 'The threshold must be at least 1.',
  GS203: 'Invalid owner address.', GS204: 'This address is already an owner.', GS205: 'Invalid previous owner.',
};
export function explainSafeError(e) {
  const m = String((e && (e.shortMessage || e.message)) || e).match(/GS\d{3}/);
  return m ? `${GS[m[0]] || 'The Safe refused the transaction.'} (${m[0]})` : null;
}

export const hex = (n) => toHex(n);
