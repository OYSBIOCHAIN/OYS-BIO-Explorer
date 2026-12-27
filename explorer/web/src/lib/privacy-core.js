// OysBio private transactions: the maths shared by the explorer page, the explorer server and the
// test scripts. No network access and no proving in this file: it only derives keys, hashes,
// Merkle proofs, call data and disclosure reports. Hashes and tree rules are those of the vendored
// Privacy Pools circuits and contracts (privacy/vendor/privacy-pools-core).
import { poseidon1 } from 'poseidon-lite/poseidon1';
import { poseidon2 } from 'poseidon-lite/poseidon2';
import { poseidon3 } from 'poseidon-lite/poseidon3';
import { keccak256, sha256, encodeAbiParameters, decodeAbiParameters, decodeEventLog, parseAbi, getAddress, concatHex, hexToBytes, bytesToHex, toHex, isAddress } from 'viem';

export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const NATIVE_ASSET = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
export const MAX_TREE_DEPTH = 32;
export const BPS = 10000n;
export const REPORT_FORMAT = 'oysbio-privacy-report/1';
export const ASP_FORMAT = 'oysbio-association-set/1';

export const ENTRYPOINT_ABI = parseAbi([
  'struct Withdrawal { address processooor; bytes data; }',
  'struct WithdrawProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[8] pubSignals; }',
  'function deposit(uint256 _precommitment) payable returns (uint256 _commitment)',
  // a pool of a token (PrivacyPoolComplex): the Entrypoint pulls _value from the caller (approve it first)
  'function deposit(address _asset, uint256 _value, uint256 _precommitment) returns (uint256 _commitment)',
  'function relay(Withdrawal _withdrawal, WithdrawProof _proof, uint256 _scope)',
  'function updateRoot(uint256 _root, string _ipfsCID) returns (uint256 _index)',
  'function latestRoot() view returns (uint256 _root)',
  'function rootByIndex(uint256 _index) view returns (uint256 _root)',
  'function associationSets(uint256 _index) view returns (uint256 _root, string _ipfsCID, uint256 _timestamp)',
  'function assetConfig(address _asset) view returns (address _pool, uint256 _minimumDepositAmount, uint256 _vettingFeeBPS, uint256 _maxRelayFeeBPS)',
  'function scopeToPool(uint256 _scope) view returns (address _pool)',
  'function usedPrecommitments(uint256 _precommitment) view returns (bool _used)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function grantRole(bytes32 role, address account)',
  'function renounceRole(bytes32 role, address callerConfirmation)',
  'function initialize(address _owner, address _postman)',
  'function registerPool(address _asset, address _pool, uint256 _minimumDepositAmount, uint256 _vettingFeeBPS, uint256 _maxRelayFeeBPS)',
  'function updatePoolConfiguration(address _asset, uint256 _minimumDepositAmount, uint256 _vettingFeeBPS, uint256 _maxRelayFeeBPS)',
  'function windDownPool(address _pool)',
  'function withdrawFees(address _asset, address _recipient)',
  'event RootUpdated(uint256 _root, string _ipfsCID, uint256 _timestamp)',
  'event Deposited(address indexed _depositor, address indexed _pool, uint256 _commitment, uint256 _amount)',
  'event WithdrawalRelayed(address indexed _relayer, address indexed _recipient, address indexed _asset, uint256 _amount, uint256 _feeAmount)',
  'event PoolRegistered(address _pool, address _asset, uint256 _scope)',
  'error InvalidWithdrawalAmount()',
  'error PoolNotFound()',
  'error PoolIsDead()',
  'error MinimumDepositAmount()',
  'error RelayFeeGreaterThanMax()',
  'error InvalidProcessooor()',
  'error InvalidPoolState()',
  'error InvalidIPFSCIDLength()',
  'error EmptyRoot()',
  'error NativeAssetTransferFailed()',
  'error ZeroAddress()',
  'error NoRootsAvailable()',
  'error PrecommitmentAlreadyUsed()',
  'error InvalidProof()',
  'error ContextMismatch()',
  'error InvalidTreeDepth()',
  'error UnknownStateRoot()',
  'error IncorrectASPRoot()',
  'error NullifierAlreadySpent()',
  'error MaxTreeDepthReached()',
  'error InvalidDepositValue()',
  'error FailedToSendNativeAsset()',
  'error LeafAlreadyExists()',
]);

