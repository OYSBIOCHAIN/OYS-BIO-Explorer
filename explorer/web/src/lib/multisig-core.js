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
  // an owner whose ECDSA signature the Safe cannot check approves on chain instead
  'function approveHash(bytes32 hashToApprove)',
  'function approvedHashes(address owner, bytes32 hash) view returns (uint256)',
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'event ExecutionFailure(bytes32 indexed txHash, uint256 payment)',
  'event SafeMultiSigTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures, bytes additionalInfo)',
  'event SafeReceived(address indexed sender, uint256 value)',
  'event ApproveHash(bytes32 indexed approvedHash, address indexed owner)',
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
  'function approve(address spender, uint256 amount) returns (bool)',
  'function increaseAllowance(address spender, uint256 addedValue) returns (bool)',
  'function transferFrom(address from, address to, uint256 amount) returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
]);

// An amount typed by a person, in whole coins or tokens: a decimal string ("12.5"), a whole number, or a bigint of whole coins. A
// JavaScript number with decimals is refused (0.1 + 0.2 is 0.30000000000000004), and so is an amount with more decimals than the
// token has.
export function amountUnits(amount, decimals) {
  const d = typeof decimals === 'string' && /^\d{1,2}$/.test(decimals) ? Number(decimals) : decimals;
  if (!Number.isInteger(d) || d < 0 || d > 77) throw new Error('decimals must be a whole number from 0 to 77 (read decimals() of the token).');
  let s;
  if (typeof amount === 'bigint') s = amount.toString();
  else if (typeof amount === 'number') {
    if (!Number.isSafeInteger(amount)) throw new Error('Give the amount as a string such as "12.5": a JavaScript number with decimals is not exact.');
    s = String(amount);
  } else s = String(amount ?? '').trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) throw new Error('The amount must be a number like 12.5 (a dot as the decimal point, no thousands separator).');
  if ((s.split('.')[1] || '').replace(/0+$/, '').length > d) throw new Error(`The amount has more than ${d} decimals.`);
  return parseUnits(s, d);
}

// A call for one chain only: a wallet signs it with this chain id, so a node of another chain refuses it. Without a chain id the
// call is returned as it is.
export function withChain(call, chainId) {
  if (chainId == null) return call;
  const id = Number(chainId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Bad chain id.');
  return { ...call, chainId: id };
}

const UNLIMITED = 1n << 255n;
// Approvals hand coins or NFTs over for later, without another signature: the signer must see that. Returns { kind, text, warn }
// or null. tok: { symbol, decimals, listed } of the token, when known.
export function approvalSentence({ fn, args, token, tok, label = (a) => a }) {
  const amt = (x) => (tok ? `${formatUnits(x, tok.decimals)} ${tok.symbol}${tok.listed ? '' : ` (token ${token}, not on the OysBio list)`}` : `${x} units (or NFT #${x}) of token ${token}`);
  const what = tok ? tok.symbol : `token ${token}`;
  if (fn === 'approve' || fn === 'increaseAllowance') {
    const [spender, x] = [label(args[0]), args[1]];
    if (fn === 'approve' && x === 0n) return { kind: 'approval', text: `Remove the allowance of ${spender} for ${what}`, warn: null };
    if (x >= UNLIMITED) return { kind: 'approval', text: `Allow ${spender} to take an unlimited amount of ${what}`, warn: `Unlimited approval: ${spender} can take every ${what} held here, now and later, without any further signature.` };
    return { kind: 'approval', text: `Allow ${spender} to take ${fn === 'increaseAllowance' ? '' : 'up to '}${amt(x)}${fn === 'increaseAllowance' ? ' more' : ''}`, warn: `After this, ${spender} can take these tokens without any further signature.` };
  }
  if (fn === 'setApprovalForAll') {
    const op = label(args[0]);
    if (!args[1]) return { kind: 'approval', text: `Withdraw the approval of ${op} for every NFT of ${token}`, warn: null };
    return { kind: 'approval', text: `Allow ${op} to move every NFT of collection ${token}`, warn: `${op} can take every NFT of ${token} held here, now and later, without any further signature.` };
  }
  if (fn === 'transferFrom') return { kind: 'token', text: `Move ${amt(args[2])} from ${label(args[0])} to ${label(args[1])}`, warn: null };
  return null;
}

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
    // capital and small letters that do not fit: a typing error, and a Safe with an owner nobody holds
    if (!isAddress(a)) {
      errors.push(`${a} has a typing error: its capital and small letters do not fit. Copy it again from the source.`);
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

export function createSafeCall({ factory, singleton, fallbackHandler, owners, threshold, saltNonce, chainId }) {
  const initializer = setupData({ owners, threshold, fallbackHandler });
  return withChain({
    to: getAddress(factory),
    data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createProxyWithNonce', args: [getAddress(singleton), initializer, BigInt(saltNonce)] }),
    initializer,
  }, chainId);
}

export function predictSafeAddress({ factory, singleton, initializer, saltNonce, proxyCreationCode }) {
  const salt = keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer), BigInt(saltNonce)]));
  const bytecode = concat([proxyCreationCode, pad(getAddress(singleton), { size: 32 })]);
  return getContractAddress({ opcode: 'CREATE2', from: getAddress(factory), salt, bytecode });
}

