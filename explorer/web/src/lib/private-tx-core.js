// Private transactions of OysBio Chain (Testnet): everything a wallet or a page needs, without a page around it. It builds
// what a wallet signs, encrypts requests, opens the own history and checks what the validators signed. The validators'
// service uses this same file. How to use it: https://docs.oys.bio/private-transactions
// No network, no storage, no async: plain functions over @noble and viem's pure helpers.
import { x25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { keccak_256 } from '@noble/hashes/sha3';
import { getAddress, hashTypedData, isAddress } from 'viem/utils';

const NODE_VAULT = '0x4f797342696f2070726976617465207661756c74'; // the ASCII text "OysBio private vault"
// The vault of the network this program works with. One page and one server work with one network, so it is one value: it stands in everything
// that is signed, and it starts with the one of the Testnet, where the vault is a rule of the node. On the Mainnet it is a contract: useNetwork
// names it, once, before anything else is done. Whoever imports VAULT sees the new value.
export let VAULT = NODE_VAULT;
// What is fixed for each network: who signs, and where the service is.
export const NETWORKS = {
  69798: { chainId: 69798, vault: NODE_VAULT, attestors: ['0x8aeae45474eeaf762eba0e8c2b05cd2f7db41fdf', '0xe3576956a049b5b24bc5458a7477e51c662026af', '0xe5b69fbc46078769dd267170e64d175866bf7f73'], threshold: 2, api: 'https://explorer-testnet.oys.bio/api/private', rpc: 'https://testnet-rpc.oys.bio' },
  69797: { chainId: 69797, vault: '0x1a0f22d8bf6542006d4011925b016489992d2817', attestors: ['0x389b73704898c55d535e8c897e47b2977c36b967', '0xde0528f4679bc38cdff66a57259dd48259549bb0', '0xf6e2f4c488013517b005607f98e1b93fd0f4b6a6'], threshold: 2, api: 'https://explorer.oys.bio/api/private', rpc: 'https://rpc.oys.bio' }, // a contract, optional trial (audit/private-mainnet-20261216)
};
// which: the number of a network in the list above, or { vault } of one that is not in it (a rehearsal). Returns the network.
export function useNetwork(which) {
  const net = which && typeof which === 'object' ? which : NETWORKS[which];
  if (!net || !/^0x[0-9a-f]{40}$/.test(net.vault)) throw new Error('There are no private transactions on this network.');
  VAULT = net.vault;
  return net;
}
export const LIMITS = {
  minAmount: 10n ** 16n, // 0.01 OYS: a send, a withdrawal
  minDeposit: 10n ** 18n, // 1 OYS: adding coins. A smaller transfer to the vault is not counted, and nobody can get it back
  firstAmount: 10n ** 18n, // 1 OYS: a send to an address that has no private balance yet
  maxRecipients: 200,
  maxValid: 900, // seconds an order may be valid
  withdrawFee: 10n ** 15n, // 0.001 OYS
};
export const GWEI = 10n ** 9n;
const MAX_WEI = 10n ** 26n; // 100,000,000 OYS

// ---- bytes ----
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
export const toHex = (b) => { let s = '0x'; for (const x of b) s += x.toString(16).padStart(2, '0'); return s; };
export function fromHex(h, size) {
  if (typeof h !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(h) || (size !== undefined && h.length !== 2 + size * 2)) throw new Error('not hex');
  const b = new Uint8Array((h.length - 2) / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(2 + i * 2, 2), 16);
  return b;
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function toBase64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '') + (i + 2 < b.length ? B64[n & 63] : '');
  }
  return s;
}
export function fromBase64(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('not base64url');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c = [0, 1, 2, 3].map((k) => (i + k < s.length ? B64.indexOf(s[i + k]) : 0));
    const n = (c[0] << 18) | (c[1] << 12) | (c[2] << 6) | c[3];
    for (const k of [16, 8, 0]) if (o < out.length) out[o++] = (n >> k) & 255;
  }
  return out;
}
export function concat(...parts) {
  const all = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}