export const POOL_ABI = parseAbi([
  'struct Withdrawal { address processooor; bytes data; }',
  'struct WithdrawProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[8] pubSignals; }',
  'struct RagequitProof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[4] pubSignals; }',
  'function withdraw(Withdrawal _withdrawal, WithdrawProof _proof)',
  'function ragequit(RagequitProof _proof)',
  'function SCOPE() view returns (uint256)',
  'function ASSET() view returns (address)',
  'function ENTRYPOINT() view returns (address)',
  'function WITHDRAWAL_VERIFIER() view returns (address)',
  'function RAGEQUIT_VERIFIER() view returns (address)',
  'function ROOT_HISTORY_SIZE() view returns (uint32)',
  'function MAX_TREE_DEPTH() view returns (uint32)',
  'function currentRoot() view returns (uint256)',
  'function currentRootIndex() view returns (uint32)',
  'function currentTreeDepth() view returns (uint256)',
  'function currentTreeSize() view returns (uint256)',
  'function roots(uint256) view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function dead() view returns (bool)',
  'function nullifierHashes(uint256) view returns (bool)',
  'function depositors(uint256) view returns (address)',
  'event Deposited(address indexed _depositor, uint256 _commitment, uint256 _label, uint256 _value, uint256 _precommitmentHash)',
  'event Withdrawn(address indexed _processooor, uint256 _value, uint256 _spentNullifier, uint256 _newCommitment)',
  'event Ragequit(address indexed _ragequitter, uint256 _commitment, uint256 _label, uint256 _value)',
  'event LeafInserted(uint256 _index, uint256 _leaf, uint256 _root)',
  'event PoolDied()',
  'error InvalidProof()',
  'error InvalidCommitment()',
  'error InvalidProcessooor()',
  'error InvalidTreeDepth()',
  'error InvalidDepositValue()',
  'error ContextMismatch()',
  'error UnknownStateRoot()',
  'error IncorrectASPRoot()',
  'error OnlyOriginalDepositor()',
  'error OnlyEntrypoint()',
  'error PoolIsDead()',
  'error NullifierAlreadySpent()',
  'error MaxTreeDepthReached()',
  'error InsufficientValue()',
  'error FailedToSendNativeAsset()',
  'error LeafAlreadyExists()',
]);

export const SCREEN_ABI = parseAbi([
  'function ADMIN() view returns (address)',
  'function guardian() view returns (address)',
  'function revision() view returns (uint256)',
  'function labelFlag(uint256) view returns (bytes32)',
  'function depositorFlag(address) view returns (bytes32)',
  'function isFlagged(uint256 _label, address _depositor) view returns (bool)',
  'function flagged(uint256[] _labels, address[] _depositors) view returns (bool[])',
  'function flagLabel(uint256 _label, bytes32 _ref)',
  'function flagDepositor(address _depositor, bytes32 _ref)',
  'function clearLabel(uint256 _label)',
  'function clearDepositor(address _depositor)',
  'function setGuardian(address _guardian)',
  'event LabelFlagged(uint256 indexed _label, bytes32 indexed _ref, address indexed _by)',
  'event LabelCleared(uint256 indexed _label, bytes32 indexed _ref, address indexed _by)',
  'event DepositorFlagged(address indexed _depositor, bytes32 indexed _ref, address indexed _by)',
  'event DepositorCleared(address indexed _depositor, bytes32 indexed _ref, address indexed _by)',
  'event GuardianChanged(address indexed _previous, address indexed _guardian)',
  'error NotAllowed()',
  'error NotFlagged()',
  'error EmptyReference()',
  'error ZeroAddress()',
  'error LengthMismatch()',
]);

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v));
const inField = (v, name) => {
  const x = big(v);
  if (x < 0n || x >= FIELD) throw new Error(`${name} is outside the proof field`);
  return x;
};

export const hash1 = (a) => poseidon1([big(a)]);
export const hash2 = (a, b) => poseidon2([big(a), big(b)]);
export const hash3 = (a, b, c) => poseidon3([big(a), big(b), big(c)]);

export const nullifierHash = (nullifier) => hash1(nullifier);
export const precommitmentOf = (nullifier, secret) => hash2(nullifier, secret);
export const commitmentOf = (value, label, precommitment) => hash3(value, label, precommitment);