// A number from a request body: a bigint, a safe integer, or a decimal / 0x hex string of at most 78 digits. BigInt() on a string
// of millions of digits blocks the server for seconds.
function big(v, what) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(v)) return BigInt(v);
  throw new Error(`Bad ${what}.`);
}

// An address somebody typed or pasted. One with capital and small letters carries a checksum in them: a wrong one is a typing
// error, and what is sent there is lost.
export function typedAddress(v, what = 'address') {
  const a = String(v ?? '').trim();
  if (!isAddress(a, { strict: false })) throw new Error(`Enter the ${what} (0x followed by 40 hex characters).`);
  if (!isAddress(a)) throw new Error(`The ${what} ${a} has a typing error: its capital and small letters do not fit. Copy it again from the source.`);
  return getAddress(a);
}

export function normalizeTx(tx) {
  const to = typedAddress(tx.to, 'recipient address');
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
  return { to, value, data: data.toLowerCase(), operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce };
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

// The Safe's "approved" signature (v = 1) of an owner: valid when that owner sends execTransaction or approved the hash
// on chain with approveHash (hybrid accounts, docs/hybrid-pq-accounts.md 8.11).
export const approvedSignature = (owner) => pad(getAddress(owner), { size: 32 }).toLowerCase() + '0'.repeat(64) + '01';

// sigs: [{ owner, signature, kind?, usable? }]. usable false (an ECDSA signature of an owner who is now a hybrid account)
// is left out; kind 'approved' (approveHash on chain) is packed as the v = 1 form built here from the owner.
export function packSignatures(sigs, { executor, threshold } = {}) {
  const map = new Map(sigs.filter((s) => s.usable !== false).map((s) => [getAddress(s.owner).toLowerCase(), s.kind === 'approved' ? approvedSignature(s.owner) : normalizeSignature(s.signature)]));
  if (executor && !map.has(executor.toLowerCase()) && (!threshold || map.size < threshold)) {
    map.set(executor.toLowerCase(), approvedSignature(executor));
  }
  const owners = [...map.keys()].sort();
  const used = threshold ? owners.slice(0, Math.max(threshold, 0)) : owners;
  return { signatures: '0x' + used.map((o) => map.get(o).slice(2)).join(''), owners: used };
}

export function execCall({ safe, tx, signatures, chainId }) {
  const t = normalizeTx(tx);
  return withChain({
    to: getAddress(safe),
    data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'execTransaction', args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, signatures] }),
  }, chainId);
}

export function prevOwner(owners, owner) {
  const i = owners.findIndex((o) => o.toLowerCase() === owner.toLowerCase());
  if (i < 0) throw new Error(`${owner} is not an owner of this Safe.`);
  return i === 0 ? SENTINEL : getAddress(owners[i - 1]);
}
export const templates = {
  sendNative: ({ to, amount }) => ({ to: typedAddress(to, 'recipient address'), value: amountUnits(amount, 18), data: '0x' }),
  sendToken: ({ token, to, amount, decimals }) => ({ to: typedAddress(token, 'token address'), value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [typedAddress(to, 'recipient address'), amountUnits(amount, decimals)] }) }),
  addOwner: ({ safe, owner, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [typedAddress(owner, 'new owner'), BigInt(threshold)] }) }),
  removeOwner: ({ safe, owners, owner, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'removeOwner', args: [prevOwner(owners, owner), getAddress(owner), BigInt(threshold)] }) }),
  replaceOwner: ({ safe, owners, oldOwner, newOwner }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'swapOwner', args: [prevOwner(owners, oldOwner), getAddress(oldOwner), typedAddress(newOwner, 'new owner')] }) }),
  changeThreshold: ({ safe, threshold }) => ({ to: safe, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'changeThreshold', args: [BigInt(threshold)] }) }),
};

