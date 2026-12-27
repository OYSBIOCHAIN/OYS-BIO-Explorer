// OysBio Names: the client rules of contracts/src/OysBioNames.sol (docs/oysbio-names.md). One file, copied unchanged to
// explorer/web/src/lib/names.js and wallet/src/core/names.js (contracts/test/names.test.mjs checks that the copies are equal).
//   - a name (optional for every wallet; a wallet works the same without one): 5 to 10 characters of a-z and 0-9 only (no
//     hyphen or other sign since contract 1.3.0). The name alone is the alias, for example "yourname";
//     A name may not start with "0x", so it can never be mistaken for the start of an address;
//   - its skeleton (look-alike form): 0->o, 1->l, i->l, 5->s, 8->b, w->vv, then the pairs rn->m, vv->w, cl->d
//     (left to right, after the single letters, so c1 and ci also become d); the contract refuses a name whose
//     skeleton is held by another name, and any name whose skeleton starts with a reserved word or contains the brand.
//   - registering: a proof of work of nameDifficulty(name) bits (more for short names), a commitment (commit) and its reveal
//     at least COMMIT_BLOCKS blocks later, so nobody who sees the registration waiting can take the name first; renewing
//     needs a new proof of work (round = the current expiry), no commitment (contract 1.2.0).
//   - contract 1.3.0: every name is an ERC-721 token (token id = nameTokenId(name)) that can be transferred or sold; the
//     first name of an address is free, each further name costs the contract's `fee` (1,000 OYS), sent with register.
//   - contract 1.4.0: a bought (further) name is paid once and never expires (expiry NAME_PERMANENT, isPermanentExpiry);
//     there is no paid renewal. A free name lasts a period and renews free, one free renewal per address per period
//     (freeRenewalFrom), whichever free name the address holds.
//   - contract 1.5.0: a transfer never sets the receiver's primary name (it picks one with setPrimary); registering is free
//     while the address has no primary name that is registered or in grace. The Register signature binds the commitment
//     secret; useNonce voids every signature not used yet. The relay counts a commitment against an owner only with the
//     owner's off-chain Commit signature (namesTypedData('commit', ...)).
//   - contract 1.6.0: a free name renews free only for the address that registered it (registrant(key), key = the token id
//     as bytes32; NotRegistrant otherwise); the holder of a free name that has not expired (a received one too) can pay
//     exactly `fee` once with makePermanent(name) and the name never expires; a name burnt in a block cannot be registered
//     again in that block (RemintSameBlock); mintBlock(key) is the block of the current registration.
//   Apps always show the address a name resolves to (short form) next to the name before anything is sent.
// only @noble/hashes (keccak), so the same file runs in the contracts tests, the explorer pages and the wallet
import { keccak_256 } from '@noble/hashes/sha3.js';

const hexOf = (bytes) => '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const bytesOf = (hex) => { const h = hex.replace(/^0x/, ''); const out = new Uint8Array(h.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16); return out; };

export const NAME_MIN = 5;
export const NAME_MAX = 10;
/** Blocks between a commitment and its reveal, the longest a commitment waits, the longest a signed request runs (seconds). */
export const COMMIT_BLOCKS = 2;
export const COMMIT_MAX_AGE = 86400;
export const MAX_DEADLINE = 86400;
/** Extra proof-of-work bits by name length over the contract's base difficulty (8 to 10 characters: none). */
export const DIFFICULTY_EXTRA = { 5: 6, 6: 4, 7: 2 };
const SKEL = { 0: 'o', 1: 'l', i: 'l', 5: 's', 8: 'b' };
const PAIRS = { rn: 'm', vv: 'w', cl: 'd' };
// the look-alike form of any string of allowed characters (validity is checked by the callers). Every w is read as vv
// first, so "vw", "wv" and "vvv" fold to one skeleton (contract 1.2.0, internal security review 24 Dec 2026, NAMES-01)
const skel = (raw) => {
  const m = [...raw].flatMap((c) => (c === 'w' ? ['v', 'v'] : [SKEL[c] || c]));
  let out = '';
  for (let i = 0; i < m.length; i++) {
    const p = i + 1 < m.length ? PAIRS[m[i] + m[i + 1]] : undefined;
    if (p) { out += p; i++; } else out += m[i];
  }
  return out;
};
/** Words no name may start with (in look-alike form, cut to 7 characters), and the brand no name may contain anywhere. */
export const RESERVED = ['admin', 'wallet', 'faucet', 'bridge', 'support', 'official', 'treasury', 'explorer', 'validator'];
export const RESERVED_PREFIXES = RESERVED.map((w) => skel(w).slice(0, 7));
export const BRAND_SKELETON = 'oysblo';
export const STATUS = ['invalid', 'reserved', 'available', 'active', 'grace', 'lookalike'];
/** The expiry of a bought name (contract 1.4.0): type(uint64).max, it never expires. */
export const NAME_PERMANENT = 2n ** 64n - 1n;
/** True for the expiry of a bought name that never expires (a bigint, a number or a decimal string; numbers lose precision
 *  that high, so anything from 2^63 counts). */