// The message a wallet signs to unlock its private balance. The signature never leaves the browser:
// the keys derived from it can spend the private balance.
export function keyRequest(chainId, entrypoint) {
  return {
    domain: { name: 'OysBio Private Transactions', version: '1', chainId: Number(chainId) },
    types: { PrivateBalance: [{ name: 'action', type: 'string' }, { name: 'entrypoint', type: 'address' }, { name: 'warning', type: 'string' }] },
    primaryType: 'PrivateBalance',
    message: {
      action: 'Unlock my private balance',
      entrypoint: getAddress(entrypoint),
      warning: 'Sign this only on the official OysBio explorer. Whoever holds this signature can spend your private balance.',
    },
  };
}

// Seed from a 65-byte ECDSA signature: only r and s are used, with s folded to its low form, so the
// seed does not depend on how a wallet encodes v or which of the two valid s values it returns.
export function seedFromSignature(signature) {
  const b = hexToBytes(signature);
  if (b.length !== 65) throw new Error('Expected a 65-byte signature from the wallet.');
  const r = BigInt(bytesToHex(b.slice(0, 32)));
  let s = BigInt(bytesToHex(b.slice(32, 64)));
  if (r === 0n || s === 0n || r >= SECP256K1_N || s >= SECP256K1_N) throw new Error('The wallet returned a malformed signature.');
  if (s > SECP256K1_N / 2n) s = SECP256K1_N - s;
  return keccak256(concatHex([toHex(r, { size: 32 }), toHex(s, { size: 32 })]));
}

// A fresh recovery key from the browser's random source. Balances of wallets other than OysBio Wallet start from one (OYS-101):
// no signature leads to it, so a copied site gains nothing by asking for a signature.
export function newSeed(random = (b) => globalThis.crypto.getRandomValues(b)) {
  const b = new Uint8Array(32);
  random(b);
  if (b.every((x) => x === 0)) throw new Error('This browser gave no random numbers. Use another browser.');
  return bytesToHex(b);
}

// Where the keys of a new private balance come from. OysBio Wallet signs the key request for the official page only, so its
// signature may be the key; any other wallet signs it for every site that asks, so there the key is a random recovery key.
export const keySource = (kind) => (kind && kind.oysbio === true ? 'wallet' : 'recovery');

export function isSeed(seed) {
  return typeof seed === 'string' && /^0x[0-9a-fA-F]{64}$/.test(seed);
}

export function masterKeys(seed) {
  if (!isSeed(seed)) throw new Error('The recovery key must be 0x followed by 64 hex characters.');
  const part = (tag) => BigInt(keccak256(concatHex([seed, tag]))) % FIELD;
  const keys = { masterNullifier: hash1(part('0x01')), masterSecret: hash1(part('0x02')) };
  keys.fingerprint = keccak256(toHex(hash2(keys.masterNullifier, keys.masterSecret), { size: 32 })).slice(0, 18);
  return keys;
}

export function depositSecrets(keys, scope, index) {
  return { nullifier: hash3(keys.masterNullifier, scope, index), secret: hash3(keys.masterSecret, scope, index) };
}

export function withdrawalSecrets(keys, label, index) {
  return { nullifier: hash3(keys.masterNullifier, label, index), secret: hash3(keys.masterSecret, label, index) };
}

// Lean incremental Merkle tree: a node with two children is their Poseidon hash, a node with one
// child equals that child. Same rules as InternalLeanIMT.sol and the LeanIMTInclusionProof circuit.
export class LeanTree {
  constructor(leaves = []) {
    this.levels = [[]];
    this.index = new Map();
    for (const l of leaves) this.insert(l);
  }

  get size() {
    return this.levels[0].length;
  }

  get depth() {
    return this.levels.length - 1;
  }

  get root() {
    return this.size ? this.levels[this.depth][0] : 0n;
  }

  has(leaf) {
    return this.index.has(big(leaf));
  }

  indexOf(leaf) {
    const i = this.index.get(big(leaf));
    return i === undefined ? -1 : i;
  }

