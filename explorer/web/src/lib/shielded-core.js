// Private transactions of OysBio Chain, version 2: notes and zero-knowledge proofs instead of balances. Everything a wallet,
// a page and the validators' service need, without a page around it: keys, addresses, notes, the tree, what is encrypted for the
// receivers, the sender and the disclosure key, the bytes of an order and of a feed page, and the check of a proof.
// Design: audit/shielded-20261215/SPEC.md and decisions.md. The circuit: shielded/circuits/transfer.circom.
// No network, no storage. One function is async (sharedSecrets), because WebCrypto is.
import { twistedEdwards } from '@noble/curves/abstract/edwards';
import { precomputeMSMUnsafe } from '@noble/curves/abstract/curve';
import { bn254 } from '@noble/curves/bn254';
import { x25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { chacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { poseidon2 } from 'poseidon-lite/poseidon2';
import { poseidon3 } from 'poseidon-lite/poseidon3';
import { poseidon4 } from 'poseidon-lite/poseidon4';
import { poseidon5 } from 'poseidon-lite/poseidon5';
import { poseidon8 } from 'poseidon-lite/poseidon8';
import { getAddress, hashTypedData } from 'viem/utils';
import { VAULT, concat, fromHex, historyKeyProblem, keccak, num, personalHash, randomBytes, signerOf, toHex } from './private-tx-core.js';

export { VAULT, concat, fromHex, num, randomBytes, toHex };

// What is fixed for each network: another prefix, so that an address of the one is never paid on the other.
export const NETWORKS = { 69798: { chainId: 69798, prefix: 'oyst' }, 69797: { chainId: 69797, prefix: 'oys' } };
export const SHAPES = { S: { id: 1, nIn: 2, nOut: 2 }, L: { id: 2, nIn: 4, nOut: 32 } };
const SHAPE_OF = { 1: 'S', 2: 'L' };
export const DEPTH = 32; // of the tree
const PAGE_BITS = 10;
export const PAGE = 1 << PAGE_BITS; // leaves of one page of the feed
export const LIMITS = {
  price: { S: 10n ** 7n, L: 10n ** 8n }, // gwei: 0.01 and 0.1 OYS
  minWithdraw: 10n ** 7n, // gwei: 0.01 OYS
  maxValid: 900, // seconds an order may be valid
  workBits: 17, // of the small proof of work of a registration: 1 or 2 seconds on a PC
};
// What a withdrawal costs more than a transfer (the owner, 20 December 2026): a part of its amount, which goes to the fee vault of the chain. Only a
// withdrawal has it: its amount is public. The price of a transfer stays the same for everybody, because the price is public, and a part of a hidden
// amount would show the amount. from: the time of the first step with this rule (every step carries its time, so old steps stay right).
// A change of the rate or of the address is a new line at the end of a list, with its start in the future; a line that has started is never edited,
// because a server that takes the ledger from the beginning works every old step out again (audit of 20 December 2026, F6).
export const CUTS = {
  69797: [{ from: 1_797_768_000, per10000: 500n, to: '0x842f1b0b10b44e374d8a80dd9fac17542908794c' }],
  69798: [{ from: 1_797_768_000, per10000: 500n, to: '0xe6063c83766d29dc35956c3389674b00a92c64ea' }],
};
export const CUT = Object.fromEntries(Object.entries(CUTS).map(([id, l]) => [id, l[l.length - 1]])); // the newest line of each network
// the line that holds for a step of that time, or null
export const cutRule = (chainId, at) => (CUTS[chainId] || []).filter((r) => r.from <= at).pop() ?? null;
// in gwei, rounded up
export const cutOf = (out, chainId, at) => { const r = cutRule(chainId, at); return r && out > 0n ? (out * r.per10000 + 9_999n) / 10_000n : 0n; };
// the fee that an order has to name, at the time of the step that takes it in
export const priceOf = (shape, out, chainId, at) => LIMITS.price[shape] + cutOf(out, chainId, at);
export const MEMO = 24; // bytes

const refuse = (code, text) => { throw Object.assign(new Error(text), { code }); };
const network = (chainId) => NETWORKS[chainId] ?? refuse('network', 'There are no private transactions on this network.');
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const isCount = (v, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= 0 && v <= max;

// ---- the field of the proofs ----
export const R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n; // the order of bn254
export const toBig = (b) => BigInt(toHex(b));
const isField = (v) => typeof v === 'bigint' && v >= 0n && v < R;
const isGwei = (v) => typeof v === 'bigint' && v >= 0n && v < 1n << 64n;
const wide = (b64) => toBig(b64) % R; // 64 bytes: the rest is uniform up to 2^-258
const f32 = (v) => num(v, 32);

// Poseidon with the parameters of circomlib 2.0.5. The first input says what is hashed; only the nodes of the tree have two inputs.
const P = { AK: 1n, NK: 2n, PK: 3n, CM: 4n, NF: 5n, STREAM: 6n, DIGEST: 7n };
export const nodeHash = (left, right) => poseidon2([left, right]);
export const commitment = (v, pk, rnd) => poseidon4([P.CM, v, pk, rnd]);
export const nullifier = (nk, cm, pos) => poseidon4([P.NF, nk, cm, BigInt(pos)]);

// ---- keys: all from one signature of the wallet, never sent anywhere ----
// Sign-In with Ethereum form (EIP-4361), so that a wallet can see that only app.oys.bio may ask for it. The text never changes: the same
// wallet gets the same keys on every device. number: 1, and one higher each time the owner has to replace his keys.
// The URI is the page of the network: the text of one network is never the text of the other. Other networks have no text.
export const KEY_URI = { 69798: 'https://app.oys.bio/testnet/shielded', 69797: 'https://app.oys.bio/shielded' };
export const keyText = (owner, chainId, number = 1) => [
  'app.oys.bio wants you to sign in with your Ethereum account:',
  getAddress(owner),
  '',
  'Open my private OYS balance. This signature can spend my private balance. Sign it only on app.oys.bio or in the OysBio Wallet.',
  '',
  `URI: ${KEY_URI[chainId] ?? refuse('network', 'There are no private transactions on this network.')}`,
  'Version: 1',
  `Chain ID: ${chainId}`,
  `Nonce: oysbioshieldedkey${number}`,
  'Issued At: 2026-12-15T00:00:00Z',
].join('\n');

// A signature as 65 bytes with the low s and v 27 or 28. Some wallets give v as 0 or 1 or the high s; the keys must not depend on that.
function normalSignature(signature) {
  const b = fromHex(signature, 65);
  let v = b[64] >= 27 ? b[64] - 27 : b[64];
  if (v > 1) throw new Error('This signature cannot be read.');
  const sig = secp256k1.Signature.fromCompact(b.slice(0, 64));
  if (sig.hasHighS()) v ^= 1;
  return concat(sig.normalizeS().toCompactRawBytes(), Uint8Array.of(27 + v));
}

// { owner, chainId, number, sk, ak, nk, pk, x, E, f, F, ovk }. sk spends; x finds and opens what comes in; f shows to receivers who has
// sent (it is not in the viewing key); ovk opens what the wallet itself has sent.
export function keysFrom({ owner, chainId, number = 1, signature }) {
  network(chainId);
  const me = owner.toLowerCase();
  const sig = normalSignature(signature);
  if (signerOf(personalHash(keyText(owner, chainId, number)), toHex(sig)) !== me) throw new Error('This signature does not belong to the account.');
  const seed = hkdf(sha256, sig.slice(0, 64), undefined, enc.encode('OysBio shielded seed v1'), 32);
  const part = (name, size) => hkdf(sha256, seed, undefined, enc.encode(`OysBio shielded ${name} v1`), size);
  const sk = wide(part('spend', 64));
  if (sk === 0n) throw new Error('This signature gives no key.');
  const ak = poseidon3([P.AK, sk, 0n]);
  const nk = poseidon3([P.NK, sk, 0n]);
  const x = part('view', 32), f = part('from', 32);
  return { owner: me, chainId, number, sk, ...viewOf({ ak, nk, x, ovk: part('out', 32) }), f, F: x25519.getPublicKey(f) };
}
const viewOf = ({ ak, nk, x, ovk }) => ({ ak, nk, pk: poseidon3([P.PK, ak, nk]), x, E: x25519.getPublicKey(x), ovk });
// What an accountant may get: it reads everything and spends nothing, and it cannot send anything in the name of the owner.
export const viewingKey = ({ ak, nk, x, ovk }) => viewOf({ ak, nk, x, ovk });

// ---- text forms: bech32m (BIP-350) over a version byte and the data; longer than the 90 letters of BIP-173 ----
const LETTERS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M = 0x2bc830a3;
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let c = 1;
  for (const v of values) { const top = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >> i) & 1) c ^= G[i]; }
  return c >>> 0;
}
const spread = (prefix) => [...[...prefix].map((c) => c.charCodeAt(0) >> 5), 0, ...[...prefix].map((c) => c.charCodeAt(0) & 31)];
function regroup(data, from, to, fill) {
  let acc = 0, bits = 0;
  const out = [];
  for (const v of data) { acc = ((acc << from) | v) & 0xfff; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & ((1 << to) - 1)); } }
  if (fill) { if (bits) out.push((acc << (to - bits)) & ((1 << to) - 1)); } else if (bits >= from || (acc & ((1 << bits) - 1))) return null;
  return out;
}
function toText(prefix, bytes) {
  const data = regroup(bytes, 8, 5, true);
  const c = polymod([...spread(prefix), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M;
  return `${prefix}1${[...data, ...[25, 20, 15, 10, 5, 0].map((s) => (c >>> s) & 31)].map((v) => LETTERS[v]).join('')}`;
}
function fromText(prefix, text, size) { // the bytes, or null
  if (typeof text !== 'string' || (text !== text.toLowerCase() && text !== text.toUpperCase())) return null;
  const t = text.toLowerCase();
  if (!t.startsWith(`${prefix}1`)) return null;
  const data = [...t.slice(prefix.length + 1)].map((c) => LETTERS.indexOf(c));
  if (data.length < 6 || data.includes(-1) || polymod([...spread(prefix), ...data]) !== BECH32M) return null;
  const bytes = regroup(data.slice(0, -6), 5, 8, false);
  return bytes && bytes.length === size ? Uint8Array.from(bytes) : null;
}

const goodPk = (pk) => isField(pk) && pk !== 0n;
const goodX = (key) => key instanceof Uint8Array && key.length === 32 && !historyKeyProblem(toHex(key));
// a private address: { pk, E } <-> oyst1...
export const addressText = ({ pk, E }, chainId) => toText(network(chainId).prefix, concat(Uint8Array.of(1), f32(pk), E));
export function readAddress(text, chainId) { // throws with a text a person can read
  const b = fromText(network(chainId).prefix, String(text ?? '').trim(), 65);
  if (!b) throw new Error('This private address has a typing mistake or is for another network.');
  const a = { pk: toBig(b.slice(1, 33)), E: b.slice(33) };
  if (b[0] !== 1 || !goodPk(a.pk) || !goodX(a.E)) throw new Error('This private address cannot be used.');
  return a;
}
export const viewingKeyText = ({ ak, nk, x, ovk }, chainId) => toText(`${network(chainId).prefix}view`, concat(Uint8Array.of(1), f32(ak), f32(nk), x, ovk));
export function readViewingKey(text, chainId) {
  const b = fromText(`${network(chainId).prefix}view`, String(text ?? '').trim(), 129);
  const [ak, nk] = b ? [toBig(b.slice(1, 33)), toBig(b.slice(33, 65))] : [];
  if (!b || b[0] !== 1 || !goodPk(ak) || !goodPk(nk)) throw new Error('This viewing key has a typing mistake or is for another network.');
  return viewOf({ ak, nk, x: b.slice(65, 97), ovk: b.slice(97) });
}

// ---- the tree: append only, depth 32. An empty leaf is a constant nobody can open. ----
export const EMPTY = BigInt(keccak('OysBio shielded empty leaf v1')) % R;
const zeros = [EMPTY];
export function zero(d) { while (zeros.length <= d) { const z = zeros.at(-1); zeros.push(nodeHash(z, z)); } return zeros[d]; } // root of an empty subtree of height d
export function foldPath(leaf, pos, path) { // the root that follows from a leaf, its place and the hashes beside its way up
  let at = leaf, i = pos;
  for (const h of path) { at = i % 2 ? nodeHash(h, at) : nodeHash(at, h); i = Math.floor(i / 2); }
  return at;
}
// The rows of one page, from its leaves up to its root.
export function pageRows(leaves) {
  if (leaves.length > PAGE) throw new Error('too many leaves for a page');
  const rows = [leaves.slice()];
  for (let d = 0; d < PAGE_BITS; d++) {
    const row = rows[d], up = [];
    for (let i = 0; i < row.length; i += 2) up.push(nodeHash(row[i], row[i + 1] ?? zero(d)));
    rows.push(up);
  }
  return rows;
}
export const pageRoot = (leaves) => pageRows(leaves)[PAGE_BITS][0] ?? zero(PAGE_BITS);
// The 10 hashes beside the way from a leaf to the root of its page. For a full page they never change: keep them with the note.
export const pathInPage = (rows, i) => Array.from({ length: PAGE_BITS }, (_, d) => rows[d][(i >> d) ^ 1] ?? zero(d));

// What a server or a wallet keeps of the tree: the roots of the full pages with the nodes above them, and the leaves of the last page.
// The leaves of one entry always lie in one page. When they do not fit any more, the rest of the page stays empty for ever; the root is
// the same as if empty leaves had been added. At most 31 places of a page are lost that way (an order of shape L needs 32).
export class Tree {
  constructor({ above = [[]], open = [] } = {}) {
    this.above = above.map((row) => row.slice()); // above[0]: the roots of the full pages; above[h]: full nodes h levels higher
    this.rows = pageRows(open);
    this.edge = null; // the nodes on the right edge that are not full yet, from the root of the last page to the root of the tree
  }
  get full() { return this.above[0].length; }
  get open() { return this.rows[0]; }
  get size() { return this.full * PAGE + this.open.length; } // the place after the last leaf
  state() { return { above: this.above.map((row) => row.slice()), open: this.open.slice() }; }
  copy() { const t = Object.create(Tree.prototype); return Object.assign(t, { above: this.above.map((r) => r.slice()), rows: this.rows.map((r) => r.slice()), edge: this.edge }); }
  // where n leaves of one entry would go
  next(n) { if (n < 1 || n > PAGE) throw new Error('an entry has 1 to 1,024 leaves'); return this.open.length + n > PAGE ? (this.full + 1) * PAGE : this.size; }
  append(leaves) { // returns the place of the first one
    if (!leaves.every(isField)) throw new Error('not a commitment');
    const first = this.next(leaves.length);
    if (first + leaves.length > 2 ** DEPTH) throw new Error('the tree is full');
    if (first >= (this.full + 1) * PAGE) this.close();
    this.rows[0].push(...leaves);
    const to = this.open.length - 1;
    for (let d = 0, a = first % PAGE, b = to; d < PAGE_BITS; d++) {
      a >>= 1; b >>= 1;
      for (let i = a; i <= b; i++) this.rows[d + 1][i] = nodeHash(this.rows[d][2 * i], this.rows[d][2 * i + 1] ?? zero(d));
    }
    this.edge = null;
    if (this.open.length === PAGE) this.close();
    return first;
  }
  close() { // the last page is done
    this.push(this.rows[PAGE_BITS][0]);
    this.rows = pageRows([]);
    this.edge = null;
  }
  push(root) { // one more full page
    this.above[0].push(root);
    for (let h = 0; this.above[h].length % 2 === 0; h++) {
      const row = this.above[h];
      (this.above[h + 1] ??= []).push(nodeHash(row.at(-2), row.at(-1)));
    }
  }
  right() {
    if (this.edge) return this.edge;
    let at = this.rows[PAGE_BITS][0] ?? zero(PAGE_BITS), i = this.full;
    const edge = [at];
    for (let h = 0; h < DEPTH - PAGE_BITS; h++, i = Math.floor(i / 2)) {
      at = i % 2 ? nodeHash(this.above[h][i - 1], at) : nodeHash(at, zero(PAGE_BITS + h));
      edge.push(at);
    }
    return (this.edge = edge);
  }
  root() { return this.right()[DEPTH - PAGE_BITS]; }
  // The 32 hashes beside the way up from a place. low: the first 10 of them (pathInPage); not needed for the last page.
  path(pos, low) {
    const page = Math.floor(pos / PAGE), edge = this.right();
    if (!isCount(pos) || pos >= this.size || (page < this.full && low?.length !== PAGE_BITS)) throw new Error('this place cannot be shown');
    const out = page < this.full ? low.slice() : pathInPage(this.rows, pos % PAGE);
    for (let h = 0, i = page, n = this.full; h < DEPTH - PAGE_BITS; h++, i = Math.floor(i / 2), n = Math.floor(n / 2)) {
      const j = i % 2 ? i - 1 : i + 1;
      out.push(j < n ? this.above[h][j] : j === n ? edge[h] : zero(PAGE_BITS + h));
    }
    return out;
  }
}

// ---- what an order carries for its receivers: Noise X (Noise_X_25519_ChaChaPoly_SHA256), one message for each output ----
//   one-time key 32 | the sender's F, sealed 48 | v 8, rnd 32, the sender's 0x address 20, memo 24, sealed 100
// The sender's static key is in the second key, so it was the holder of F who wrote it. The 0x address in it is only claimed: show it
// after senderMatches() said that this address has registered that F.
export const NOTE_BYTES = 180;
const NO_NONCE = new Uint8Array(12); // every key below is used for one text only
const seal = (key, text, ad) => chacha20poly1305(key, NO_NONCE, ad).encrypt(text);
const unseal = (key, box, ad) => { try { return chacha20poly1305(key, NO_NONCE, ad).decrypt(box); } catch { return null; } };
const mix = (ck, secret) => { const o = hkdf(sha256, secret, ck, undefined, 64); return [o.slice(0, 32), o.slice(32)]; };
const NOISE = concat('Noise_X_25519_ChaChaPoly_SHA256', new Uint8Array(1));
const noiseStart = (prologue, to) => sha256(concat(sha256(concat(NOISE, prologue)), to));
// to: the public key of the receiver; from: { secret, key } of the sender
export function noiseSeal({ to, from, prologue, text, once = randomBytes(32) }) {
  const e = x25519.getPublicKey(once);
  let h = sha256(concat(noiseStart(prologue, to), e));
  let [ck, k] = mix(NOISE, x25519.getSharedSecret(once, to));
  const s = seal(k, from.key, h);
  h = sha256(concat(h, s));
  [ck, k] = mix(ck, x25519.getSharedSecret(from.secret, to));
  return concat(e, s, seal(k, text, h));
}
// shared: the X25519 result of (secret, the first 32 bytes of the box) when somebody has worked it out already. Returns null when the
// message is not for this key.
export function noiseOpen({ secret, key, prologue, box, shared }) {
  const e = box.slice(0, 32);
  const dh = (pub) => { try { return x25519.getSharedSecret(secret, pub); } catch { return null; } }; // a point that gives everybody the same secret
  const es = shared === undefined ? dh(e) : shared;
  if (!es) return null;
  let h = sha256(concat(noiseStart(prologue, key), e));
  let [ck, k] = mix(NOISE, es);
  const s = box.slice(32, 80);
  const from = unseal(k, s, h);
  if (!from) return null;
  const ss = dh(from);
  if (!ss) return null;
  h = sha256(concat(h, s));
  [ck, k] = mix(ck, ss);
  const text = unseal(k, box.slice(80), h);
  return text && { from, text };
}
// What a message belongs to: this network, this order (its nullifiers), this output. So it cannot be taken into another order.
const nfHash = (nf) => sha256(concat(...nf.map(f32)));
const notePrologue = (chainId, nfs, cm, i) => concat('OysBio shielded note v1\n', num(chainId, 8), fromHex(VAULT, 20), nfs, Uint8Array.of(i), f32(cm));

const memoBytes = (memo = '') => { const b = enc.encode(memo); if (b.length > MEMO) refuse('memo', `A note can be ${MEMO} characters long.`); const out = new Uint8Array(MEMO); out.set(b); return out; };
// Somebody else has written it: no control characters and none that turn the direction of the text around. Show it as plain text only.
const memoText = (b) => { let n = b.length; while (n && !b[n - 1]) n--; try { return dec.decode(b.slice(0, n)).replace(/\p{C}/gu, ''); } catch { return ''; } };
// Opens one output with the keys (or the viewing key) of its receiver: { v, rnd, from: { F, address }, memo } or null. Null as well when
// the text does not open the commitment, and for an amount of 0: that is nothing somebody was paid.
export function openNote(view, { chainId, nf, cm, notes }, i, { shared, nfs = nfHash(nf) } = {}) {
  const m = noiseOpen({ secret: view.x, key: view.E, prologue: notePrologue(chainId, nfs, cm[i], i), box: notes[i], shared });
  if (!m) return null;
  const v = toBig(m.text.slice(0, 8)), rnd = toBig(m.text.slice(8, 40));
  if (v === 0n || rnd >= R || commitment(v, view.pk, rnd) !== cm[i]) return null;
  return { v, rnd, from: { F: m.from, address: toHex(m.text.slice(40, 60)) }, memo: memoText(m.text.slice(60)) };
}
// entry: a registration that checkRegistration accepted
export const senderMatches = (from, entry) => !!entry && entry.owner === from.address && same(entry.F, from.F);

// ---- a balance of version 1 that became a private note (a claim, kind 4 of the feed; the servers make it: shielded/service/claims.mjs) ----
// The note is Noise X as above with this prologue and the text v 8 | rnd 32 | the 0x address that claimed 20 | memo 24. The sender's key in it
// belongs to the servers, so nobody has registered it: an entry of this kind is a claim because two validators signed it into the feed.
export const claimPrologue = (chainId, cm) => concat('OysBio shielded claim note v1\n', num(chainId, 8), fromHex(VAULT, 20), f32(cm));
// Every registration gets one such note, so nobody outside can tell who had a balance: for an address without one it is a note of 0.
// { v, rnd, from: { F, address }, memo } or null when it is not for this wallet, when the text does not open the commitment, or for 0.
export function openClaimNote(view, claim, options) {
  const n = readClaimNote(view, claim, options);
  return n?.v ? n : null;
}
function readClaimNote(view, { chainId, cm, note }, { shared } = {}) { // the same, and a note of 0 with v 0n
  const m = noiseOpen({ secret: view.x, key: view.E, prologue: claimPrologue(chainId, cm), box: note, shared });
  if (!m) return null;
  const v = toBig(m.text.slice(0, 8)), rnd = toBig(m.text.slice(8, 40));
  if (rnd >= R || commitment(v, view.pk, rnd) !== cm) return null;
  return { v, rnd, from: { F: m.from, address: toHex(m.text.slice(40, 60)) }, memo: memoText(m.text.slice(60)) };
}
// The text a 0x address signs (personal_sign) to take its balance of version 1 (the same as in shielded/ledger/ledger.js; a test compares
// the two). to: a private address, or CLAIM_OUT: the whole balance goes back to the same address on the chain, in public.
export const CLAIM_OUT = 'the same address, as a public withdrawal';
export const claimText = ({ chainId, to, until }) => `OysBio private transactions, version 2\nMove my balance of version 1 to: ${to}\nNetwork: ${network(chainId).chainId}\nValid until: ${until}`;

// X25519 of one secret with many one-time keys, with WebCrypto where the browser has it (about 30 times faster), else with noble.
// Returns a list of 32 bytes, or null for a point that gives everybody the same secret.
export async function sharedSecrets(secret, points) {
  const subtle = globalThis.crypto?.subtle;
  const slow = (p) => { try { return x25519.getSharedSecret(secret, p); } catch { return null; } }; // also asked when WebCrypto refuses a point: no note may be missed
  try {
    const key = await subtle.importKey('pkcs8', concat(fromHex('0x302e020100300506032b656e04220420'), secret), 'X25519', false, ['deriveBits']);
    const one = async (p) => { const pub = await subtle.importKey('raw', p, 'X25519', false, []); return subtle.deriveBits({ name: 'X25519', public: pub }, key, 256).then((b) => { const s = new Uint8Array(b); return s.some(Boolean) ? s : null; }, () => slow(p)); };
    const out = [];
    for (let i = 0; i < points.length; i += 256) out.push(...(await Promise.all(points.slice(i, i + 256).map(one))));
    return out;
  } catch {
    return points.map(slow);
  }
}

// ---- the record for the sender himself: who was paid how much. One fixed length for each shape. ----
//   seed 32 (the rnd of every output comes from it) | for each output but one: its number + 1, or 0 for an unused line | 1: a 0x address,
//   2: a private address | pk 32 | the 0x address and zeros, or E, 32 | v 8 | memo 24
const LINE = 98;
export const RECORD_BYTES = { S: 32 + LINE + 16, L: 32 + 31 * LINE + 16 };
const rndOf = (seed, i) => wide(hkdf(sha256, seed, undefined, enc.encode(`OysBio shielded note ${i} v1`), 64));
// The key depends on every nullifier and commitment: an order that was refused and is built again has new ones, so no key is used twice.
const recordKey = (ovk, { chainId, shape, nf, cm }) => hkdf(sha256, ovk, sha256(concat(...nf.map(f32), ...cm.map(f32))), concat('OysBio shielded sender record v1\n', num(chainId, 8), fromHex(VAULT, 20), shape), 32);
function sealRecord(ovk, order, seed, lines) {
  const b = new Uint8Array(RECORD_BYTES[order.shape] - 16);
  b.set(seed);
  lines.forEach((l, n) => b.set(concat(Uint8Array.of(l.output + 1, l.address ? 1 : 2), f32(l.pk), l.address ? concat(fromHex(l.address, 20), new Uint8Array(12)) : l.E, num(l.v, 8), memoBytes(l.memo)), 32 + n * LINE));
  return seal(recordKey(ovk, order), b);
}
// Returns [{ output, pk, address | E, v, memo, rnd, proven }] or null when the order is not from this wallet. proven: pk and v are what the
// commitment holds, so somebody with only a viewing key need not take the sender's word. The 0x address beside it has to be compared
// with the registrations.
export function openRecord(view, order) {
  const b = unseal(recordKey(view.ovk, order), order.record);
  if (!b) return null;
  const seed = b.slice(0, 32), out = [];
  for (let o = 32; o < b.length; o += LINE) {
    const l = b.slice(o, o + LINE);
    if (!l[0]) continue;
    const output = l[0] - 1, pk = toBig(l.slice(2, 34)), v = toBig(l.slice(66, 74)), rnd = rndOf(seed, output);
    out.push({ output, pk, ...(l[1] === 1 ? { address: toHex(l.slice(34, 54)) } : { E: l.slice(34, 66) }), v, memo: memoText(l.slice(74)), rnd, proven: order.cm[output] === commitment(v, pk, rnd) });
  }
  return out;
}

// ---- the disclosure key: an order can be opened, one at a time, by two people together ----
// BabyJubjub over the field of the proofs. @noble/curves 1.9.1 has this curve too, but with the order of the whole curve instead of the
// order l of the subgroup, so its own check lets points of small order through. G is the generator of the subgroup, as in circomlib.
export const L = 2736030358979909402780800718157159386076813972158567259200215660948447373041n;
const Baby = twistedEdwards({
  a: 168700n, d: 168696n, Fp: bn254.fields.Fr, n: L, h: 8n, hash: sha256, randomBytes,
  Gx: 5299619240641551281634865583518297030282874472190772894086521144482721001553n,
  Gy: 16950150798460657717958625567821834550301663161624707787222815936182638968203n,
}).ExtendedPoint;
// A point [x, y] of the subgroup that is not the neutral one, or null. Written in one way only.
function babyPoint(p) {
  try {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(isField)) return null;
    const q = Baby.fromAffine({ x: p[0], y: p[1] });
    q.assertValidity(); // on the curve, not the neutral point
    return q.isTorsionFree() ? q : null; // l * q is the neutral point
  } catch {
    return null;
  }
}
const xy = (p) => { const { x, y } = p.toAffine(); return [x, y]; };
const pointBytes = (p) => concat(f32(p[0]), f32(p[1]));
// Everybody who takes a key into use asks this first. '' when it can be used.
export const disclosureKeyProblem = (K) => (babyPoint(K) ? '' : 'This disclosure key cannot be used.');
export const disclosureTag = (K) => keccak('OysBio shielded disclosure key v1\n', pointBytes(K)).slice(0, 10); // 4 bytes: which key an order was made for
export const disclosureKeyText = (K) => toHex(pointBytes(K));
export function readDisclosureKey(text) { const b = fromHex(text, 64); const K = [toBig(b.slice(0, 32)), toBig(b.slice(32))]; if (!babyPoint(K)) throw new Error('This disclosure key cannot be used.'); return K; }

const scalar = () => { for (;;) { const k = toBig(randomBytes(64)) % L; if (k) return k; } };
const challenge = (holder, K, T) => BigInt(keccak('OysBio shielded key share v1\n', num(enc.encode(holder).length, 2), holder, pointBytes(K), pointBytes(T))) % L;
// One of the two halves. secret stays with its holder; { holder, point, proof } goes to the other one and into the records. The proof shows
// that the holder knows the secret. Without it the second holder could choose his point so that he alone knows the whole key.
export function makeShare(holder, secret = scalar()) {
  if (typeof holder !== 'string' || !holder || typeof secret !== 'bigint' || secret <= 0n || secret >= L) throw new Error('a share needs the name of its holder and a secret');
  const point = xy(Baby.BASE.multiply(secret));
  const k = scalar(), T = xy(Baby.BASE.multiply(k));
  return { secret, holder, point, proof: [T, (k + challenge(holder, point, T) * secret) % L] };
}
export function shareProblem({ holder, point, proof }) {
  const X = babyPoint(point), T = babyPoint(proof?.[0]), z = proof?.[1];
  if (typeof holder !== 'string' || !X || !T || typeof z !== 'bigint' || z <= 0n || z >= L) return 'This half of the key cannot be used.';
  return Baby.BASE.multiplyUnsafe(z).equals(T.add(X.multiplyUnsafe(challenge(holder, point, proof[0])))) ? '' : 'The holder of this half has not shown that he knows it.';
}
export function joinShares(a, b) { // the public key K = K1 + K2
  for (const s of [a, b]) if (shareProblem(s)) throw new Error(shareProblem(s));
  const K = xy(babyPoint(a.point).add(babyPoint(b.point)));
  if (a.holder === b.holder || a.point[0] === b.point[0] || disclosureKeyProblem(K)) throw new Error('The two halves need two holders.'); // the sum of P and -P is no key
  return K;
}

const packsOf = (nOut) => Math.ceil(nOut / 3);
export const disclosureSize = (shape) => 2 + SHAPES[shape].nOut + packsOf(SHAPES[shape].nOut);
function keyStream(S, nf, n) {
  const out = [];
  for (let b = 0; out.length < n; b++) out.push(...poseidon5([P.STREAM, S[0], S[1], nf, BigInt(b)], 5)); // the sixth element stays inside
  return out.slice(0, n);
}
// What the record says, as field elements: the sender's pk | the places of what he spends, 33 bits each, place + 1 or 0 for an empty
// input | pk of every output | the amounts, three in one element
function disclosureText({ sender, spent, outputs }) {
  const packs = Array.from({ length: packsOf(outputs.length) }, (_, j) => outputs.slice(3 * j, 3 * j + 3).reduce((n, o, i) => n + (o.v << BigInt(64 * i)), 0n));
  return [sender, spent.reduce((n, s, i) => n + ((s.v ? BigInt(s.pos) + 1n : 0n) << BigInt(33 * i)), 0n), ...outputs.map((o) => o.pk), ...packs];
}
function sealDisclosure(K, nf, text, e = undefined) {
  while (e === undefined || e === 0n) e = toBig(randomBytes(32)) >> 6n; // 250 bits, never 0
  const point = babyPoint(K);
  if (!point) throw new Error('This disclosure key cannot be used.');
  const stream = keyStream(xy(point.multiply(e)), nf, text.length);
  return { e, R: xy(Baby.BASE.multiply(e)), disclosure: text.map((m, i) => (m + stream[i]) % R) };
}
export function digestOf(list) { // one Poseidon hash over a list, six elements a step
  let h = BigInt(list.length);
  for (let i = 0; i < list.length; i += 6) h = poseidon8([P.DIGEST, h, ...Array.from({ length: 6 }, (_, j) => list[i + j] ?? 0n)]);
  return h;
}
const disclosureDigest = (K, order) => digestOf([...K, ...order.R, ...order.disclosure]);

// Each holder works out his part of one order on his own machine; the secrets never meet. A part opens the orders with this R only. Ask
// checkProof about the order before: without its proof somebody could write the R of another order into it and have that one opened.
export function openingPart(secret, order) {
  const point = babyPoint(order.R);
  if (!point) throw new Error('This order has no record that can be opened.');
  return xy(point.multiply(secret));
}
// Both parts together: { id, sender, spent: [place | null], outputs: [{ pk, v }], out, to, fee }. Ask checkProof about the order first: the
// proof is what makes the record true.
export function openDisclosure(order, { chainId, K, parts }) {
  if (disclosureTag(K) !== order.key) throw new Error('This order was made for another disclosure key.');
  const points = parts.map(babyPoint);
  if (parts.length !== 2 || points.includes(null)) throw new Error('Both parts are needed to open an order.');
  const { nOut, nIn } = SHAPES[order.shape];
  const stream = keyStream(xy(points[0].add(points[1])), order.nf[0], order.disclosure.length);
  const m = order.disclosure.map((c, i) => (c - stream[i] + R) % R);
  const packs = m.slice(2 + nOut);
  const tooLong = (v, bits) => v >> BigInt(bits) !== 0n;
  // a wrong part gives numbers without any order: these fields would be far too long
  if (tooLong(m[1], 33 * nIn) || packs.some((v, j) => tooLong(v, 64 * Math.min(3, nOut - 3 * j)))) throw new Error('One of the two parts does not belong to this order or this key.');
  const spent = Array.from({ length: nIn }, (_, i) => Number((m[1] >> BigInt(33 * i)) & 0x1ffffffffn)).map((p) => (p ? p - 1 : null));
  const outputs = Array.from({ length: nOut }, (_, i) => ({ pk: m[2 + i], v: (packs[Math.floor(i / 3)] >> BigInt(64 * (i % 3))) & 0xffffffffffffffffn }));
  return { id: orderId(order, { chainId, K }), sender: m[0], spent, outputs, out: order.out, to: order.to, fee: order.fee };
}

// The log of the openings: each entry holds the hash of the one before, so none can be changed or left out later without being seen.
// It says which order was opened, when, by whom and why, and the hash of what came out, not what came out.
const LOG_START = `0x${'00'.repeat(32)}`;
const lengths = (...texts) => texts.flatMap((t) => [num(enc.encode(t).length, 4), t]);
export const openingHash = (opened, S) => keccak('OysBio shielded opening v1\n', pointBytes(S), fromHex(opened.id, 32), f32(opened.sender), ...opened.spent.map((p) => num(p === null ? 0 : p + 1, 8)), ...opened.outputs.flatMap((o) => [f32(o.pk), num(o.v, 8)]));
const logHash = (e) => keccak('OysBio shielded opening log v1\n', num(e.number, 8), fromHex(e.prev, 32), num(e.time, 8), fromHex(e.order, 32), fromHex(e.key, 4), fromHex(e.result, 32), ...lengths(e.reason, ...e.holders));
// last: the entry before, or null. parts: the two parts; their sum is in `result`, so nobody can guess the content from it.
export function logOpening(last, { opened, parts, key, time, reason, holders }) {
  if (typeof reason !== 'string' || reason.trim().length < 10 || holders?.length !== 2 || holders[0] === holders[1]) throw new Error('An opening needs a reason and two holders.');
  const S = xy(babyPoint(parts[0]).add(babyPoint(parts[1])));
  const e = { number: last ? last.number + 1 : 1, prev: last ? last.hash : LOG_START, time, order: opened.id, key, result: openingHash(opened, S), reason, holders: [...holders] };
  return { ...e, hash: logHash(e) };
}
export function logProblem(entries) { // '' when the chain is whole
  let prev = LOG_START;
  for (const [i, e] of entries.entries()) {
    try { if (e.number !== i + 1 || e.prev !== prev || logHash(e) !== e.hash) return `The log is not whole at entry ${i + 1}.`; } catch { return `Entry ${i + 1} of the log cannot be read.`; }
    prev = e.hash;
  }
  return '';
}

// ---- an order ----
// { shape, key, deadline, to, out, fee, root, nf, cm, notes, record, R, disclosure, proof }. key: the tag of the disclosure key. to: the 0x address
// of a withdrawal or null. Amounts in gwei. The bytes have one form and, for each shape, one length:
//   version 1 | shape 1 | key 4 | deadline 8 | to 20 | out 8 | fee 8 | root 32 | nf | cm | notes | record | R 64 | disclosure | proof 256
const VERSION = 1;
const HEAD = 50;
export const orderBytes = (shape) => { const { nIn, nOut } = SHAPES[shape]; return HEAD + 32 * (1 + nIn + nOut) + NOTE_BYTES * nOut + RECORD_BYTES[shape] + 64 + 32 * disclosureSize(shape) + 256; };
const NOWHERE = new Uint8Array(20);
export function encodeOrder(o) {
  const b = concat(Uint8Array.of(VERSION, SHAPES[o.shape].id), fromHex(o.key, 4), num(o.deadline, 8), o.to ? fromHex(o.to, 20) : NOWHERE, num(o.out, 8), num(o.fee, 8),
    f32(o.root), ...o.nf.map(f32), ...o.cm.map(f32), ...o.notes, o.record, ...o.R.map(f32), ...o.disclosure.map(f32), o.proof);
  if (b.length !== orderBytes(o.shape)) throw new Error('an order that is not complete');
  return b;
}
// Reads bytes one after the other and insists on the one form.
function reader(b) {
  let o = 0;
  const bytes = (n) => { if (o + n > b.length) refuse('form', 'These bytes cannot be read.'); o += n; return b.slice(o - n, o); };
  return {
    bytes,
    count: (n) => Number(toBig(bytes(n))),
    big: (n) => toBig(bytes(n)),
    field: () => { const v = toBig(bytes(32)); if (v >= R) refuse('form', 'A number is not written in its one form.'); return v; },
    list: (n, f) => Array.from({ length: n }, f),
    end: () => { if (o !== b.length) refuse('form', 'These bytes cannot be read.'); },
    get at() { return o; },
  };
}
export function decodeOrder(b, chainId) { // chainId: kept with the order, for openNote and openRecord
  const shape = b instanceof Uint8Array && b[0] === VERSION ? SHAPE_OF[b[1]] : undefined;
  if (!shape || b.length !== orderBytes(shape)) refuse('form', 'This order cannot be read.');
  const { nIn, nOut } = SHAPES[shape];
  const r = reader(b.slice(2));
  const o = { shape, ...(chainId && { chainId }), key: toHex(r.bytes(4)), deadline: r.count(8), to: r.bytes(20), out: r.big(8), fee: r.big(8), root: r.field(), nf: r.list(nIn, r.field), cm: r.list(nOut, r.field), notes: r.list(nOut, () => r.bytes(NOTE_BYTES)), record: r.bytes(RECORD_BYTES[shape]), R: [r.field(), r.field()], disclosure: r.list(disclosureSize(shape), r.field), proof: r.bytes(256) };
  r.end();
  o.to = o.to.some(Boolean) ? toHex(o.to) : null;
  if (!isCount(o.deadline)) refuse('form', 'This order cannot be read.');
  return o;
}

// Everything in an order that is not a public signal itself. R and the disclosure record are in the signal `rec`.
export const extOf = (o, chainId) => BigInt(keccak('\x19OysBio shielded order v1\n', num(chainId, 32), fromHex(VAULT, 20), Uint8Array.of(SHAPES[o.shape].id), fromHex(o.key, 4), num(o.deadline, 8), o.to ? fromHex(o.to, 20) : NOWHERE, num(o.out, 8), num(o.fee, 8), fromHex(keccak(...o.notes, o.record), 32))) % R;
// The public signals, in the order of the circuit. The service works them out itself, with the disclosure key of its own book.
export const signalsOf = (o, { chainId, K }) => [o.root, ...o.nf, ...o.cm, o.out, o.fee, extOf(o, chainId), disclosureDigest(K, o)];
// The number of an order: of what it says, not of its proof, which anybody can rewrite into another valid one.
const idOf = (shape, signals) => keccak('OysBio shielded order id v1\n', Uint8Array.of(SHAPES[shape].id), ...signals.map(f32));
export const orderId = (o, ctx) => idOf(o.shape, signalsOf(o, ctx));

// What can be checked without the book (SPEC section 6, 1 and 3). Throws with a text a person can read. Left for the book: the root, the
// nullifiers that were used before, a contract as the receiver, the blocked list, the amount of the pool, and the proof (checkProof).
export function checkOrder(o, { chainId, K, now }) {
  network(chainId);
  if (o.key !== disclosureTag(K)) refuse('key', 'The disclosure key was replaced. Load the page again.');
  if (o.deadline < now) refuse('expired', 'This order has expired. Make it again.');
  if (o.deadline > now + LIMITS.maxValid) refuse('order', 'An order can be valid for at most 15 minutes.');
  if (o.fee !== priceOf(o.shape, o.out, chainId, now)) refuse('fee', 'The price of this order is not right. Load the page again.');
  if ((o.out > 0n) !== !!o.to) refuse('order', 'A withdrawal needs an amount and an address.');
  if (o.to && (o.out < LIMITS.minWithdraw || o.to === VAULT || BigInt(o.to) <= 0xffffn)) refuse('order', 'This withdrawal is not possible.');
  if (new Set(o.nf).size !== o.nf.length) refuse('twice', 'This order spends the same coins twice.');
  return o;
}

// ---- building an order ----
// the numbers below n in a random order
function shuffled(n) {
  const list = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    let x;
    do [x] = randomBytes(1); while (x >= 256 - (256 % (i + 1)));
    const j = x % (i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
// Which notes to spend for `need` gwei, at most `max` of them: null when they do not reach. Free places are filled with the smallest notes:
// it costs nothing, nobody sees it, and there are fewer small ones afterwards.
export function chooseNotes(notes, need, max) {
  const up = [...notes].sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : a.pos - b.pos));
  const one = up.find((n) => n.v >= need);
  const chosen = one ? [one] : [];
  let sum = one ? one.v : 0n;
  for (let i = up.length - 1; sum < need && i >= 0 && chosen.length < max; i--) { chosen.push(up[i]); sum += up[i].v; }
  if (sum < need) return null;
  for (const n of up) { if (chosen.length >= max) break; if (!chosen.includes(n)) chosen.push(n); }
  return chosen;
}
// keys: of keysFrom. spend: [{ v, rnd, pos, path }] with paths to `root`. pay: [{ pk, E, v, memo, address }], address when the receiver was found by
// his 0x address. out, to: a withdrawal. Returns { order, input, signals, id }: input goes to the prover, then withProof.
// What is not paid comes back to the wallet as change. The places of the outputs are random.
// at: the time of the service, for the price
export function buildOrder({ keys, K, root, spend, pay = [], out = 0n, to = null, deadline, shape, at = Math.floor(Date.now() / 1000) }) {
  const { chainId } = keys;
  shape ??= spend.length <= SHAPES.S.nIn && pay.length < SHAPES.S.nOut ? 'S' : 'L';
  const { nIn, nOut } = SHAPES[shape];
  const fee = priceOf(shape, out, chainId, at);
  if (!spend.length || spend.length > nIn) refuse('spend', `At most ${nIn} notes can be spent at once.`);
  if (pay.length > nOut - 1) refuse('order', `At most ${nOut - 1} recipients in one order.`);
  if (!isGwei(out) || (out > 0n) !== !!to) refuse('order', 'A withdrawal needs an amount and an address.');
  for (const p of pay) {
    if (!goodPk(p.pk) || !goodX(p.E)) refuse('address', 'This private address cannot be used.');
    if (!isGwei(p.v) || !p.v) refuse('order', 'An amount has to be above 0.');
  }
  if (new Set(spend.map((s) => s.pos)).size !== spend.length) refuse('twice', 'This order spends the same coins twice.');
  const inputs = spend.map((s) => {
    const cm = commitment(s.v, keys.pk, s.rnd);
    if (!isGwei(s.v) || !s.v || !isCount(s.pos, 2 ** DEPTH - 1) || s.path.length !== DEPTH || foldPath(cm, s.pos, s.path) !== root) refuse('spend', 'This wallet has to read the latest transfers first.');
    return { ...s, nf: nullifier(keys.nk, cm, s.pos) };
  });
  while (inputs.length < nIn) { // an empty input looks like the others
    const rnd = wide(randomBytes(64));
    inputs.push({ v: 0n, rnd, pos: 0, path: Array(DEPTH).fill(0n), nf: nullifier(keys.nk, commitment(0n, keys.pk, rnd), 0) });
  }
  const change = inputs.reduce((n, s) => n + s.v, 0n) - pay.reduce((n, p) => n + p.v, 0n) - out - fee;
  if (change < 0n) refuse('balance', 'The private balance is too small.');

  const places = shuffled(nOut), seed = randomBytes(32);
  const all = [...pay, ...(change ? [{ pk: keys.pk, E: keys.E, v: change }] : [])];
  while (all.length < nOut) all.push({ pk: wide(randomBytes(64)), E: null, v: 0n }); // an empty output: nobody can open it
  const outputs = [];
  all.forEach((o, n) => { const i = places[n]; outputs[i] = { ...o, rnd: rndOf(seed, i), output: i }; });
  const order = { shape, chainId, key: disclosureTag(K), deadline, to: to ? to.toLowerCase() : null, out, fee, root, nf: inputs.map((s) => s.nf), cm: outputs.map((o) => commitment(o.v, o.pk, o.rnd)) };
  const nfs = nfHash(order.nf);
  // The message of an empty output is a real one too, for a key that is thrown away: random bytes would be no point of the curve in half
  // of the cases, and everybody could see that.
  order.notes = outputs.map((o, i) => {
    const fake = randomBytes(32);
    const from = o.E ? { secret: keys.f, key: keys.F } : { secret: fake, key: x25519.getPublicKey(fake) };
    return noiseSeal({ to: o.E ?? x25519.getPublicKey(randomBytes(32)), from, prologue: notePrologue(chainId, nfs, order.cm[i], i), text: o.E ? concat(num(o.v, 8), f32(o.rnd), fromHex(keys.owner, 20), memoBytes(o.memo)) : randomBytes(84) });
  });
  order.record = sealRecord(keys.ovk, order, seed, pay.map((p, n) => ({ ...p, output: places[n] })).sort((a, b) => a.output - b.output));
  const { e, ...sealed } = sealDisclosure(K, order.nf[0], disclosureText({ sender: keys.pk, spent: inputs, outputs }));
  Object.assign(order, sealed);
  const signals = signalsOf(order, { chainId, K });
  const input = {
    root, nf: order.nf, cm: order.cm, out, fee, ext: signals.at(-2), rec: signals.at(-1), sk: keys.sk,
    inV: inputs.map((s) => s.v), inRnd: inputs.map((s) => s.rnd), inPos: inputs.map((s) => BigInt(s.pos)), inPath: inputs.map((s) => s.path),
    outV: outputs.map((o) => o.v), outPk: outputs.map((o) => o.pk), outRnd: outputs.map((o) => o.rnd), e, K,
  };
  return { order, input, signals, id: idOf(shape, signals) };
}
// proof: what snarkjs returns. 256 bytes: A.x A.y | B.x B.y, each as its two parts (c0, c1) | C.x C.y
export const proofBytes = (proof) => concat(...[proof.pi_a[0], proof.pi_a[1], ...proof.pi_b[0], ...proof.pi_b[1], proof.pi_c[0], proof.pi_c[1]].map((v) => f32(BigInt(v))));
export const withProof = (order, proof) => ({ ...order, proof: proofBytes(proof) });

// ---- the check of a proof: Groth16 on bn254, without snarkjs ----
const { G1, G2 } = { G1: bn254.G1.ProjectivePoint, G2: bn254.G2.ProjectivePoint };
const { Fp, Fp2, Fp12, Fr } = bn254.fields;
// A point from its coordinates, or null: each below p (so a point has one form), on the curve, in the subgroup, not the one at infinity.
function g1Point(x, y) {
  if (x >= Fp.ORDER || y >= Fp.ORDER || (x === 0n && y === 0n)) return null;
  try { const p = G1.fromAffine({ x, y }); p.assertValidity(); return p; } catch { return null; } // bn254 G1 is the whole curve
}
function g2Point([x0, x1, y0, y1]) {
  if ([x0, x1, y0, y1].some((v) => v >= Fp.ORDER) || !(x0 || x1 || y0 || y1)) return null;
  try { const p = G2.fromAffine({ x: { c0: x0, c1: x1 }, y: { c0: y0, c1: y1 } }); p.assertValidity(); return p; } catch { return null; } // asks for the subgroup too
}
// Prepares a verification key (the JSON of snarkjs) once; keep the result. nPublic is checked against the shape.
export function prepareKey(vk, shape) {
  const { nIn, nOut } = SHAPES[shape];
  const n = nIn + nOut + 5;
  const big = (list) => list.map((v) => BigInt(v));
  const g1 = (p) => (BigInt(p[2]) === 1n && g1Point(...big(p.slice(0, 2)))) || refuse('vkey', 'This verification key cannot be used.');
  const g2 = (p) => (BigInt(p[2][0]) === 1n && BigInt(p[2][1]) === 0n && g2Point([...big(p[0]), ...big(p[1])])) || refuse('vkey', 'This verification key cannot be used.');
  if (vk.protocol !== 'groth16' || vk.curve !== 'bn128' || vk.nPublic !== n || vk.IC.length !== n + 1) refuse('vkey', 'This verification key is not for this shape.');
  const [alpha, beta, gamma, delta, ic] = [g1(vk.vk_alpha_1), g2(vk.vk_beta_2), g2(vk.vk_gamma_2), g2(vk.vk_delta_2), vk.IC.map(g1)];
  // A key to which nobody has contributed has delta = gamma = the generator. Anybody can make proofs of anything for it.
  if (delta.equals(gamma) || delta.equals(G2.BASE) || delta.equals(gamma.negate())) refuse('vkey', 'This verification key has no contribution in it.');
  const pre = (q) => bn254.utils.calcPairingPrecomputes(q);
  const a = alpha.negate().toAffine();
  return { n, first: ic[0], sum: precomputeMSMUnsafe(G1, Fr, ic.slice(1), 8), gamma: pre(gamma), delta: pre(delta), alphaBeta: bn254.millerLoopBatch([[pre(beta), a.x, a.y]]) };
}
// Is this a proof for these public signals? signals: bigint; proof: 256 bytes. Never throws for a wrong proof.
//   e(A, B) = e(alpha, beta) * e(sum of signals * IC, gamma) * e(C, delta)
export function checkProof(key, signals, proof) {
  if (!Array.isArray(signals) || signals.length !== key.n || !signals.every(isField)) return false; // below r: n and n + r would be the same proof
  if (!(proof instanceof Uint8Array) || proof.length !== 256) return false;
  const c = Array.from({ length: 8 }, (_, i) => toBig(proof.slice(32 * i, 32 * i + 32)));
  const A = g1Point(c[0], c[1]), C = g1Point(c[6], c[7]);
  const B = A && C && g2Point(c.slice(2, 6));
  if (!B) return false;
  const sum = key.first.add(key.sum(signals));
  if (sum.equals(G1.ZERO)) return false;
  const pair = (p, q) => { const { x, y } = p.toAffine(); return [q, x, y]; };
  const f = bn254.millerLoopBatch([pair(A, bn254.utils.calcPairingPrecomputes(B)), pair(sum.negate(), key.gamma), pair(C.negate(), key.delta)]);
  return Fp12.eql(Fp12.finalExponentiate(Fp12.mul(f, key.alphaBeta)), Fp12.ONE);
}

// ---- the registration: which private address belongs to a 0x address (EIP-712) ----
const fields = (list) => list.map(([name, type]) => ({ name, type }));
const DOMAIN = fields([['name', 'string'], ['version', 'string'], ['chainId', 'uint256'], ['verifyingContract', 'address']]);
const REGISTRATION = fields([['action', 'string'], ['owner', 'address'], ['payKey', 'bytes32'], ['viewKey', 'bytes32'], ['fromKey', 'bytes32'], ['number', 'uint32'], ['time', 'uint64']]);
// entry: { owner, pk, E, F, number, time, signature }. number only goes up; use the number of the keys (keyText).
export const registrationData = ({ owner, pk, E, F, number, time }, chainId) => ({
  types: { EIP712Domain: DOMAIN, PrivateAddress: REGISTRATION }, primaryType: 'PrivateAddress',
  domain: { name: 'OysBio Private Transactions', version: '2', chainId: network(chainId).chainId, verifyingContract: VAULT },
  message: { action: 'Let others pay this wallet privately. This pays nothing and opens nothing.', owner: getAddress(owner), payKey: toHex(f32(pk)), viewKey: toHex(E), fromKey: toHex(F), number: String(number), time: String(time) },
});
export const registrationHash = (entry, chainId) => hashTypedData(registrationData(entry, chainId));
// The device of every sender asks this before it pays: a server that puts another key there is caught. '' when the entry is good.
export function registrationProblem(entry, chainId) {
  const bad = 'The private address of this wallet cannot be used: its signature is not right.';
  try {
    if (!/^0x[0-9a-f]{40}$/.test(entry.owner) || !goodPk(entry.pk) || !goodX(entry.E) || !goodX(entry.F) || !isCount(entry.number, 0xffffffff) || entry.number < 1 || !isCount(entry.time)) return bad;
    return signerOf(registrationHash(entry, chainId), entry.signature) === entry.owner ? '' : bad;
  } catch {
    return bad;
  }
}
export const REGISTRATION_BYTES = 193;
export const encodeRegistration = (r) => concat(fromHex(r.owner, 20), f32(r.pk), r.E, r.F, num(r.number, 4), num(r.time, 8), fromHex(r.signature, 65));
export function decodeRegistration(b) { // the form only; then registrationProblem
  if (b.length !== REGISTRATION_BYTES) refuse('form', 'This registration cannot be read.');
  const r = reader(b);
  return { owner: toHex(r.bytes(20)), pk: r.field(), E: r.bytes(32), F: r.bytes(32), number: r.count(4), time: r.count(8), signature: toHex(r.bytes(65)) };
}
// The small proof of work of a registration: SHA-256 over its hash and 8 bytes has to begin with `bits` zero bits.
export function workDone(hash, nonce, bits = LIMITS.workBits) {
  const h = sha256(concat('OysBio shielded registration work v1\n', fromHex(hash, 32), nonce));
  return nonce.length === 8 && Math.clz32(((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) >= bits;
}
// Tries `tries` numbers from `from` on; returns the 8 bytes or null. In pieces, so that a page can go on in between.
export function findWork(hash, from = 0, tries = 50_000, bits = LIMITS.workBits) {
  for (let i = from; i < from + tries; i++) { const n = num(i, 8); if (workDone(hash, n, bits)) return n; }
  return null;
}
// While many orders wait, the service asks for such a calculation with an order too. The hash it is done for (workDone, findWork): over all
// bytes of the order, with its proof, and the hour by the clock of the service.
export const orderWorkHash = (bytes, time) => toHex(sha256(concat('OysBio shielded order work v1\n', sha256(bytes), num(Math.floor(time / 3600), 8))));

// ---- notes the validators make themselves: everything in them is public, only not when they are spent ----
// source 1: a deposit (ref: the transaction, place: its place in it); 2: an amount that waited for a registration (ref: the hash of the registration)
export const SOURCES = { deposit: 1, waiting: 2 };
export function publicNote({ chainId, source, ref, place = 0, pk, v }) {
  const rnd = BigInt(keccak('OysBio shielded public note v1\n', num(network(chainId).chainId, 32), fromHex(VAULT, 20), Uint8Array.of(source), fromHex(ref, 32), num(place, 4))) % R;
  return { v, pk, rnd, cm: commitment(v, pk, rnd) };
}

// ---- the feed: what every wallet reads, page by page ----
// A page: version 1 | chain ID 4 | number 4 | entries 2, then the entries one behind the other:
//   1 order S, 2 order L: kind 1 | time 4 | out 8 | to 20 | nf | cm | notes | record
//   3 note of the validators: kind 1 | time 4 | source 1 | owner 20 | v 8 | pk 32 | ref 32 | place 4 | cm 32
//   4 claim of a balance of version 1: kind 1 | time 4 | cm 32 | note 180. Who claimed and how much is sealed.
// The first leaf of a page is the first leaf of its first entry. Its SHA-256 belongs into what the validators sign.
const PAGE_HEAD = 11;
export const ENTRY_BYTES = { S: 33 + 32 * 4 + NOTE_BYTES * 2 + RECORD_BYTES.S, L: 33 + 32 * 36 + NOTE_BYTES * 32 + RECORD_BYTES.L, note: 134, claim: 37 + NOTE_BYTES };
const leavesIn = (e) => (e.shape ? e.cm.length : 1);
export const entryOf = (order, time) => ({ shape: order.shape, time, out: order.out, to: order.to, nf: order.nf, cm: order.cm, notes: order.notes, record: order.record });
export function encodePage({ chainId, number, entries }) {
  if (entries.reduce((n, e) => n + leavesIn(e), 0) > PAGE) throw new Error('too many leaves for a page');
  return concat(Uint8Array.of(1), num(chainId, 4), num(number, 4), num(entries.length, 2), ...entries.flatMap((e) => (e.shape
    ? [Uint8Array.of(SHAPES[e.shape].id), num(e.time, 4), num(e.out, 8), e.to ? fromHex(e.to, 20) : NOWHERE, ...e.nf.map(f32), ...e.cm.map(f32), ...e.notes, e.record]
    : e.claim ? [Uint8Array.of(4), num(e.time, 4), f32(e.cm), e.note]
    : [Uint8Array.of(3), num(e.time, 4), Uint8Array.of(e.source), fromHex(e.owner, 20), num(e.v, 8), f32(e.pk), fromHex(e.ref, 32), num(e.place, 4), f32(e.cm)])));
}
// { chainId, number, entries }, each entry with `first`, the place of its first leaf in the tree.
export function decodePage(b, { chainId, number } = {}) {
  const r = reader(b);
  const bad = () => refuse('form', 'This page of the feed cannot be read.');
  if (r.count(1) !== 1) bad();
  const page = { chainId: r.count(4), number: r.count(4), entries: [] };
  if ((chainId !== undefined && page.chainId !== chainId) || (number !== undefined && page.number !== number)) bad();
  let at = page.number * PAGE;
  for (let n = r.count(2); n > 0; n--) {
    const kind = r.count(1), time = r.count(4), shape = SHAPE_OF[kind];
    let e;
    if (shape) {
      const { nIn, nOut } = SHAPES[shape];
      e = { shape, chainId: page.chainId, time, out: r.big(8), to: r.bytes(20), nf: r.list(nIn, r.field), cm: r.list(nOut, r.field), notes: r.list(nOut, () => r.bytes(NOTE_BYTES)), record: r.bytes(RECORD_BYTES[shape]) };
      e.to = e.to.some(Boolean) ? toHex(e.to) : null;
      if ((e.out > 0n) !== !!e.to) bad();
    } else if (kind === 3) {
      e = { time, source: r.count(1), owner: toHex(r.bytes(20)), v: r.big(8), pk: r.field(), ref: toHex(r.bytes(32)), place: r.count(4), cm: r.field() };
      if (!Object.values(SOURCES).includes(e.source) || !e.v) bad();
    } else if (kind === 4) e = { claim: true, time, cm: r.field(), note: r.bytes(NOTE_BYTES) };
    else bad();
    page.entries.push({ ...e, first: at });
    at += leavesIn(e);
    if (at > (page.number + 1) * PAGE) bad();
  }
  r.end();
  return page;
}
export const pageDigest = (bytes) => toHex(sha256(bytes));
export const pageLeaves = (page) => page.entries.flatMap((e) => (e.shape ? e.cm : [e.cm]));
// The entry that a place of the tree belongs to, for the places of an opened order; null for an empty place.
export const entryAt = (page, place) => page.entries.find((e) => place >= e.first && place < e.first + leavesIn(e)) ?? null;
// the one-time keys of a page, for sharedSecrets
export const pagePoints = (page) => page.entries.flatMap((e) => (e.shape ? e.notes : e.claim ? [e.note] : []).map((n) => n.slice(0, 32)));

// Reads one page with the keys or the viewing key of a wallet. known: Map from nullifier to note, with everything this wallet has found so
// far; new notes are added to it, so read the pages in their order. shared: sharedSecrets(view.x, pagePoints(page)), without it everything is
// worked out here, slowly. Returns { notes, spent, sent, claimed }:
//   notes: what came in: { pos, v, rnd, cm, nf, time, memo, from, change } (change: from an order of this wallet; source and ref for a deposit;
//          claim: a balance of version 1)
//   spent: the notes of this wallet that an order of this page has used;  sent: its orders: { first, time, out, to, spent, lines }
//   claimed: how many notes of a claim are for this wallet, also those of 0, which are no notes of its balance
export function scanPage(view, page, known = new Map(), shared = undefined) {
  const out = { notes: [], spent: [], sent: [], claimed: 0 };
  const found = (n) => { const note = { ...n, nf: nullifier(view.nk, n.cm, n.pos) }; known.set(note.nf, note); out.notes.push(note); };
  let k = 0;
  for (const e of page.entries) {
    if (e.claim) {
      const s = shared?.[k++];
      const n = s === null ? null : readClaimNote(view, { chainId: page.chainId, cm: e.cm, note: e.note }, { shared: s });
      if (n) out.claimed += 1;
      if (n?.v) found({ pos: e.first, cm: e.cm, time: e.time, change: false, claim: true, ...n });
      continue;
    }
    if (!e.shape) {
      if (e.pk !== view.pk) continue;
      const n = publicNote({ ...e, chainId: page.chainId });
      if (n.cm === e.cm) found({ pos: e.first, v: n.v, rnd: n.rnd, cm: n.cm, time: e.time, memo: '', from: null, source: e.source, ref: e.ref, owner: e.owner, change: false });
      continue;
    }
    const spent = e.nf.map((nf) => known.get(nf)).filter(Boolean);
    const lines = spent.length ? openRecord(view, e) : null;
    const nfs = nfHash(e.nf);
    e.cm.forEach((cm, i) => {
      const s = shared?.[k++];
      if (s === null) return;
      const n = openNote(view, e, i, { shared: s, nfs });
      if (n) found({ pos: e.first + i, cm, time: e.time, change: !!lines && !lines.some((l) => l.output === i), ...n });
    });
    if (spent.length) {
      out.spent.push(...spent);
      out.sent.push({ first: e.first, time: e.time, out: e.out, to: e.to, spent, lines });
    }
  }
  return out;
}