export function isPermanentExpiry(expiry) {
  if (expiry == null || expiry === '') return false;
  if (typeof expiry === 'number') return expiry >= 2 ** 63;
  try { return BigInt(expiry) >= 2n ** 63n; } catch { return false; }
}
export const NAMES_ABI = [
  { type: 'function', name: 'commit', stateMutability: 'nonpayable', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'commits', stateMutability: 'view', inputs: [{ name: '', type: 'bytes32' }], outputs: [{ name: 'blockNumber', type: 'uint64' }, { name: 'time', type: 'uint64' }] },
  { type: 'function', name: 'register', stateMutability: 'payable', inputs: [{ name: 'name', type: 'string' }, { name: 'powNonce', type: 'uint256' }, { name: 'secret', type: 'bytes32' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'registerFor', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }, { name: 'powNonce', type: 'uint256' }, { name: 'secret', type: 'bytes32' }, { name: 'sig', type: 'bytes' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'renew', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }, { name: 'powNonce', type: 'uint256' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'renewFor', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }, { name: 'powNonce', type: 'uint256' }, { name: 'sig', type: 'bytes' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'makePermanent', stateMutability: 'payable', inputs: [{ name: 'name', type: 'string' }], outputs: [] },
  { type: 'function', name: 'registrant', stateMutability: 'view', inputs: [{ name: '', type: 'bytes32' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'mintBlock', stateMutability: 'view', inputs: [{ name: '', type: 'bytes32' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'difficultyOf', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }], outputs: [{ name: '', type: 'uint8' }] },
  { type: 'function', name: 'release', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }], outputs: [] },
  { type: 'function', name: 'releaseFor', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }, { name: 'sig', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'heldBy', stateMutability: 'view', inputs: [{ name: 'addr', type: 'address' }], outputs: [{ name: 'name', type: 'string' }, { name: 'expiry', type: 'uint64' }] },
  { type: 'function', name: 'setPrimary', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'string' }], outputs: [] },
  { type: 'function', name: 'safeTransferFrom', stateMutability: 'nonpayable', inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'tokenId', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'namesOf', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }, { name: 'start', type: 'uint256' }, { name: 'max', type: 'uint256' }], outputs: [{ name: 'names', type: 'string[]' }, { name: 'expiries', type: 'uint64[]' }, { name: 'total', type: 'uint256' }] },
  { type: 'function', name: 'fee', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'registrationFee', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'isPermanent', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }], outputs: [{ name: '', type: 'bool' }] },
  { type: 'function', name: 'freeRenewalFrom', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'useNonce', stateMutability: 'nonpayable', inputs: [], outputs: [] },
  { type: 'function', name: 'difficulty', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint8' }] },
  { type: 'function', name: 'addressOf', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'nameOf', stateMutability: 'view', inputs: [{ name: 'addr', type: 'address' }], outputs: [{ name: '', type: 'string' }] },
  { type: 'function', name: 'expiryOf', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'period', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'grace', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint64' }] },
  {
    type: 'function', name: 'statusOf', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }],
    outputs: [{ name: 'status', type: 'uint8' }, { name: 'owner', type: 'address' }, { name: 'expiry', type: 'uint64' }, { name: 'conflict', type: 'string' }],
  },
  // the contract's errors (1.6.0), so an app can say in plain words why a transaction would fail
  ...['InvalidName', 'ReservedName', 'NameTaken', 'LookAlikeTaken', 'WeakProofOfWork', 'NotHolder', 'NameExpired', 'NoName', 'BadSignature',
    'SignatureExpired', 'DeadlineTooFar', 'NoCommit', 'CommitTooNew', 'CommitExpired', 'CommitPending', 'FeeTransferFailed', 'Permanent',
    'RemintSameBlock', 'NotRegistrant', 'BadSeed'].map((name) => ({ type: 'error', name, inputs: [] })),
  { type: 'error', name: 'WrongPayment', inputs: [{ name: 'price', type: 'uint256' }] },
  { type: 'error', name: 'NotFreeYet', inputs: [{ name: 'from', type: 'uint64' }] },
];