// Several owners replaced one after the other, from a link such as ?replace=<old>-<new>,<old>-<new> (at most 5): one plain
// swapOwner transaction for each, in nonce order. The owner that stands later in the list goes first, so every call names the
// right previous owner. An old address that is no owner any more is left out (that part is done). Throws on anything else.
export function replacements({ safe, owners, query, nonce }) {
  const list = owners.map((o) => getAddress(o));
  const pairs = String(query || '').split(',').filter(Boolean).map((p) => p.split('-'));
  if (!pairs.length) return [];
  if (pairs.length > 5 || pairs.some((p) => p.length !== 2)) throw new Error('This link does not name the owners in the right way.');
  const typed = pairs.map(([o, n]) => [typedAddress(o, 'old owner'), typedAddress(n, 'new owner')]);
  if (new Set(typed.flat()).size !== typed.length * 2) throw new Error('This link names an address twice.');
  if (typed.some(([, n]) => [zeroAddress, SENTINEL, String(safe).toLowerCase()].includes(n.toLowerCase()))) throw new Error('This link names an address that cannot be an owner.');
  const open = typed.filter(([o]) => list.includes(o));
  for (const [, n] of open) if (list.includes(n)) throw new Error(`${n} is already an owner of this Safe.`);
  open.sort((x, y) => list.indexOf(y[0]) - list.indexOf(x[0]));
  return open.map(([oldOwner, newOwner], k) => {
    const tx = normalizeTx({ ...templates.replaceOwner({ safe, owners: list, oldOwner, newOwner }), nonce: BigInt(nonce) + BigInt(k) });
    list[list.indexOf(oldOwner)] = newOwner;
    return { oldOwner, newOwner, tx };
  });
}

/** The warning for a call no page can put into words. */
export const UNREAD_CALL = 'This page cannot read this call. Sign only if you know exactly what it does.';

// Calls of a Safe to itself that hand over control of it. Signers must not meet them as "a contract call".
const SELF_CALLS = {
  '0x610b5925': ['enableModule', 'It lets another contract take everything out of this Safe without any signature.'],
  '0xe009cfde': ['disableModule', 'It removes a module of this Safe.'],
  '0xe19a9dd9': ['setGuard', 'It lets another contract check, and block, every transaction of this Safe.'],
  '0xe068df37': ['setModuleGuard', 'It lets another contract check, and block, the modules of this Safe.'],
  '0xf08a0323': ['setFallbackHandler', 'It changes the contract that answers for this Safe.'],
};

/**
 * What a transaction does, in one sentence, and the facts under it: kind, text, to, sent (coins that travel with it, or null),
 * fn (the first four bytes of the data, or null), bytes, warn (a sentence to show in red, or null).
 * tokens: { address: { symbol, decimals, listed } }; a token that is not marked as listed is named with its address, because
 * anyone can give a token any name.
 */
export function describeTx({ safe, tx, symbol = 'OYS', tokens = {} }) {
  const t = normalizeTx(tx);
  const sent = t.value > 0n ? `${formatUnits(t.value, 18)} ${symbol}` : null;
  const facts = { to: t.to, sent, fn: t.data.length >= 10 ? t.data.slice(0, 10) : null, bytes: (t.data.length - 2) / 2, warn: null };
  if (t.data === '0x') return { ...facts, kind: 'send', text: `Send ${formatUnits(t.value, 18)} ${symbol} to ${t.to}` };
  const self = t.to.toLowerCase() === String(safe).toLowerCase();
  const d = sentenceOf({ t, self, tokens });
  const warn = self && d.kind !== 'owners' ? `This transaction changes the Safe itself. ${(SELF_CALLS[facts.fn] || ['', 'This page does not know what it does.'])[1]} Sign only if you know exactly why it is needed.` : d.warn || null;
  // a call this page knows may carry coins too: they are part of what is signed
  return { ...facts, kind: d.kind, text: sent ? `${d.text}, together with ${sent} sent to ${t.to}` : d.text, warn };
}
function sentenceOf({ t, self, tokens }) {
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
      return { kind: 'token', text: tok ? `Send ${formatUnits(d.args[1], tok.decimals)} ${tok.symbol}${tok.listed ? '' : ` (token ${t.to}, not on the OysBio list)`} to ${d.args[0]}` : `Token transfer of ${d.args[1]} units to ${d.args[0]} (token ${t.to})` };
    }
    const ap = approvalSentence({ fn: d.functionName, args: d.args, token: t.to, tok: tokens[t.to.toLowerCase()] });
    if (ap) return ap;
  } catch {
  }
  const own = self && SELF_CALLS[t.data.slice(0, 10)];
  return { kind: 'call', text: `${own ? `Call ${own[0]} of the Safe itself` : `Contract call to ${t.to}`} (${(t.data.length - 2) / 2} bytes of data)`, warn: UNREAD_CALL };
}

