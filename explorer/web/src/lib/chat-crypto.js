// OysBio Chat: chat keys and locked messages (app.oys.bio/chat, contracts/src/OysBioChat.sol, docs/chat.md).
//
// Keys. A wallet signs one fixed text (keyText); the signature is the only seed. From it come an X25519 key (key exchange),
// an Ed25519 key (the sender's signature inside a message) and an ML-KEM-768 key (a second, newer key exchange beside
// X25519). The public parts form the key bundle that an address publishes with OysBioChat.setKey:
//   0x01 | X25519 public (32) | Ed25519 public (32) | ML-KEM-768 public (1184)          = 1,249 bytes
//
// Messages. Every message has one size (ENVELOPE bytes), whatever its text, and is locked twice: for the receiver and for
// the sender, so both can read it later from the chain and nobody else can.
//   head:  0x01 | 2 (slots) | ephemeral X25519 public (32) | nonce (24)                            58 bytes
//   slot:  view tag (2) | ML-KEM-768 ciphertext (1088) | wrapped message key (32 + 16)       2 x 1,138 bytes
//   body:  XChaCha20-Poly1305 of the padded text under the message key (2,048 + 16), with head and slots as
//          associated data                                                                    2,064 bytes
// The key that unwraps a slot needs both shared secrets: X25519 (ephemeral key and the slot owner's key) and ML-KEM-768
// (encapsulated to the slot owner's key). The view tag (2 bytes from the X25519 secret) lets an app skip slots that are not
// its own without the slower ML-KEM step. Slots are in random order and name nobody.
//   padded text: length (2) | JSON (sender, receiver, text, kind, time, reply) | Ed25519 signature (64) | random fill
// The signature covers the JSON, which names sender and receiver: a message copied into another envelope or posted by
// another account is shown as such (checkFrom).
//
// Nothing here talks to the network or to a wallet: chat-client.js does that.
import { x25519, ed25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ml_kem768 } from '@noble/post-quantum/ml-kem';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { keccak_256 } from '@noble/hashes/sha3';
import { xchacha20poly1305, chacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes, concatBytes, utf8ToBytes, bytesToHex, hexToBytes } from '@noble/hashes/utils';