  insert(value) {
    const leaf = inField(value, 'leaf');
    if (leaf === 0n) throw new Error('a leaf cannot be zero');
    if (this.index.has(leaf)) throw new Error('leaf already in the tree');
    let i = this.size;
    if (2 ** this.depth < i + 1) this.levels.push([]);
    this.index.set(leaf, i);
    let node = leaf;
    for (let level = 0; level < this.depth; level++) {
      this.levels[level][i] = node;
      if (i & 1) node = hash2(this.levels[level][i - 1], node);
      i >>= 1;
    }
    this.levels[this.depth] = [node];
    return this.root;
  }

  // Levels where the node has no sibling are skipped, as in the circuit: the index is the path over
  // the remaining levels and the sibling list is padded with zeros to the circuit depth.
  proof(leafIndex) {
    if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= this.size) throw new Error('no such leaf');
    const siblings = [];
    const path = [];
    let i = leafIndex;
    for (let level = 0; level < this.depth; level++) {
      const sibling = this.levels[level][i ^ 1];
      if (sibling !== undefined) {
        path.push(i & 1);
        siblings.push(sibling);
      }
      i >>= 1;
    }
    let index = 0;
    for (let k = path.length - 1; k >= 0; k--) index = index * 2 + path[k];
    while (siblings.length < MAX_TREE_DEPTH) siblings.push(0n);
    return { root: this.root, leaf: this.levels[0][leafIndex], index, siblings, depth: this.depth };
  }
}

export function rootFromProof(leaf, index, siblings) {
  let node = big(leaf);
  let i = index;
  for (const s of siblings) {
    if (big(s) === 0n) continue;
    node = i & 1 ? hash2(s, node) : hash2(node, s);
    i >>= 1;
  }
  return node;
}

const WITHDRAWAL_TUPLE = [{ type: 'tuple', components: [{ name: 'processooor', type: 'address' }, { name: 'data', type: 'bytes' }] }, { type: 'uint256' }];
const RELAY_TUPLE = [{ type: 'tuple', components: [{ name: 'recipient', type: 'address' }, { name: 'feeRecipient', type: 'address' }, { name: 'relayFeeBPS', type: 'uint256' }] }];

export function relayData({ recipient, feeRecipient, relayFeeBPS }) {
  return encodeAbiParameters(RELAY_TUPLE, [{ recipient: getAddress(recipient), feeRecipient: getAddress(feeRecipient), relayFeeBPS: big(relayFeeBPS) }]);
}

export function decodeRelayData(data) {
  const [d] = decodeAbiParameters(RELAY_TUPLE, data);
  return { recipient: d.recipient, feeRecipient: d.feeRecipient, relayFeeBPS: d.relayFeeBPS };
}

// keccak256(abi.encode(withdrawal, scope)) mod field: binds a proof to who may process it and to
// the recipient, fee recipient and fee inside withdrawal.data.
export function contextOf(withdrawal, scope) {
  return BigInt(keccak256(encodeAbiParameters(WITHDRAWAL_TUPLE, [{ processooor: getAddress(withdrawal.processooor), data: withdrawal.data }, big(scope)]))) % FIELD;
}

export function afterFee(amount, feeBPS) {
  const a = big(amount);
  return a - (a * big(feeBPS)) / BPS;
}

export function withdrawInputs({ commitment, withdrawnValue, stateProof, aspProof, context, next }) {
  const value = big(commitment.value);
  const w = big(withdrawnValue);
  if (w <= 0n || w > value) throw new Error('The amount must be above zero and at most the private balance of this deposit.');
  if (big(next.nullifier) === big(commitment.nullifier)) throw new Error('The new commitment must use a new nullifier.');
  return {
    withdrawnValue: w, stateRoot: stateProof.root, stateTreeDepth: BigInt(stateProof.depth), ASPRoot: aspProof.root, ASPTreeDepth: BigInt(aspProof.depth), context: big(context),
    label: big(commitment.label), existingValue: value, existingNullifier: big(commitment.nullifier), existingSecret: big(commitment.secret),
    newNullifier: big(next.nullifier), newSecret: big(next.secret),
    stateSiblings: stateProof.siblings, stateIndex: BigInt(stateProof.index), ASPSiblings: aspProof.siblings, ASPIndex: BigInt(aspProof.index),
  };
}

export function ragequitInputs(commitment) {
  return { value: big(commitment.value), label: big(commitment.label), nullifier: big(commitment.nullifier), secret: big(commitment.secret) };
}