/** Lower-cases and trims what a person typed (the contract itself only takes lower case). */
export function normalizeName(s) {
  return String(s == null ? '' : s).trim().toLowerCase();
}

/** True when `name` (already lower case) is a valid name. */
export function isValidName(name) {
  return typeof name === 'string' && /^(?=.{5,10}$)(?!0x)[a-z0-9]+$/.test(name);
}

/** The look-alike form of a valid name, or '' for an invalid one. */
export function skeleton(name) {
  if (!isValidName(name)) return '';
  return skel(name);
}


/** True when the contract refuses the name as reserved: its skeleton starts with a reserved word or contains the brand. */
export function isReservedName(name) {
  const s = skeleton(name);
  return !!s && (RESERVED_PREFIXES.some((p) => s.startsWith(p)) || s.includes(BRAND_SKELETON));
}

/** 0x1234…abcd: the short form of an address that apps always show next to a name. */
export function shortAddress(address) {
  const a = String(address || '');
  return /^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/**
 * Reads what a person typed as a name ("YourName " -> "yourname"). Returns the name, or null when it is not a name
 * (an address, say, or text with characters a name cannot hold).
 */
export function parseNameInput(s) {
  const t = normalizeName(s);
  if (!t || /^0x[0-9a-f]{40}$/.test(t)) return null;
  return isValidName(t) ? t : null;
}

/**
 * Resolves typed text to an address with the contract: `call(fn, args)` reads the contract (viem readContract or similar).
 * Returns { address, name } or throws a plain-language Error when the name is not registered or has expired.
 * The app then shows the address (shortAddress) and "name verified on chain" before sending.
 */
export async function resolveName(text, call) {
  const name = parseNameInput(text);
  if (!name) throw new Error('Not a name');
  const address = await call('addressOf', [name]);
  if (!address || /^0x0{40}$/i.test(address)) throw new Error(`The name ${name} is not registered or has expired`);
  return { address, name };
}

// ---------------------------------------------------------------- proof of work and signatures (gasless registration)

/** The proof-of-work bits a valid name needs (OysBioNames.difficultyOf) for the contract's base `difficulty`; 0 when invalid. */
export function nameDifficulty(name, difficulty) {
  return isValidName(name) ? Number(difficulty) + (DIFFICULTY_EXTRA[name.length] || 0) : 0;
}

/**
 * keccak256(abi.encodePacked(name, owner, chainId, contract, round, powNonce)), as OysBioNames.powHash. round is 0 to
 * register and the name's current expiry to renew.
 */
export function powHash(name, owner, chainId, contract, powNonce, round = 0) {
  const hex = (x, bytes) => BigInt(x).toString(16).padStart(bytes * 2, '0');
  const pre = hexOf(new TextEncoder().encode(name)) + String(owner).toLowerCase().replace(/^0x/, '') + hex(chainId, 32)
    + String(contract).toLowerCase().replace(/^0x/, '') + hex(round, 32) + hex(powNonce, 32);
  return hexOf(keccak_256(bytesOf(pre)));
}

/** keccak256(abi.encode(name, owner, secret, chainId, contract)), as OysBioNames.commitmentOf (secret: 32 bytes, 0x hex). */
export function nameCommitment(name, owner, secret, chainId, contract) {
  const word = (h) => String(h).toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const data = new TextEncoder().encode(name);
  const body = hexOf(data).slice(2).padEnd(Math.ceil(data.length / 32) * 64, '0');
  const sec = String(secret).toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(sec)) throw new Error('nameCommitment: the secret is 32 bytes');
  const enc = word('a0') + word(owner) + sec + word(BigInt(chainId).toString(16)) + word(contract) + word(data.length.toString(16)) + body;
  return hexOf(keccak_256(bytesOf(enc)));
}