export const VERSION = 1;
export const KEY_BYTES = 1 + 32 + 32 + 1184;
export const SLOT_BYTES = 2 + 1088 + 48;
export const HEAD_BYTES = 1 + 1 + 32 + 24;
export const BODY_BYTES = 2048;
export const SLOTS = 2;
export const ENVELOPE = HEAD_BYTES + SLOTS * SLOT_BYTES + BODY_BYTES + 16;
// what the JSON of one message may hold at most (the length field, the signature and the JSON fill BODY_BYTES)
export const MAX_JSON = BODY_BYTES - 2 - 64;
export const MAX_TEXT = 1500; // bytes of UTF-8; the rest of the JSON is room for the addresses, time, kind and reply
// 'waiting': a private message to an address that had no chat key yet, locked for its sender alone until it can be handed over
// (chat-client.js, sendWaiting and deliverWaiting)
export const KINDS = new Set(['text', 'pay', 'private-transfer', 'waiting']);

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const DOMAIN_SIGN = utf8ToBytes('oysbio-chat-v1 message');
const ZERO12 = new Uint8Array(12);
const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);
const strip0x = (h) => (typeof h === 'string' && h.startsWith('0x') ? h.slice(2) : h);
export const toHex = (b) => '0x' + bytesToHex(b);
export const fromHex = (h) => {
  const s = strip0x(String(h || ''));
  if (s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Error('not hex');
  return hexToBytes(s);
};

// The fixed text a wallet signs to open its chat keys. The same text gives the same keys on every device. It names both
// sites that ask for it (Chat on app.oys.bio, the Messages tab on explorer.oys.bio) and what the signature gives away
// (final audit 21 Dec 2026, L4; the earlier text named app.oys.bio alone, so the keys of that text are other keys).
export function keyText(address) {
  if (!isAddr(address)) throw new Error('keyText: address');
  return [
    'OysBio Chat key',
    '',
    'Sign this text to open your chat on this device. It costs nothing and sends no transaction.',
    'Sign it only on app.oys.bio or explorer.oys.bio: a site that has this signature can read your messages and write in your name.',
    '',
    `Address: ${address.toLowerCase()}`,
    `Version: ${VERSION}`,
  ].join('\n');
}

// The same signature written another way is the same signature: v as 0/1 or 27/28, and s or n-s (internal review 22 Dec 2026, WF6).
// Everything is brought to v = 27/28 and the low s before the keys are made, so every wallet gives one key for one account.
export function canonicalSignature(sig) {
  const out = Uint8Array.from(sig);
  let v = out[64];
  if (v < 27) v += 27;
  if (v !== 27 && v !== 28) throw new Error('This is not a wallet signature.');
  const s = BigInt('0x' + bytesToHex(out.slice(32, 64)));
  const n = secp256k1.CURVE.n;
  if (s === 0n || s >= n) throw new Error('This is not a wallet signature.');
  if (s > n / 2n) {
    out.set(hexToBytes((n - s).toString(16).padStart(64, '0')), 32);
    v = v === 27 ? 28 : 27;
  }
  out[64] = v;
  return out;
}

// The account that signed the fixed text of `address` (personal_sign form), recovered from the signature (internal review 22 Dec 2026, WF6).
export function signerOf(signature, address) {
  const raw = fromHex(signature);
  if (raw.length !== 65) throw new Error('A wallet signature has 65 bytes.');
  const sig = canonicalSignature(raw);
  const text = utf8ToBytes(keyText(address));
  const hash = keccak_256(concatBytes(utf8ToBytes(`\x19Ethereum Signed Message:\n${text.length}`), text));
  const pub = secp256k1.Signature.fromCompact(bytesToHex(sig.slice(0, 64))).addRecoveryBit(sig[64] - 27).recoverPublicKey(hash).toRawBytes(false);
  return '0x' + bytesToHex(keccak_256(pub.slice(1)).slice(-20));
}

// signature (0x hex, 65 bytes) -> the keys of this wallet. With `address` the signature must come from that account: a
// signature of another account (or of another text) gives no keys (internal review 22 Dec 2026, WF6).
export function keysFrom(signature, address = null) {
  const raw = fromHex(signature);
  if (raw.length !== 65) throw new Error('A wallet signature has 65 bytes.');
  const sig = canonicalSignature(raw);
  if (address !== null && signerOf(signature, address) !== String(address).toLowerCase()) throw new Error('This signature is not from this account.');
  const okm = hkdf(sha256, sig, utf8ToBytes('oysbio-chat'), utf8ToBytes('keys v1'), 128);
  const x = okm.slice(0, 32);
  const e = okm.slice(32, 64);
  const kem = ml_kem768.keygen(okm.slice(64, 128));
  const X = x25519.getPublicKey(x);
  const E = ed25519.getPublicKey(e);
  const bundle = concatBytes(Uint8Array.of(VERSION), X, E, kem.publicKey);
  return { x, e, ks: kem.secretKey, X, E, K: kem.publicKey, bundle, bundleHex: toHex(bundle), hash: toHex(keccak_256(bundle)) };
}

export const sameKeys = (a, b) => !!a && !!b && a.bundleHex === b.bundleHex;

// key bundle (bytes or hex) -> its public parts, or an error for anything else
export function parseBundle(input) {
  const b = typeof input === 'string' ? fromHex(input) : input;
  if (!(b instanceof Uint8Array) || b.length !== KEY_BYTES || b[0] !== VERSION) throw new Error('This is not an OysBio chat key.');
  return { X: b.slice(1, 33), E: b.slice(33, 65), K: b.slice(65), hash: toHex(keccak_256(b)), bundle: b };
}
export const bundleHash = (input) => toHex(keccak_256(typeof input === 'string' ? fromHex(input) : input));

const equalBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// Can a message be locked for this key? Its X25519 part must give a shared secret (a zero or small-order point gives none;
// final audit 21 Dec 2026, L6). -> true | false; input: a bundle, its hex, or parseBundle() of it
// Its ML-KEM-768 part must pass the FIPS 203 modulus check (every 12-bit number below 3329; encapsulate refuses any other
// key) and its Ed25519 part must be a full-order point (a small-order key would let anyone sign as it; audit 24 Dec 2026).
export function usableBundle(input) {
  try {
    const P = input && input.X ? input : parseBundle(input);
    x25519.getSharedSecret(randomBytes(32), P.X);
    return kemKeyOk(P.K) && edKeyOk(P.E);
  } catch {
    return false;
  }
}
function kemKeyOk(K) {
  if (!(K instanceof Uint8Array) || K.length !== 1184) return false;
  for (let i = 0; i < 1152; i += 3) {
    const c0 = K[i] | ((K[i + 1] & 0x0f) << 8);
    const c1 = (K[i + 1] >> 4) | (K[i + 2] << 4);
    if (c0 >= 3329 || c1 >= 3329) return false;
  }
  return true;
}
function edKeyOk(E) {
  try {
    return !ed25519.ExtendedPoint.fromHex(E).isSmallOrder();
  } catch {
    return false;
  }
}
// A key bundle nobody holds: the second slot of a message for its sender alone.
function throwawayBundle() {
  const kem = ml_kem768.keygen(randomBytes(64));
  const X = x25519.getPublicKey(randomBytes(32));
  const E = ed25519.getPublicKey(randomBytes(32));
  return parseBundle(concatBytes(Uint8Array.of(VERSION), X, E, kem.publicKey));
}

function shuffle(list) {
  const r = randomBytes(list.length);
  for (let i = list.length - 1; i > 0; i--) {
    const j = r[i] % (i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// The bytes a text takes inside a locked message: as it stands in the JSON, so quotes, backslashes and line breaks count
// twice (final audit 21 Dec 2026, I3: the counter of the pages counts the same way).
export const textBytes = (text) => enc.encode(JSON.stringify(String(text ?? ''))).length - 2;

// The JSON of a message: short keys, sender and receiver in lower case; c: the chain id of the network it was written for
// (messages from before 21 Dec 2026 have none), so a copy posted on the other network is shown as such.
function bodyJson({ from, to, text, kind = 'text', re = null, at, x = null, chain = null }) {
  if (!isAddr(from) || !isAddr(to)) throw new Error('A message needs the sender and the receiver.');
  if (!KINDS.has(kind)) throw new Error('Unknown kind of message.');
  const t = String(text ?? '');
  if (textBytes(t) > MAX_TEXT) throw new Error(`A message has at most ${MAX_TEXT} bytes of text.`);
  if (re != null && !/^[0-9a-f]{32}$/.test(re)) throw new Error('A reply names a message by its id.');
  if (chain != null && !(Number.isSafeInteger(chain) && chain > 0)) throw new Error('A chain id is a positive whole number.');
  const o = { v: VERSION, f: from.toLowerCase(), t: to.toLowerCase(), m: t, k: kind, a: Math.floor(Number(at ?? Date.now() / 1000)) };
  if (chain != null) o.c = chain;
  if (re) o.r = re;
  if (x != null) o.x = x;
  const json = enc.encode(JSON.stringify(o));
  if (json.length > MAX_JSON) throw new Error('This message is too long.');
  return json;
}

// Lock one message. me: keysFrom() of the sender; toBundle: the receiver's published key (bytes or hex).
// -> envelope bytes (always ENVELOPE long)
export function seal({ me, from, to, toBundle, text, kind = 'text', re = null, at, x = null, chain = null }) {
  if (!me || !me.e || !me.bundle) throw new Error('Open your chat keys first.');
  const R = parseBundle(toBundle);
  if (!usableBundle(R)) throw new Error('This chat key cannot be used: it is not a key that anyone can open messages with.');
  const S0 = parseBundle(me.bundle);
  // a message for the sender alone (a waiting one, or a note to oneself) would carry the same view tag in both slots and so
  // stand out on the chain (final audit 21 Dec 2026, L2): the second slot is locked for a key made here and forgotten
  const S = equalBytes(R.bundle, S0.bundle) ? throwawayBundle() : S0;
  const json = bodyJson({ from, to, text, kind, re, at, x, chain });
  const sig = ed25519.sign(concatBytes(DOMAIN_SIGN, json), me.e);
  const plain = new Uint8Array(BODY_BYTES);
  plain.set(randomBytes(BODY_BYTES));
  plain[0] = json.length >> 8;
  plain[1] = json.length & 0xff;
  plain.set(json, 2);
  plain.set(sig, 2 + json.length);

  const eph = randomBytes(32);
  const EPH = x25519.getPublicKey(eph);
  const nonce = randomBytes(24);
  const head = concatBytes(Uint8Array.of(VERSION, SLOTS), EPH, nonce);
  const mk = randomBytes(32);
  const slots = shuffle([R, S]).map((P) => {
    const ss1 = x25519.getSharedSecret(eph, P.X);
    const view = hkdf(sha256, ss1, EPH, utf8ToBytes('oysbio-chat-v1 view'), 2);
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(P.K);
    const kek = hkdf(sha256, concatBytes(ss1, sharedSecret), concatBytes(EPH, P.X), utf8ToBytes('oysbio-chat-v1 wrap'), 32);
    const wrapped = chacha20poly1305(kek, ZERO12, head).encrypt(mk);
    return concatBytes(view, cipherText, wrapped);
  });
  // the body is bound to the head and to both slots: a changed byte anywhere spoils the whole message for everybody
  const body = xchacha20poly1305(mk, nonce, concatBytes(head, ...slots)).encrypt(plain);
  const out = concatBytes(head, ...slots, body);
  if (out.length !== ENVELOPE) throw new Error('envelope size');
  return out;
}

// Try to open an envelope with my keys. -> null (not for me, or not a message) or
//   { body: { v, f, t, m, k, a, r?, x? }, json, sig, id }    id: 32 hex characters, the same for every copy of a message
// The sender's signature is NOT checked here: checkFrom does that with the sender's published key.
export function open(envelope, me) {
  let b;
  try {
    b = typeof envelope === 'string' ? fromHex(envelope) : envelope;
  } catch {
    return null;
  }
  if (!(b instanceof Uint8Array) || b.length !== ENVELOPE || b[0] !== VERSION || b[1] !== SLOTS) return null;
  const head = b.slice(0, HEAD_BYTES);
  const EPH = b.slice(2, 34);
  const nonce = b.slice(34, 58);
  let ss1;
  try {
    ss1 = x25519.getSharedSecret(me.x, EPH);
  } catch {
    return null;
  }
  const view = hkdf(sha256, ss1, EPH, utf8ToBytes('oysbio-chat-v1 view'), 2);
  for (let i = 0; i < SLOTS; i++) {
    const s = b.subarray(HEAD_BYTES + i * SLOT_BYTES, HEAD_BYTES + (i + 1) * SLOT_BYTES);
    if (s[0] !== view[0] || s[1] !== view[1]) continue;
    try {
      const ss2 = ml_kem768.decapsulate(s.slice(2, 1090), me.ks);
      const kek = hkdf(sha256, concatBytes(ss1, ss2), concatBytes(EPH, me.X), utf8ToBytes('oysbio-chat-v1 wrap'), 32);
      const mk = chacha20poly1305(kek, ZERO12, head).decrypt(s.slice(1090));
      const plain = xchacha20poly1305(mk, nonce, b.slice(0, HEAD_BYTES + SLOTS * SLOT_BYTES)).decrypt(b.subarray(HEAD_BYTES + SLOTS * SLOT_BYTES));
      const n = (plain[0] << 8) | plain[1];
      if (n < 2 || n > MAX_JSON) return null;
      const json = plain.slice(2, 2 + n);
      const sig = plain.slice(2 + n, 2 + n + 64);
      const body = JSON.parse(dec.decode(json));
      if (!body || body.v !== VERSION || !isAddr(body.f) || !isAddr(body.t) || typeof body.m !== 'string' || !KINDS.has(body.k) || !Number.isSafeInteger(body.a)) return null;
      if (body.r != null && !/^[0-9a-f]{32}$/.test(body.r)) return null;
      if (body.c != null && !(Number.isSafeInteger(body.c) && body.c > 0)) return null;
      return { body, json, sig, id: bytesToHex(sha256(sig)).slice(0, 32) };
    } catch {
      // another slot may still be mine (a message to myself has two)
    }
  }
  return null;
}

// Is the opened message really signed by the key that the sender published (senderBundle: one of the sender's keys)?
export function signedBy(opened, senderBundle) {
  try {
    const P = parseBundle(senderBundle);
    if (!edKeyOk(P.E)) return false;
    return ed25519.verify(opened.sig, concatBytes(DOMAIN_SIGN, opened.json), P.E);
  } catch {
    return false;
  }
}

// What an app shows about who sent an opened message.
//   onChain: { from, to } of the Message event (normal chat), or null for a sealed message
//   me: my address; senderKeys: the keys the sender published, newest first: bundles, or { key, block } with the block it
//     was published in. A key that was replaced proves only messages from blocks before the key that replaced it, so a
//     signature that leaked with an old key writes nothing new (final audit 21 Dec 2026, L4).
//   block: the block the message is in (null: not known, every key counts); chain: the chain id of this network (null: not
//     known)
// -> 'ok' | 'unsigned' (signature does not fit any of the sender's keys) | 'copied' (the chain's sender or receiver is someone
//    else than the message names) | 'network' (written for another network and posted here again) | 'not-mine' (a sealed
//    message that names neither me as receiver nor as sender)
export function checkFrom(opened, { onChain = null, me, senderKeys = [], block = null, chain = null }) {
  const { f, t, c } = opened.body;
  const mine = String(me || '').toLowerCase();
  if (onChain) {
    if (onChain.from.toLowerCase() !== f || onChain.to.toLowerCase() !== t) return 'copied';
  } else if (f !== mine && t !== mine) return 'not-mine';
  if (c != null && chain != null && c !== chain) return 'network';
  const valid = senderKeys.filter((k, i) => {
    if (typeof k === 'string' || k instanceof Uint8Array || block == null || i === 0) return true;
    const newer = senderKeys[i - 1];
    return !(newer && Number.isSafeInteger(newer.block)) || block < newer.block;
  });
  if (!valid.some((k) => signedBy(opened, typeof k === 'string' || k instanceof Uint8Array ? k : k.key))) return 'unsigned';
  return 'ok';
}

// The same message can be on the chain more than once: anyone can post a copy of a sealed envelope again (it is public),
// and a relay batch can go twice. Per id one copy counts: one with a good signature before one without, then the first one
// on the chain, so a copy posted later never moves a message down a conversation or hides the real one (final audit
// 21 Dec 2026, M2 and L1). The kept copy has again: true when another copy was seen.
// map: Map id -> message (changed in place and returned); found: messages as the pages hold them
export function mergeCopies(map, found) {
  const better = (a, b) => ((a.check === 'ok') !== (b.check === 'ok') ? a.check === 'ok'
    : a.block !== b.block ? a.block < b.block : (a.log || 0) <= (b.log || 0));
  for (const x of found) {
    if (!x || !x.id) continue;
    const old = map.get(x.id);
    if (!old) { map.set(x.id, x); continue; }
    if (old.tx === x.tx && old.log === x.log) continue;
    map.set(x.id, { ...(better(old, x) ? old : x), again: true });
  }
  return map;
}

// The text of a message, safe to show as text (never as HTML). Line breaks stay; other control characters go.
// Audit AH-4 (26 Dec 2026): invisible characters that no script needs go as well (C1 controls, soft hyphen, Mongolian vowel
// separator, zero-width space, word joiner and the invisible operators, byte order mark), so a text cannot hide characters
// inside an address or a word. Joiners (U+200C, U+200D: emoji and many scripts) and direction marks (U+200E, U+200F, U+061C:
// Arabic and Hebrew) stay; the direction overrides and isolates go, as before.
export const cleanText = (s) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u180e\u200b\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
// The time a message names (its sender's word only, never checked) as the pages show it. Audit AH-3 (26 Dec 2026): never more
// than five minutes after now, so a sender cannot date a message in the future (a time far ahead was "Invalid Date", and the
// day breaks of a thread follow the time); not below 0. Older times stay: a message handed over later keeps when it was written.
export const FUTURE_SKEW = 300;
export const boundAt = (a, now = Date.now() / 1000) => {
  const t = Math.floor(Number(a));
  return Number.isFinite(t) ? Math.max(0, Math.min(t, Math.floor(now) + FUTURE_SKEW)) : 0;
};

// ---- public messages ----
// A public message is not locked: plain text on the chain that anyone can read, for good. It is for an address that has
// not opened OysBio Chat (no chat key to lock for), and it can be written from the explorer's Messages tab without chat
// keys. It goes with send(to, data) from the sender's own wallet, so the chain itself names the sender and the receiver;
// there is no signature inside. The bytes read as text in any explorer:
//   "oysbio-chat public v1" LF  JSON { k: kind, a: time, r?: reply }  LF  the text
export const PUBLIC_HEAD = 'oysbio-chat public v1\n';
export const PUBLIC_KINDS = new Set(['text', 'pay']);
const PUBLIC_MAX = 8192; // OysBioChat.MAX_DATA

export function publicMessage({ text, kind = 'text', re = null, at }) {
  const t = String(text ?? '');
  if (!t.trim()) throw new Error('Write a message first.');
  if (enc.encode(t).length > MAX_TEXT) throw new Error(`A message has at most ${MAX_TEXT} bytes of text.`);
  if (!PUBLIC_KINDS.has(kind)) throw new Error('Unknown kind of message.');
  if (re != null && !/^[0-9a-f]{32}$/.test(re)) throw new Error('A reply names a message by its id.');
  const meta = { k: kind, a: Math.floor(Number(at ?? Date.now() / 1000)) };
  if (re) meta.r = re;
  const out = enc.encode(`${PUBLIC_HEAD}${JSON.stringify(meta)}\n${t}`);
  if (out.length > PUBLIC_MAX) throw new Error('This message is too long.');
  return out;
}

// -> null (not a public message) or { m, k, a, r }
export function readPublic(data) {
  let b;
  try {
    b = typeof data === 'string' ? fromHex(data) : data;
  } catch {
    return null;
  }
  if (!(b instanceof Uint8Array) || b.length > PUBLIC_MAX || b.length <= PUBLIC_HEAD.length) return null;
  let s;
  try {
    s = dec.decode(b);
  } catch {
    return null;
  }
  if (!s.startsWith(PUBLIC_HEAD)) return null;
  const rest = s.slice(PUBLIC_HEAD.length);
  const nl = rest.indexOf('\n');
  if (nl < 2 || nl > 200) return null;
  let meta;
  try {
    meta = JSON.parse(rest.slice(0, nl));
  } catch {
    return null;
  }
  const m = rest.slice(nl + 1);
  if (!meta || typeof meta !== 'object' || !PUBLIC_KINDS.has(meta.k) || !Number.isSafeInteger(meta.a) || enc.encode(m).length > MAX_TEXT) return null;
  if (meta.r != null && !/^[0-9a-f]{32}$/.test(meta.r)) return null;
  return { m, k: meta.k, a: meta.a, r: meta.r || null };
}

// The id of a public message (it has no signature to take one from): from its transaction and its place in it.
export const publicId = (tx, log) => bytesToHex(sha256(utf8ToBytes(`${String(tx).toLowerCase()}:${Number(log)}`))).slice(0, 32);

// ---- waiting messages (a private message to an address that had no chat key yet) ----
// Messages as the pages hold them: { id, from, to, kind, sealed, check, x }. Only messages that carry my own signature
// ('ok') count: a message that someone else locked for me in my name never makes my app pass it on, and a forged copy
// never stops the real one.
// The ids of waiting messages that were handed over: their copy (from me, x.waiting = the id) is in the list.
export const deliveredIds = (messages, me) => {
  const mine = String(me || '').toLowerCase();
  return new Set(messages.filter((m) => m && m.from === mine && m.check === 'ok' && m.x && typeof m.x.waiting === 'string' && /^[0-9a-f]{32}$/.test(m.x.waiting)).map((m) => m.x.waiting));
};
// My waiting messages that are still to be handed over, oldest first.
export function waitingToHand(messages, me) {
  const mine = String(me || '').toLowerCase();
  const done = deliveredIds(messages, mine);
  return messages.filter((m) => m && m.kind === 'waiting' && m.sealed === true && m.from === mine && m.to !== mine && m.check === 'ok' && !done.has(m.id))
    .sort((a, b) => (a.at || 0) - (b.at || 0));
}