// snarkjs proof -> the argument order of the Solidity Groth16 verifier.
export function packProof(proof, publicSignals) {
  return {
    pA: [big(proof.pi_a[0]), big(proof.pi_a[1])],
    pB: [[big(proof.pi_b[0][1]), big(proof.pi_b[0][0])], [big(proof.pi_b[1][1]), big(proof.pi_b[1][0])]],
    pC: [big(proof.pi_c[0]), big(proof.pi_c[1])],
    pubSignals: publicSignals.map(big),
  };
}

// The reverse of packProof, for checking a proof off-chain with snarkjs.
export function unpackProof(p) {
  const s = (x) => big(x).toString();
  return {
    proof: {
      pi_a: [s(p.pA[0]), s(p.pA[1]), '1'],
      pi_b: [[s(p.pB[0][1]), s(p.pB[0][0])], [s(p.pB[1][1]), s(p.pB[1][0])], ['1', '0']],
      pi_c: [s(p.pC[0]), s(p.pC[1]), '1'],
      protocol: 'groth16', curve: 'bn128',
    },
    publicSignals: p.pubSignals.map(s),
  };
}

export const WITHDRAW_SIGNALS = ['newCommitmentHash', 'existingNullifierHash', 'withdrawnValue', 'stateRoot', 'stateTreeDepth', 'ASPRoot', 'ASPTreeDepth', 'context'];
export const RAGEQUIT_SIGNALS = ['commitmentHash', 'nullifierHash', 'value', 'label'];

export function proofToJson(p) {
  const s = (x) => (Array.isArray(x) ? x.map(s) : big(x).toString());
  return { pA: s(p.pA), pB: s(p.pB), pC: s(p.pC), pubSignals: s(p.pubSignals) };
}

export function proofFromJson(j, signals) {
  const n = (x, name) => {
    if (typeof x !== 'string' || !/^\d{1,78}$/.test(x)) throw new Error(`${name} must be a decimal number`);
    return BigInt(x);
  };
  const pair = (x, name) => {
    if (!Array.isArray(x) || x.length !== 2) throw new Error(`${name} must have two entries`);
    return x;
  };
  if (!j || typeof j !== 'object') throw new Error('proof is missing');
  if (!Array.isArray(j.pubSignals) || j.pubSignals.length !== signals) throw new Error(`proof must carry ${signals} public signals`);
  return {
    pA: pair(j.pA, 'pA').map((x) => n(x, 'pA')),
    pB: pair(j.pB, 'pB').map((row) => pair(row, 'pB').map((x) => n(x, 'pB'))),
    pC: pair(j.pC, 'pC').map((x) => n(x, 'pC')),
    pubSignals: j.pubSignals.map((x) => n(x, 'public signal')),
  };
}