export function num(v, size) { // a whole number as `size` bytes, big endian
  let n = BigInt(v);
  if (n < 0n || n >> BigInt(size * 8)) throw new Error('number out of range');
  const b = new Uint8Array(size);
  for (let i = size - 1; n > 0n; i--) { b[i] = Number(n & 255n); n >>= 8n; }
  return b;
}
export function randomBytes(n) { return globalThis.crypto.getRandomValues(new Uint8Array(n)); }
export const keccak = (...parts) => toHex(keccak_256(concat(...parts)));
const equal = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };

// the address (lower case) that signed a hash, or null. One form only: low s, v 27 or 28 (0 and 1 are read as well).
export function signerOf(hash, signature) {
  try {
    const b = fromHex(signature, 65);
    const v = b[64] >= 27 ? b[64] - 27 : b[64];
    if (v > 1) return null;
    const sig = secp256k1.Signature.fromCompact(b.slice(0, 64));
    if (sig.hasHighS()) return null;
    const pub = sig.addRecoveryBit(v).recoverPublicKey(fromHex(hash, 32)).toRawBytes(false);
    return toHex(keccak_256(pub.slice(1)).slice(12));
  } catch {
    return null;
  }
}

// ---- amounts and addresses ----
// "12.5" -> wei, or null: digits with at most 9 decimals. A comma is never read: "1,5" is one and a half to some people
// and fifteen to others, and a transfer cannot be taken back.
export function parseAmount(text) {
  const s = String(text ?? '').trim();
  const m = /^(\d{1,9})(?:\.(\d{0,9}))?$/.exec(s) || (/^\.\d{1,9}$/.test(s) ? [s, '0', s.slice(1)] : null);
  if (!m) return null;
  return (BigInt(m[1]) * GWEI + BigInt((m[2] || '').padEnd(9, '0'))) * GWEI;
}
export function formatAmount(wei) { // 12500000000000000000n -> "12.5"
  const n = BigInt(wei);
  const frac = (n % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return `${n / 10n ** 18n}${frac ? `.${frac}` : ''}`;
}
// Why this recipient cannot be used, or ''. A wrong checksum is refused: it usually is a typing mistake.
export function recipientProblem(to, { self } = {}) {
  const v = String(to ?? '').trim();
  if (!v) return 'Enter the address of the recipient.';
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return 'An address is 0x followed by 40 characters.';
  if (!isAddress(v)) return 'This address has a typing mistake: its capital letters do not match.';
  const a = v.toLowerCase();
  if (BigInt(a) <= 0xffffn) return 'Nobody can use that address.';
  if (a === VAULT) return 'That is the private vault itself.';
  if (self && a === self.toLowerCase()) return 'That is your own address.';
  return '';
}
export function amountProblem(wei) {
  if (wei === null || wei === undefined) return 'Enter an amount such as 12.5 (a point, at most 9 decimals).';
  if (wei % GWEI) return 'At most 9 decimals.';
  if (wei < LIMITS.minAmount) return `The smallest amount is ${formatAmount(LIMITS.minAmount)} OYS.`;
  if (wei > MAX_WEI) return 'More OYS than there are.';
  return '';
}
// A pasted list, one recipient a line: "address, amount", "address amount" or, with `same`, only the address.
// Returns every line with its problem ('' when it is fine); nothing is dropped or merged silently.
export function parseRecipients(text, { self, same } = {}) {
  const lines = [];
  const seen = new Map();
  String(text ?? '').split(/\r?\n/).forEach((row, i) => {
    if (!row.trim()) return;
    const parts = row.trim().split(/[\s,;]+/).filter(Boolean);
    const line = { row: i + 1, address: parts[0] || '', amount: null, problem: '' };
    const given = parts.length === 1 && same !== undefined ? same : parts[1];
    line.amount = parseAmount(given);
    const a = line.address.toLowerCase();
    if (parts.length > 2) line.problem = 'Write one address and one amount such as 12.5 on a line.';
    else line.problem = recipientProblem(line.address, { self }) || amountProblem(line.amount);
    if (!line.problem && seen.has(a)) line.problem = `The same address as on line ${seen.get(a)}.`;
    if (!seen.has(a)) seen.set(a, line.row);
    lines.push(line);
  });
  const good = lines.filter((l) => !l.problem);
  return { lines, good: good.length, total: good.reduce((n, l) => n + l.amount, 0n), tooMany: lines.length > LIMITS.maxRecipients };
}

// ---- orders: what a wallet signs (EIP-712) ----
const DOMAIN = [['name', 'string'], ['version', 'string'], ['chainId', 'uint256'], ['verifyingContract', 'address']];
const TAIL = [['nonce', 'uint64'], ['deadline', 'uint64'], ['salt', 'bytes32']];
export const TYPES = {
  PrivateSend: [['action', 'string'], ['from', 'address'], ['to', 'address'], ['amount', 'uint256'], ...TAIL],
  PrivateSendMany: [['action', 'string'], ['from', 'address'], ['recipients', 'uint32'], ['total', 'uint256'], ['list', 'bytes32'], ...TAIL],
  PrivateWithdrawal: [['action', 'string'], ['from', 'address'], ['to', 'address'], ['amount', 'uint256'], ['fee', 'uint256'], ...TAIL],
  PrivateHistoryKey: [['action', 'string'], ['owner', 'address'], ['key', 'bytes32'], ['number', 'uint32'], ['time', 'uint64']],
};
const fields = (list) => list.map(([name, type]) => ({ name, type }));
const domainOf = (chainId, vault) => ({ name: 'OysBio Private Transactions', version: '1', chainId, verifyingContract: vault });

// The hash of a list of recipients: keccak256 of (address 20 | amount 32) for each, in the order of the list.
export const listHash = (recipients) => keccak(...recipients.flatMap(([a, v]) => [fromHex(a, 20), num(v, 32)]));
export const totalOf = (order) => (order.type === 'many' ? order.recipients.reduce((n, [, v]) => n + BigInt(v), 0n) : BigInt(order.amount));

// An order is plain JSON: { type: 'one' | 'many' | 'withdraw', from, to, amount | recipients: [[address, amount]], fee,
// nonce, deadline, salt }. Amounts are decimal strings in wei, addresses in lower case.
const times = ({ nonce, now, valid = 600, salt }) => ({ nonce: Number(nonce), deadline: Number(now) + valid, salt: salt || toHex(randomBytes(32)) });
export const sendOrder = ({ from, to, amount, ...t }) => ({ type: 'one', from: from.toLowerCase(), to: to.toLowerCase(), amount: String(amount), ...times(t) });
export const sendManyOrder = ({ from, recipients, ...t }) => ({ type: 'many', from: from.toLowerCase(), recipients: recipients.map(([a, v]) => [a.toLowerCase(), String(v)]), ...times(t) });
export const withdrawOrder = ({ from, to, amount, fee = LIMITS.withdrawFee, ...t }) => ({ type: 'withdraw', from: from.toLowerCase(), to: to.toLowerCase(), amount: String(amount), fee: String(fee), ...times(t) });
export const historyKeyOrder = ({ owner, key, number = 1, now }) => ({ type: 'key', owner: owner.toLowerCase(), key, number, time: Number(now) });

// Checks the form of an order that came from somewhere else. Throws with a text a person can read.
const ADDRESS = /^0x[0-9a-f]{40}$/;
const isCount = (v, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const isWei = (v) => typeof v === 'string' && /^(0|[1-9]\d{0,26})$/.test(v);
// A history key must be one that can be used: the only written form of a point (below 2^255 - 19), and not one of the few
// points that give everybody the same secret. Otherwise nothing could be sealed to it.
const P25519 = 2n ** 255n - 19n;
export function historyKeyProblem(key) {
  let v = 0n;
  for (const x of fromHex(key, 32).reverse()) v = (v << 8n) | BigInt(x); // little endian
  if (v >= P25519) return 'This history key cannot be used.';
  try { x25519.getSharedSecret(new Uint8Array(32).fill(9), fromHex(key, 32)); return ''; } catch { return 'This history key cannot be used.'; }
}
const PARTS = { one: 'type,from,to,amount,nonce,deadline,salt', many: 'type,from,recipients,nonce,deadline,salt', withdraw: 'type,from,to,amount,fee,nonce,deadline,salt', key: 'type,owner,key,number,time' };
const isText = (form, v) => typeof v === 'string' && form.test(v); // a list with one text in it looks like the text to a pattern
export function checkOrder(order) {
  const bad = (text, line) => { throw Object.assign(new Error(text), { code: 'order', ...(line === undefined ? {} : { line }) }); };
  if (!order || typeof order !== 'object' || Array.isArray(order) || typeof order.type !== 'string' || !Object.hasOwn(PARTS, order.type)) bad('This order cannot be read.');
  if (Object.keys(order).sort().join() !== PARTS[order.type].split(',').sort().join()) bad('This order cannot be read.');
  if (order.type === 'key') {
    if (!isText(ADDRESS, order.owner) || !isText(/^0x[0-9a-f]{64}$/, order.key) || !isCount(order.number, 0xffffffff) || order.number < 1 || !isCount(order.time)) bad('This order cannot be read.');
    if (historyKeyProblem(order.key)) bad(historyKeyProblem(order.key));
    return order;
  }
  if (!isText(ADDRESS, order.from) || !isCount(order.nonce) || !isCount(order.deadline) || !isText(/^0x[0-9a-f]{64}$/, order.salt)) bad('This order cannot be read.');
  const line = (to, amount, i, self) => {
    if (!isText(ADDRESS, to) || !isWei(amount)) bad('This order cannot be read.', i);
    const p = recipientProblem(to, { self }) || amountProblem(BigInt(amount));
    if (p) bad(p, i);
  };
  if (order.type === 'many') {
    if (!Array.isArray(order.recipients) || order.recipients.length < 2) bad('A send to many wallets needs at least 2 recipients.');
    if (order.recipients.length > LIMITS.maxRecipients) bad(`At most ${LIMITS.maxRecipients} recipients in one send.`);
    const seen = new Set();
    order.recipients.forEach((r, i) => {
      if (!Array.isArray(r) || r.length !== 2) bad('This order cannot be read.', i);
      line(r[0], r[1], i, order.from);
      if (seen.has(r[0])) bad('This address is in the list twice.', i);
      seen.add(r[0]);
    });
  } else line(order.to, order.amount, undefined, order.type === 'one' ? order.from : undefined); // coins may go out to the own address
  if (order.type === 'withdraw' && !isWei(order.fee)) bad('This order cannot be read.');
  return order;
}
export const signerField = (order) => (order.type === 'key' ? order.owner : order.from);

// What the wallet shows: the first line is a sentence, the rest is the same in single fields. The service builds this
// again from the order and checks the signature against it, so the sentence cannot say anything else than the fields.
// vault: a wallet that works with more than one network names it with the chain
export function typedData(order, chainId, vault = VAULT) {
  let primaryType, message;
  const tail = { nonce: String(order.nonce), deadline: String(order.deadline), salt: order.salt };
  if (order.type === 'one') {
    primaryType = 'PrivateSend';
    message = { action: `Send ${formatAmount(order.amount)} OYS privately to ${getAddress(order.to)}`, from: getAddress(order.from), to: getAddress(order.to), amount: order.amount, ...tail };
  } else if (order.type === 'many') {
    primaryType = 'PrivateSendMany';
    const total = totalOf(order);
    message = { action: `Send ${formatAmount(total)} OYS privately to ${order.recipients.length} wallets`, from: getAddress(order.from), recipients: String(order.recipients.length), total: String(total), list: listHash(order.recipients), ...tail };
  } else if (order.type === 'withdraw') {
    primaryType = 'PrivateWithdrawal';
    message = { action: `Withdraw ${formatAmount(order.amount)} OYS to ${getAddress(order.to)}, fee ${formatAmount(order.fee)} OYS`, from: getAddress(order.from), to: getAddress(order.to), amount: order.amount, fee: order.fee, ...tail };
  } else if (order.type === 'key') {
    primaryType = 'PrivateHistoryKey';
    message = { action: 'Let this key open the private history of this wallet. It pays nothing.', owner: getAddress(order.owner), key: order.key, number: String(order.number), time: String(order.time) };
  } else throw new Error('unknown order');
  return { types: { EIP712Domain: fields(DOMAIN), [primaryType]: fields(TYPES[primaryType]) }, primaryType, domain: domainOf(chainId, vault), message };
}
// The object for eth_signTypedData_v4. The list of a send to many wallets lies next to it, unsigned: a wallet that knows it
// checks it against `list`, `recipients` and `total` and shows it; others ignore it.
export const walletRequest = (order, chainId) => ({ ...typedData(order, chainId), ...(order.type === 'many' ? { recipients: order.recipients } : {}) });
export const orderHash = (order, chainId, vault = VAULT) => hashTypedData(typedData(order, chainId, vault));
// the order was signed by the account it takes from
export const orderSigned = (order, chainId, signature) => signerOf(orderHash(order, chainId), signature) === signerField(order);

// ---- the history key: made from one wallet signature, never sent anywhere ----
// Sign-In with Ethereum form (EIP-4361), so a wallet can see that only app.oys.bio may ask for it. The text never changes:
// the same wallet gets the same key on every device.
export const historyKeyText = (owner, chainId, number = 1) => [
  'app.oys.bio wants you to sign in with your Ethereum account:',
  getAddress(owner),
  '',
  'Open my private OYS history. This signature makes the key that reads it, so sign it only on app.oys.bio or in the OysBio Wallet. It pays nothing.',
  '',
  'URI: https://app.oys.bio/testnet/private',
  'Version: 1',
  `Chain ID: ${chainId}`,
  `Nonce: oysbioprivatekey${number}`,
  'Issued At: 2026-12-14T00:00:00Z',
].join('\n');
export function personalHash(text) { const b = enc.encode(text); return keccak('\x19Ethereum Signed Message:\n' + b.length, b); }
// { privateKey, publicKey, number }; throws when the signature is not one of the owner over that text
export function historyKey({ owner, chainId, number = 1, signature }) {
  if (signerOf(personalHash(historyKeyText(owner, chainId, number)), signature) !== owner.toLowerCase()) throw new Error('This signature does not belong to the account.');
  const seed = hkdf(sha256, fromHex(signature).slice(0, 64), enc.encode('OysBio private history key v1'), enc.encode(`${chainId}|${owner.toLowerCase()}|${number}`), 32);
  return { privateKey: seed, publicKey: toHex(x25519.getPublicKey(seed)), number };
}

// ---- boxes: X25519, HKDF-SHA256, AES-256-GCM ----
// box = one-time public key 32 | encrypted text with its 16 byte tag, as base64url. `use` keeps the purposes apart.
const boxKey = (shared, eph, pub, use) => hkdf(sha256, shared, concat(eph, pub), enc.encode(`OysBio private box v1|${use}`), 44);
// the text is filled up with spaces, so its length says little about what is inside
const SIZES = [1024, 4096, 16384, 65536, 262144];
export function pad(text) {
  const b = typeof text === 'string' ? enc.encode(text) : text;
  const size = SIZES.find((s) => s >= b.length);
  if (!size) throw new Error('too long');
  const out = new Uint8Array(size).fill(32);
  out.set(b);
  return out;
}
// The entries of the histories stay on the servers for good, and most of what is in them are hashes and signatures. So every run of
// 16 to 510 hexadecimal digits in the text of an entry stands as bytes: the byte 1, their number, and the bytes. JSON never holds a
// byte 1, so the text comes back exactly as it was, and a text without one is read as ever.
export function packed(text) {
  const parts = [];
  let from = 0;
  for (const m of text.matchAll(/(?:[0-9a-f]{2}){8,255}/g)) {
    parts.push(text.slice(from, m.index), Uint8Array.of(1, m[0].length / 2), fromHex('0x' + m[0]));
    from = m.index + m[0].length;
  }
  return concat(...parts, text.slice(from));
}
export function unpacked(b) {
  let text = '', from = 0;
  for (let i; (i = b.indexOf(1, from)) >= 0; from = i + 2 + b[i + 1]) text += dec.decode(b.subarray(from, i)) + toHex(b.subarray(i + 2, i + 2 + b[i + 1])).slice(2);
  return text + dec.decode(b.subarray(from));
}
export const boxKeyPair = (privateKey = randomBytes(32)) => ({ privateKey, publicKey: toHex(x25519.getPublicKey(privateKey)) });
export function sealBox(publicKey, value, use, form = (text) => text) {
  const pub = fromHex(publicKey, 32);
  const e = randomBytes(32);
  const eph = x25519.getPublicKey(e);
  const shared = x25519.getSharedSecret(e, pub);
  const k = boxKey(shared, eph, pub, use);
  return { box: toBase64(concat(eph, gcm(k.slice(0, 32), k.slice(32)).encrypt(pad(form(JSON.stringify(value)))))), eph: toHex(eph), shared };
}
export function openBox(privateKey, box, use) { // throws when it was not made for this key and this use
  const b = fromBase64(box);
  if (b.length < 49) throw new Error('too short');
  const eph = b.slice(0, 32);
  const shared = x25519.getSharedSecret(privateKey, eph);
  const k = boxKey(shared, eph, x25519.getPublicKey(privateKey), use);
  return { value: JSON.parse(unpacked(gcm(k.slice(0, 32), k.slice(32)).decrypt(b.slice(32)))), eph: toHex(eph), shared };
}
// The answer to a request, under the secret the request already made: random 12 bytes | encrypted text.
const answerKey = (shared, eph) => hkdf(sha256, shared, fromHex(eph, 32), enc.encode('OysBio private answer v1'), 32);
export function sealAnswer({ shared, eph }, value) {
  const iv = randomBytes(12);
  return toBase64(concat(iv, gcm(answerKey(shared, eph), iv).encrypt(pad(JSON.stringify(value)))));
}
export function openAnswer({ shared, eph }, box) {
  const b = fromBase64(box);
  return JSON.parse(dec.decode(gcm(answerKey(shared, eph), b.slice(0, 12)).decrypt(b.slice(12))));
}

// ---- requests ----
// Reading needs the history key: the request carries a code that only the holder of that key and the service can make.
// It is bound to this one box (its one-time key), so a copied request gives an answer nobody else can open.
const readCode = (shared, { method, owner, number, time }, eph) => toHex(hmac(sha256, hkdf(sha256, shared, undefined, enc.encode('OysBio private read v1'), 32), enc.encode([method, owner, number, time, eph].join('\n'))));
// serviceKey: the key of /info after checkServiceKey. Returns { box, open }: send the box, open(answer.box) gives the result.
export function request(serviceKey, body) {
  const s = sealBox(serviceKey, body, 'request');
  return { box: s.box, open: (box) => openAnswer(s, box) };
}
export function readRequest(serviceKey, method, { owner, key, now, ...more }) {
  const pub = fromHex(serviceKey, 32);
  const e = randomBytes(32);
  const eph = x25519.getPublicKey(e);
  const shared = x25519.getSharedSecret(e, pub);
  const k = boxKey(shared, eph, pub, 'request');
  const head = { method, owner: owner.toLowerCase(), number: key.number, time: Number(now) };
  const body = { ...more, ...head, code: readCode(x25519.getSharedSecret(key.privateKey, pub), head, toHex(eph)) };
  const box = toBase64(concat(eph, gcm(k.slice(0, 32), k.slice(32)).encrypt(pad(JSON.stringify(body)))));
  return { box, open: (answer) => openAnswer({ shared, eph: toHex(eph) }, answer) };
}
// for the service: the body was made with the history key that belongs to publicKey
export function readAllowed(servicePrivateKey, publicKey, body, eph) {
  try {
    return equal(fromHex(body.code, 32), fromHex(readCode(x25519.getSharedSecret(servicePrivateKey, fromHex(publicKey, 32)), body, eph), 32));
  } catch {
    return false;
  }
}

// ---- what the validators sign ----
const netBytes = (chainId) => [num(chainId, 32), fromHex(VAULT, 20)];
const MARK = '\x19OysBio private book v1\n';
// Signatures of `threshold` different attestors over one hash; returns their addresses or throws.
export function checkAttestors(hash, signatures, { attestors, threshold }) {
  if (!Array.isArray(signatures) || signatures.length > attestors.length) throw new Error('The signatures of the validators are not valid.');
  const who = new Set(signatures.map((s) => signerOf(hash, s)));
  for (const a of who) if (!a || !attestors.includes(a)) throw new Error('The signatures of the validators are not valid.');
  if (who.size < threshold || who.size !== signatures.length) throw new Error('Not enough validators have signed this.');
  return [...who];
}
// The key that requests are encrypted to: { key, from, until, signatures }. The service makes a new one every day and forgets
// the old one, so what was recorded on the way cannot be opened later. The attestors sign it with its times, so nobody in
// between can put another one there, and an old one is worth nothing. now: unix seconds, by a clock that is right.
export const KEY_TIMES = { longest: 172800, early: 900 }; // at most two days from its first to its last second
export const serviceKeyHash = (chainId, { key, from, until }) => keccak('\x19OysBio private service key v2\n', ...netBytes(chainId), fromHex(key, 32), num(from, 8), num(until, 8));
export function checkServiceKey(k, network, now) {
  if (!isCount(now)) throw new Error('The time is missing.');
  if (!k || !isCount(k.from) || !isCount(k.until) || k.until - k.from > KEY_TIMES.longest || now > k.until || now < k.from - KEY_TIMES.early) throw new Error('The key of the private service is out of date.');
  checkAttestors(serviceKeyHash(network.chainId, k), k.signatures, network);
  return k.key;
}

// A receipt. Every order is one step of the book; the validators sign the "head" after it:
//   head = keccak256(mark | chain ID 32 | vault 20 | rest 32 | at 8 | order 32 | lines 32)
// rest hides everything else (the step before, the state after). lines is the root of a tree with always 256 leaves, one
// for each account the step gave something to, the others empty, all in random places: a receipt shows its own line only, and
// neither how many lines there were nor which place in the list it had. order is the same in every receipt of one step:
// two recipients who compare their receipts see that they were paid by the same order.
export const LINE_KINDS = { transfer: 1, deposit: 2, payout: 3, opening: 4 };
export const LINES = 256;
const ZERO32 = new Uint8Array(32);
export const headHash = ({ chainId, rest, at, order, lines }) => keccak(MARK, ...netBytes(chainId), fromHex(rest, 32), num(at, 8), fromHex(order, 32), fromHex(lines, 32));
export const lineHash = ({ salt, kind, account, other, amount, ref }) => keccak(Uint8Array.of(0), fromHex(salt, 32), Uint8Array.of(kind), fromHex(account, 20), fromHex(other, 20), num(amount, 16), fromHex(ref, 32));
const nodeHash = (a, b) => keccak(Uint8Array.of(1), fromHex(a, 32), fromHex(b, 32));
// lines: [{ kind, account, other, amount, ref }]; saltAt(place): 32 bytes nobody can guess; placeAt(i): the leaf of line i,
// a different one for each. Returns { root, receiptLine(i) }.
export function lineTree(lines, saltAt, placeAt = (i) => i) {
  const at = new Map(lines.map((l, i) => [placeAt(i), l]));
  if (lines.length > LINES || at.size !== lines.length) throw new Error('too many lines');
  const none = { kind: 0, account: '0x' + '00'.repeat(20), other: '0x' + '00'.repeat(20), amount: 0n, ref: toHex(ZERO32) };
  const all = Array.from({ length: LINES }, (_, i) => ({ ...(at.get(i) || none), salt: toHex(saltAt(i)) }));
  const rows = [all.map(lineHash)];
  while (rows.at(-1).length > 1) rows.push(rows.at(-1).reduce((out, h, i, row) => (i % 2 ? out : [...out, nodeHash(h, row[i + 1])]), []));
  const receiptLine = (line) => { const i = placeAt(line); return { index: i, salt: all[i].salt, kind: all[i].kind, account: all[i].account, other: all[i].other, amount: String(all[i].amount), ref: all[i].ref, path: rows.slice(0, -1).map((row, d) => row[(i >> d) ^ 1]) }; };
  return { root: rows.at(-1)[0], receiptLine };
}
// Checks a receipt { v, chainId, at, order, rest, lines, line?, signatures }. Returns { head, signers }; throws with a text.
export function checkReceipt(r, network) {
  if (!r || r.v !== 1 || r.chainId !== network.chainId || !isCount(r.at)) throw new Error('This receipt is not for this network.');
  if (r.line) {
    const l = r.line;
    if (!isCount(l.index, LINES - 1) || !Array.isArray(l.path) || l.path.length !== 8) throw new Error('The receipt is not complete.');
    let at = lineHash(l);
    l.path.forEach((h, d) => { at = (l.index >> d) & 1 ? nodeHash(h, at) : nodeHash(at, h); });
    if (at !== r.lines) throw new Error('The receipt does not belong to what the validators signed.');
  }
  const head = headHash(r);
  return { head, signers: checkAttestors(head, r.signatures, network) };
}

// ---- the history: one envelope for each entry, sealed to the history key of its owner ----
// entry.kind: 'sent', 'received', 'added' (a deposit), 'withdrawal' (the order), 'paid' (coins of a withdrawal left the
// vault), 'opening' (a balance from before this service).
export const sealEntry = (publicKey, entry) => sealBox(publicKey, entry, 'history', packed).box;
// Opens an entry and checks that the receipt in it says the same as the entry. Throws when it is not for this key;
// returns { ...entry, verified: true } or { ...entry, verified: false, problem }.
export function openEntry(key, box, { owner, network }) {
  const e = openBox(key.privateKey, box, 'history').value;
  try {
    const me = owner.toLowerCase();
    const r = e.receipt;
    checkReceipt(r, network);
    const fail = () => { throw new Error('The receipt says something else than this entry.'); };
    if (r.at !== e.at) fail();
    if (e.kind === 'sent' || e.kind === 'withdrawal') {
      checkOrder(e.order);
      if (signerField(e.order) !== me || orderHash(e.order, network.chainId) !== r.order || (e.kind === 'withdrawal') !== (e.order.type === 'withdraw')) fail();
    } else {
      const l = r.line;
      if (!l || l.account !== me || l.amount !== e.amount) fail();
      if (e.kind === 'received' ? l.kind !== LINE_KINDS.transfer || l.other !== e.from : e.kind === 'added' ? l.kind !== LINE_KINDS.deposit || l.ref !== e.tx : e.kind === 'paid' ? l.kind !== LINE_KINDS.payout || l.other !== e.to || l.ref !== e.withdrawal : e.kind === 'opening' ? l.kind !== LINE_KINDS.opening : true) fail();
    }
    return { ...e, verified: true };
  } catch (err) {
    return { ...e, verified: false, problem: err.message };
  }
}

// ---- the public list of balances, and the own line in it ----
// Every ten minutes the validators sign a step whose "order" is the hash of this statement. root is a tree over what each
// account is owed (its balance and its open withdrawals); held is what the vault had at that block.
export const statementHash = ({ chainId, root, owed, held, block, at }) => keccak('OysBio private balances v1', ...netBytes(chainId), fromHex(root, 32), num(owed, 32), num(held, 32), num(block, 8), num(at, 8));
export function checkStatement(s, network) {
  if (statementHash({ ...s, chainId: network.chainId }) !== s.receipt.order || s.receipt.at !== s.at) throw new Error('The receipt is not for this list.');
  checkReceipt(s.receipt, network);
  if (BigInt(s.owed) > BigInt(s.held)) throw new Error('The vault holds less than the accounts are owed.');
  return s;
}
// An account is listed under a number that hides its address; the blind lets its owner, and nobody else, check it.
export const accountId = (owner, blind) => keccak(Uint8Array.of(2), fromHex(blind, 32), fromHex(owner.toLowerCase(), 20));
// SHA-256 here: the validators make this tree new for every list, with other salts and other places each time, so that nobody
// can see from his own path that an account beside his has moved.
export const balanceLeaf = (salt, id, wei) => toHex(sha256(concat(Uint8Array.of(3), fromHex(salt, 32), fromHex(id, 32), num(wei, 32))));
export const balanceNode = (a, b) => toHex(sha256(concat(Uint8Array.of(4), fromHex(a, 32), fromHex(b, 32))));
// proof: { blind, salt, amount, index, path }. Returns the amount (wei) the signed list owes the owner.
export function checkBalanceProof(proof, statement, owner) {
  let at = balanceLeaf(proof.salt, accountId(owner, proof.blind), proof.amount);
  proof.path.forEach((h, d) => { at = Math.floor(proof.index / 2 ** d) % 2 ? balanceNode(h, at) : balanceNode(at, h); });
  if (at !== statement.root) throw new Error('This balance is not in the list the validators signed.');
  return BigInt(proof.amount);
}