/** The ERC-721 token id of a valid name (contract 1.3.0): the name's characters as a left-aligned 32-byte number. */
export function nameTokenId(name) {
  if (!isValidName(name)) throw new Error('nameTokenId: not a valid name');
  return BigInt(hexOf(new TextEncoder().encode(name)).padEnd(66, '0'));
}

/** A new random 32-byte secret for a commitment (0x hex). */
export function newSecret() {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  return hexOf(b);
}

/** True when the hash starts with `difficulty` zero bits. */
export function powOk(hash, difficulty) {
  return BigInt(hash) >> BigInt(256 - Number(difficulty)) === 0n;
}

/**
 * Finds a proof-of-work nonce. Works in slices so a page or a worker stays responsive: `onProgress(tries)` is called
 * between slices and may return false to stop (then it throws 'stopped'). Returns { powNonce, tries, ms }.
 * The preimage is built once; only the last 32 bytes change.
 */
export async function minePow({ name, owner, chainId, contract, difficulty, round = 0n, start = 0n, slice = 20000, onProgress }) {
  const enc = new TextEncoder().encode(name);
  const fixed = new Uint8Array(enc.length + 20 + 32 + 20 + 32 + 32);
  fixed.set(enc, 0);
  const put = (hexStr, at) => { for (let i = 0; i < hexStr.length / 2; i++) fixed[at + i] = parseInt(hexStr.slice(2 * i, 2 * i + 2), 16); };
  put(String(owner).toLowerCase().replace(/^0x/, ''), enc.length);
  put(BigInt(chainId).toString(16).padStart(64, '0'), enc.length + 20);
  put(String(contract).toLowerCase().replace(/^0x/, ''), enc.length + 52);
  put(BigInt(round).toString(16).padStart(64, '0'), enc.length + 72);
  const at = enc.length + 104;
  const d = Number(difficulty);
  const t0 = Date.now();
  let n = BigInt(start);
  let tries = 0;
  for (;;) {
    for (let k = 0; k < slice; k++, n++, tries++) {
      let x = n;
      for (let i = 31; i >= 0; i--) { fixed[at + i] = Number(x & 255n); x >>= 8n; }
      const h = keccak_256(fixed);
      // the first d bits are zero
      let ok = true;
      for (let b = 0; b < d; b += 8) {
        const need = Math.min(8, d - b);
        if (h[b >> 3] >> (8 - need) !== 0) { ok = false; break; }
      }
      if (ok) return { powNonce: n, tries: tries + 1, ms: Date.now() - t0 };
    }
    if (onProgress && (await onProgress(tries)) === false) throw new Error('stopped');
    await new Promise((r) => setTimeout(r, 0));
  }
}

const commitPre = (commitment, owner, chainId, contract, day, nonce) => {
  const hex = (x) => BigInt(x).toString(16).padStart(64, '0');
  const word = (h) => String(h).toLowerCase().replace(/^0x/, '');
  return '0x' + word(commitment).padStart(64, '0') + word(owner) + hex(chainId) + word(contract) + hex(day) + hex(nonce);
};
/**
 * The free relay's own proof of work on a reservation (explorer server only; the contract does not check it; security
 * review 23 Dec 2026, SR-01): keccak256(abi.encodePacked(commitment, owner, chainId, contract, day, nonce)), where day is
 * the UTC day number (unix seconds / 86400). GET /api/names says the bits in relay.commitWork (0: none needed); the
 * reservation request then carries workDay and workNonce.
 */
export function commitPowHash(commitment, owner, chainId, contract, day, nonce) {
  return hexOf(keccak_256(bytesOf(commitPre(commitment, owner, chainId, contract, day, nonce))));
}