// Finds the deposits made with these keys among the public pool events and follows each one through
// its withdrawals. Events: { deposits: [{label, commitment, value, precommitment, depositor, ...}],
// withdrawals: [{spentNullifier, newCommitment, value, ...}], ragequits: [{commitment, label, value, ...}] }.
export function scanAccount({ keys, scope, events, gap = 20, maxDeposits = 5000, maxSkip = 20 }) {
  const byPre = new Map(events.deposits.map((d) => [big(d.precommitment), d]));
  const byNullifier = new Map(events.withdrawals.map((w) => [big(w.spentNullifier), w]));
  const quitBy = new Map(events.ragequits.map((r) => [big(r.commitment), r]));
  const notes = [];
  let misses = 0;
  let nextDepositIndex = 0;
  for (let i = 0; i < maxDeposits && misses < gap; i++) {
    const { nullifier, secret } = depositSecrets(keys, scope, BigInt(i));
    const pre = precommitmentOf(nullifier, secret);
    const d = byPre.get(pre);
    if (!d) {
      misses++;
      continue;
    }
    misses = 0;
    nextDepositIndex = i + 1;
    const label = big(d.label);
    const note = { depositIndex: i, label, depositor: d.depositor, deposited: big(d.value), deposit: d, precommitment: pre, history: [], status: 'active', problem: null };
    let cur = { value: big(d.value), label, nullifier, secret, commitment: big(d.commitment) };
    if (commitmentOf(cur.value, label, pre) !== cur.commitment) note.problem = 'The deposit event does not match these keys.';
    let j = 0;
    for (;;) {
      const quit = quitBy.get(cur.commitment);
      if (quit) {
        note.status = 'returned';
        note.ragequit = quit;
        note.history.push({ type: 'ragequit', event: quit, spent: { value: cur.value, nullifier: cur.nullifier, secret: cur.secret, commitment: cur.commitment } });
        cur = { ...cur, value: 0n };
        break;
      }
      const w = byNullifier.get(nullifierHash(cur.nullifier));
      if (!w) break;
      const left = cur.value - big(w.value);
      let found = null;
      for (let k = j; k < j + maxSkip; k++) {
        const s = withdrawalSecrets(keys, label, BigInt(k));
        if (commitmentOf(left, label, precommitmentOf(s.nullifier, s.secret)) === big(w.newCommitment)) {
          found = { k, ...s };
          break;
        }
      }
      note.history.push({ type: 'withdrawal', event: w, spent: { value: cur.value, nullifier: cur.nullifier, secret: cur.secret, commitment: cur.commitment } });
      if (!found) {
        note.status = 'unknown';
        note.problem = 'A withdrawal of this deposit created a commitment these keys cannot open.';
        cur = { value: left, label, nullifier: null, secret: null, commitment: big(w.newCommitment) };
        break;
      }
      cur = { value: left, label, nullifier: found.nullifier, secret: found.secret, commitment: big(w.newCommitment) };
      j = found.k + 1;
    }
    note.current = cur;
    note.nextWithdrawIndex = j;
    if (note.status === 'active' && cur.value === 0n) note.status = 'empty';
    notes.push(note);
  }
  return { notes, nextDepositIndex };
}

const hex32 = (v) => toHex(big(v), { size: 32 });

// Raw eth_getLogs results of the pool and the Entrypoint -> the public history every reader works
// from. Field elements travel as 32-byte hex, amounts as decimal strings.
export function decodeLogs({ poolLogs = [], entrypointLogs = [] }) {
  const order = (a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex));
  const at = (l) => ({ block: Number(BigInt(l.blockNumber)), tx: l.transactionHash, logIndex: Number(BigInt(l.logIndex)) });
  const decode = (abi, l) => {
    try {
      return decodeEventLog({ abi, data: l.data, topics: l.topics });
    } catch {
      return null;
    }
  };
  const relayed = new Map();
  const roots = [];
  for (const l of [...entrypointLogs].sort(order)) {
    const e = decode(ENTRYPOINT_ABI, l);
    if (!e) continue;
    if (e.eventName === 'WithdrawalRelayed') {
      const list = relayed.get(l.transactionHash) || [];
      list.push({ relayer: e.args._relayer.toLowerCase(), recipient: e.args._recipient.toLowerCase(), amount: e.args._amount, fee: e.args._feeAmount });
      relayed.set(l.transactionHash, list);
    } else if (e.eventName === 'RootUpdated') {
      roots.push({ root: hex32(e.args._root), cid: e.args._ipfsCID, timestamp: Number(e.args._timestamp), ...at(l) });
    }
  }
  const out = { deposits: [], withdrawals: [], ragequits: [], leaves: [], roots, dead: false };
  for (const l of [...poolLogs].sort(order)) {
    const e = decode(POOL_ABI, l);
    if (!e) continue;
    const a = e.args;
    if (e.eventName === 'Deposited') {
      out.deposits.push({ depositor: a._depositor.toLowerCase(), commitment: hex32(a._commitment), label: hex32(a._label), value: a._value.toString(), precommitment: hex32(a._precommitmentHash), ...at(l) });
    } else if (e.eventName === 'Withdrawn') {
      const list = relayed.get(l.transactionHash) || [];
      const r = list.find((x) => x.amount === a._value && !x.used);
      if (r) r.used = true;
      out.withdrawals.push({
        processooor: a._processooor.toLowerCase(), value: a._value.toString(), spentNullifier: hex32(a._spentNullifier), newCommitment: hex32(a._newCommitment),
        recipient: r ? r.recipient : a._processooor.toLowerCase(), relayer: r ? r.relayer : null, fee: r ? r.fee.toString() : '0', relayed: !!r, ...at(l),
      });
    } else if (e.eventName === 'Ragequit') {
      out.ragequits.push({ ragequitter: a._ragequitter.toLowerCase(), commitment: hex32(a._commitment), label: hex32(a._label), value: a._value.toString(), ...at(l) });
    } else if (e.eventName === 'LeafInserted') {
      const i = Number(a._index) - 1;
      out.leaves[i] = hex32(a._leaf);
      out.stateRoot = hex32(a._root);
    } else if (e.eventName === 'PoolDied') {
      out.dead = true;
    }
  }
  return out;
}