/** The empty transaction that takes the place of another one with the same nonce. */
export const isRejection = (tx, safe) => !!tx && String(tx.to).toLowerCase() === String(safe).toLowerCase() && (!tx.data || tx.data === '0x') && /^0*$/.test(String(tx.value || 0));

/** A call of the Safe to itself that changes its owners or its threshold, and nothing else in it. */
export function isOwnerChange(tx, safe) {
  if (String(tx.to).toLowerCase() !== String(safe).toLowerCase() || BigInt(tx.value || 0) !== 0n) return false;
  try {
    const d = decodeFunctionData({ abi: SAFE_ABI, data: tx.data });
    return ['addOwnerWithThreshold', 'removeOwner', 'swapOwner', 'changeThreshold'].includes(d.functionName)
      && encodeFunctionData({ abi: SAFE_ABI, functionName: d.functionName, args: d.args }).toLowerCase() === String(tx.data).toLowerCase();
  } catch {
    return false;
  }
}

/** null when a waiting transaction is what its hash and its nonce say, computed here; otherwise the sentence to show instead. */
export function rowMismatch({ chainId, safe, p }) {
  try {
    if (safeTxHash({ chainId, safe, tx: p.tx }).toLowerCase() === String(p.safeTxHash).toLowerCase() && BigInt(p.tx.nonce) === BigInt(p.nonce)) return null;
  } catch {
  }
  return 'The server named a hash that does not belong to this transaction. It cannot be signed or executed here.';
}

/**
 * The waiting transactions that can run one after the other from `nonce` on: { list, choose }. A signed rejection goes before what
 * it rejects. choose: the nonce where two others are signed, or one that cannot be trusted waits; an owner decides there.
 */
export function readyInOrder({ queue, nonce, safe, sound = () => true }) {
  const list = [];
  for (let n = nonce; ; n++) {
    const ready = (queue || []).filter((x) => x.nonce === n && x.confirmations >= x.threshold);
    if (!ready.length) return { list, choose: null };
    const p = ready.find((x) => sound(x) && isRejection(x.tx, safe)) || (ready.length === 1 && sound(ready[0]) ? ready[0] : null);
    if (!p) return { list, choose: n };
    list.push(p);
  }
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

// a file of the waiting transactions of one Safe with their signatures, kept by the owners in case the explorer loses its
// database. Loading it back keeps only transactions of that Safe and chain whose Safe hash matches their content; the server then
// checks every signature against the Safe on chain.
export const QUEUE_FILE_KIND = 'oysbio-safe-queue/1';
export function queueExport({ chainId, safe, queue }) {
  return {
    kind: QUEUE_FILE_KIND, chainId: Number(chainId), safe: String(safe).toLowerCase(),
    proposals: (queue || []).map((p) => ({ safeTxHash: p.safeTxHash, nonce: p.nonce, tx: p.tx, note: p.note || '', signatures: (p.signatures || []).filter((x) => x.kind !== 'approved' && x.usable !== false).map((x) => x.signature) })),
  };
}
export function queueImportList(file, { chainId, safe, hashOf }) {
  if (!file || file.kind !== QUEUE_FILE_KIND) throw new Error('That is not a saved Safe queue.');
  if (Number(file.chainId) !== Number(chainId)) throw new Error('That file is for another network.');
  if (String(file.safe || '').toLowerCase() !== String(safe).toLowerCase()) throw new Error('That file is for another Safe.');
  const out = [];
  for (const p of (Array.isArray(file.proposals) ? file.proposals : []).slice(0, 100)) {
    let t;
    try { t = normalizeTx(p.tx); } catch { continue; }
    const h = String(hashOf({ chainId: Number(chainId), safe: String(safe).toLowerCase(), tx: t })).toLowerCase();
    if (h !== String(p.safeTxHash || '').toLowerCase()) continue;
    const sigs = (Array.isArray(p.signatures) ? p.signatures : []).filter((x) => typeof x === 'string' && /^0x[0-9a-fA-F]{130}$/.test(x)).slice(0, 20);
    if (sigs.length) out.push({ safeTxHash: h, tx: { to: t.to, value: t.value.toString(), data: t.data, operation: 0, nonce: t.nonce.toString() }, note: String(p.note || '').slice(0, 200), signatures: sigs });
  }
  return out;
}