/** Finds the relay's proof of work on a reservation (see commitPowHash). Returns { workDay, workNonce (string), tries, ms }. */
export async function mineCommitPow({ commitment, owner, chainId, contract, bits, day = Math.floor(Date.now() / 86400000), start = 0n, slice = 20000, onProgress }) {
  const buf = bytesOf(commitPre(commitment, owner, chainId, contract, day, 0n));
  const at = buf.length - 32;
  const d = Number(bits);
  const t0 = Date.now();
  let n = BigInt(start);
  let tries = 0;
  for (;;) {
    for (let k = 0; k < slice; k++, n++, tries++) {
      let x = n;
      for (let i = 31; i >= 0; i--) { buf[at + i] = Number(x & 255n); x >>= 8n; }
      const h = keccak_256(buf);
      let ok = true;
      for (let b = 0; b < d; b += 8) {
        const need = Math.min(8, d - b);
        if (h[b >> 3] >> (8 - need) !== 0) { ok = false; break; }
      }
      if (ok) return { workDay: Number(day), workNonce: n.toString(), tries: tries + 1, ms: Date.now() - t0 };
    }
    if (onProgress && (await onProgress(tries)) === false) throw new Error('stopped');
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** EIP-712 typed data for the owner's signature (viem signTypedData / eth_signTypedData_v4). */
export function namesTypedData(kind, { chainId, contract, name, owner, secret, powNonce, nonce, deadline, commitment }) {
  const domain = { name: 'OysBio Names', version: '1', chainId: Number(chainId), verifyingContract: contract };
  // contract 1.5.0: the secret of the commitment is part of the Register signature. Without a secret (null or undefined)
  // this is the Register type of contracts 1.2.0-1.4.0, which a 1.5.0 contract refuses (BadSignature)
  if (kind === 'register' && secret == null) return { domain, primaryType: 'Register', types: { Register: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'powNonce', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, message: { name, owner, powNonce: BigInt(powNonce), nonce: BigInt(nonce), deadline: BigInt(deadline) } };
  if (kind === 'register') return { domain, primaryType: 'Register', types: { Register: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'secret', type: 'bytes32' }, { name: 'powNonce', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, message: { name, owner, secret, powNonce: BigInt(powNonce), nonce: BigInt(nonce), deadline: BigInt(deadline) } };
  // off-chain only (never sent to the contract): the owner asks the relay to store this commitment for it
  if (kind === 'commit') return { domain, primaryType: 'Commit', types: { Commit: [{ name: 'commitment', type: 'bytes32' }, { name: 'owner', type: 'address' }, { name: 'deadline', type: 'uint256' }] }, message: { commitment, owner, deadline: BigInt(deadline) } };
  if (kind === 'renew') return { domain, primaryType: 'Renew', types: { Renew: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'powNonce', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, message: { name, owner, powNonce: BigInt(powNonce), nonce: BigInt(nonce), deadline: BigInt(deadline) } };
  if (kind === 'release') return { domain, primaryType: 'Release', types: { Release: [{ name: 'name', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, message: { name, owner, nonce: BigInt(nonce), deadline: BigInt(deadline) } };
  throw new Error('namesTypedData: unknown kind ' + kind);
}

// ---------------------------------------------------------------- suggestions

/**
 * Candidate alternatives for a taken name, in order (each valid, none with the same skeleton as the wish or as each other):
 * name + digit, name + short word, name + letter, shortened forms. The caller checks each with statusOf and shows the first
 * three that are Available.
 */
export function suggestionCandidates(wish) {
  const base = normalizeName(wish).replace(/[^a-z0-9]/g, '');
  const plain = base;
  const out = [];
  // no alternatives for a reserved wish: "wallet7" would still pose as something official
  if (isValidName(base) && isReservedName(base)) return out;
  const seen = new Set([skeleton(base)]);
  const add = (n) => {
    if (!isValidName(n) || isReservedName(n)) return;
    const s = skeleton(n);
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(n);
  };
  const stem = plain.slice(0, 8);
  for (const d of ['07', '7', '2', '3', '4', '6', '9']) add(stem + d);
  const stem7 = plain.slice(0, 7);
  for (const t of ['x', 'go', 'id', 'hq', 'me']) add((stem7 + t).slice(0, 10));
  for (const c of ['x', 'z', 'y', 'q', 'k']) add(stem.slice(0, 9) + c);
  for (const t of ['my', 'go', 'hey']) add(t + plain.slice(0, 10 - t.length));
  if (plain.length < 5) for (const pad of ['xy', 'app', 'one', 'pro']) add((plain + pad).slice(0, 10));
  return out;
}

/** The first `count` candidates that `isFree(name)` (async, e.g. statusOf == Available) accepts. */
export async function suggestAlternatives(wish, isFree, count = 3) {
  const found = [];
  for (const n of suggestionCandidates(wish)) {
    if (found.length >= count) break;
    if (await isFree(n)) found.push(n);
  }
  return found;
}