// What a user hands to an auditor. For each of their deposits it opens the commitments that are
// already spent, which links the deposit to every withdrawal made from it. The commitment that
// still holds a balance stays closed; instead `tailProofs` (label -> commitment proof as JSON)
// can carry a zero-knowledge proof of its amount and its nullifier hash, so the auditor can see
// that nothing was left out. Nothing in a report can move funds: every opened nullifier is spent,
// and a commitment proof is only accepted by the pool from the original depositor, who is paid back.
export function buildReport({ chainId, entrypoint, pool, scope, notes, tailProofs = new Map(), createdAt = new Date().toISOString(), owner = null }) {
  return {
    format: REPORT_FORMAT,
    chainId: Number(chainId), entrypoint: getAddress(entrypoint), pool: getAddress(pool), scope: hex32(scope), createdAt,
    owner: owner && isAddress(owner) ? getAddress(owner) : null,
    deposits: notes.filter((n) => !n.problem || n.history.length).map((n) => {
      const open = n.status === 'active' || n.status === 'empty';
      return {
        label: hex32(n.label), depositor: n.depositor, value: n.deposited.toString(), commitment: hex32(n.deposit.commitment), precommitment: hex32(n.precommitment),
        tx: n.deposit.tx, block: n.deposit.block,
        steps: n.history.map((h) => ({
          type: h.type, tx: h.event.tx, block: h.event.block,
          value: big(h.event.value).toString(),
          opened: { value: h.spent.value.toString(), nullifier: hex32(h.spent.nullifier), secret: hex32(h.spent.secret) },
        })),
        remaining: { value: n.current.value.toString(), commitment: n.status === 'returned' ? null : hex32(n.current.commitment), proof: (open && tailProofs.get(hex32(n.label))) || null },
        status: n.status,
      };
    }),
  };
}

// Checks a disclosure report against the public pool events. Returns the links it proves:
// deposit -> each withdrawal (with the recipient taken from the chain, not from the report).
// For the balance that is still in the pool it returns `tail`: when the report carries a commitment
// proof, `tail.proof` must still be verified with the commitment verification key by the caller
// (tailProofsToCheck), and `tail.spentBy` shows a later withdrawal the report did not mention.
export function verifyReport(report, events) {
  const errors = [];
  const links = [];
  if (!report || report.format !== REPORT_FORMAT) return { ok: false, errors: ['This is not an OysBio private transaction report.'], links };
  const depositBy = new Map(events.deposits.map((d) => [big(d.label), d]));
  const withdrawalBy = new Map(events.withdrawals.map((w) => [big(w.spentNullifier), w]));
  const quitBy = new Map(events.ragequits.map((r) => [big(r.commitment), r]));
  const seen = new Set();
  for (const [i, d] of (report.deposits || []).entries()) {
    const at = `deposit ${i + 1}`;
    try {
      const label = big(d.label);
      if (seen.has(label)) throw new Error('listed twice');
      seen.add(label);
      const ev = depositBy.get(label);
      if (!ev) throw new Error('no such deposit in the pool');
      if (big(ev.commitment) !== big(d.commitment) || big(ev.value) !== big(d.value) || big(ev.precommitment) !== big(d.precommitment)) throw new Error('the deposit differs from the one on the chain');
      let commitment = big(ev.commitment);
      let value = big(ev.value);
      const proven = { label: hex32(label), depositor: ev.depositor, value: value.toString(), tx: ev.tx, block: ev.block, withdrawals: [], returned: null, tail: null };
      for (const [k, s] of (d.steps || []).entries()) {
        const where = `step ${k + 1}`;
        if (proven.returned) throw new Error(`${where}: nothing can follow a return`);
        const nullifier = big(s.opened.nullifier);
        const secret = big(s.opened.secret);
        if (big(s.opened.value) !== value) throw new Error(`${where}: the opened value does not continue the previous step`);
        if (commitmentOf(value, label, precommitmentOf(nullifier, secret)) !== commitment) throw new Error(`${where}: the opened secrets do not match the commitment`);
        if (s.type === 'ragequit') {
          const q = quitBy.get(commitment);
          if (!q) throw new Error(`${where}: no return of this commitment on the chain`);
          proven.returned = { tx: q.tx, block: q.block, to: q.ragequitter, value: big(q.value).toString() };
          value = 0n;
          continue;
        }
        const w = withdrawalBy.get(nullifierHash(nullifier));
        if (!w) throw new Error(`${where}: no withdrawal spends this commitment on the chain`);
        if (big(w.value) > value) throw new Error(`${where}: the withdrawal is larger than the commitment`);
        proven.withdrawals.push({ tx: w.tx, block: w.block, value: big(w.value).toString(), recipient: w.recipient || null, relayer: w.relayer || null, fee: w.fee != null ? big(w.fee).toString() : null, processor: w.processooor });
        value -= big(w.value);
        commitment = big(w.newCommitment);
      }
      proven.remaining = value.toString();
      if (!proven.returned) {
        const r = d.remaining || {};
        if (r.commitment != null && big(r.commitment) !== commitment) throw new Error('the remaining commitment differs from the chain');
        const tail = { commitment: hex32(commitment), value: value.toString(), proof: null, nullifierHash: null, spentBy: null, returnedBy: null };
        const q = quitBy.get(commitment);
        if (q) tail.returnedBy = { tx: q.tx, block: q.block, to: q.ragequitter, value: big(q.value).toString() };
        if (r.proof) {
          const p = proofFromJson(r.proof, RAGEQUIT_SIGNALS.length);
          const [pc, pn, pv, pl] = p.pubSignals;
          if (pc !== commitment || pv !== value || pl !== label) throw new Error('the proof of the remaining balance is about a different commitment');
          tail.proof = r.proof;
          tail.nullifierHash = hex32(pn);
          const later = withdrawalBy.get(pn);
          if (later) tail.spentBy = { tx: later.tx, block: later.block, value: big(later.value).toString(), recipient: later.recipient || null };
        }
        proven.tail = tail;
      }
      links.push(proven);
    } catch (e) {
      errors.push(`${at}: ${e.message}`);
    }
  }
  const tailProofsToCheck = links.filter((l) => l.tail && l.tail.proof).map((l) => ({ label: l.label, proof: l.tail.proof }));
  const unproven = links.filter((l) => l.tail && !l.tail.proof).length;
  const stale = links.filter((l) => l.tail && (l.tail.spentBy || l.tail.returnedBy)).length;
  return { ok: errors.length === 0 && links.length > 0, errors, links, tailProofsToCheck, unproven, stale };
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
// CIDv1 (raw, sha2-256, base32) of a byte string: the content identifier stored on-chain with each
// association-set root, so anyone can check the published list is the one the root was built from.
export function cidOf(bytes) {
  const digest = hexToBytes(sha256(bytes));
  const raw = new Uint8Array(4 + digest.length);
  raw.set([0x01, 0x55, 0x12, 0x20]);
  raw.set(digest, 4);
  let out = 'b';
  let bits = 0;
  let acc = 0;
  for (const byte of raw) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return out;
}

export function associationSet({ chainId, pool, scope, cutoffBlock, createdAt, labels, policy }) {
  const list = labels.map(big);
  const tree = new LeanTree(list);
  const body = JSON.stringify({ format: ASP_FORMAT, chainId: Number(chainId), pool: getAddress(pool), scope: hex32(scope), cutoffBlock: Number(cutoffBlock), createdAt, policy, root: hex32(tree.root), labels: list.map(hex32) });
  return { root: tree.root, depth: tree.depth, size: tree.size, body, cid: cidOf(new TextEncoder().encode(body)) };
}

export function parseAssociationSet(body) {
  const j = typeof body === 'string' ? JSON.parse(body) : body;
  if (!j || j.format !== ASP_FORMAT || !Array.isArray(j.labels)) throw new Error('not an OysBio association set');
  const tree = new LeanTree(j.labels.map(big));
  if (hex32(tree.root) !== String(j.root).toLowerCase()) throw new Error('the association set does not hash to its stated root');
  return { ...j, tree };
}
