// OysBio Chat in the browser: the explorer API (lib/chat.js on the server), the wallet, and chat-crypto.js together.
// The keys of a wallet live in this tab only; nothing is stored, and the server never sees a key or a text.
import { encodeFunctionData, parseAbi, stringToHex } from 'viem';
import { api, post } from './api.js';
import { rpcCall, sendTransaction, waitForReceipt } from './wallet.js';
import * as cc from './chat-crypto.js';
import { sha256 } from '@noble/hashes/sha2';
import { utf8ToBytes } from '@noble/hashes/utils';

// Small proof of work for the relay (OYS-791): a nonce so that sha256(hex + ":" + nonce) starts with `bits` zero bits.
// The prefix is hashed once (a sha256 state that is copied per nonce), the page gets a turn every few thousand tries, and the
// number of bits a server asks for is held to 20 (a server asking for more must not freeze the tab).
export async function relayWork(hex, bits) {
  const want = Math.max(0, Math.min(20, Number.isFinite(Number(bits)) ? Number(bits) | 0 : 0));
  const base = sha256.create().update(utf8ToBytes(hex.toLowerCase() + ':'));
  for (let i = 0; ; i++) {
    const nonce = i.toString(36);
    const d = base.clone().update(utf8ToBytes(nonce)).digest();
    let n = 0;
    for (const b of d) { if (b === 0) { n += 8; continue; } n += Math.clz32(b) - 24; break; }
    if (n >= want) return nonce;
    if (i % 4096 === 4095) await new Promise((r) => setTimeout(r, 0));
  }
}
let powBits = null;
async function relayBody(hex) {
  // a failed look is not kept (it would turn the work off for the whole visit); a server that says 0 or nothing usable means no
  // work, and more than 20 is worked at 20
  if (powBits == null) {
    const c = await api('/chat').catch(() => null);
    if (c && c.relay) powBits = Number.isFinite(Number(c.relay.powBits)) ? Math.max(0, Math.min(20, Number(c.relay.powBits) | 0)) : 0;
  }
  return powBits > 0 ? { data: hex, pow: await relayWork(hex, powBits) } : { data: hex };
}

const ABI = parseAbi(['function setKey(bytes key)', 'function send(address to, bytes data) payable']);
const KEY_HASH = parseAbi(['function keyHash(address) view returns (bytes32)']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fault = (code, text) => Object.assign(new Error(text), { code });
export const LOOSE = 'Your wallet signed the fixed text in two different ways. Chat keys need a wallet that always signs it the same way (most do): try another wallet.';

// the chain id of this network, from the server's answer: new messages name it inside, so a copy posted on the other network
// is shown as such (final audit 21 Dec 2026, M2)
let chainId = null;
export async function info() {
  const r = await api('/chat');
  if (r && Number.isSafeInteger(r.chainId) && r.chainId > 0) chainId = r.chainId;
  return r;
}
// OysBio Wallet pins the chat contract from its own list (wallet/src/private/net.js): the key that a message is locked with is
// then checked against keyHash() of that contract through the wallet's own node, so an explorer that hands out another key
// cannot read what is locked with it (internal review 21 Dec 2026). On a web page the server that answers also serves the
// page, so a check against it would add nothing.
let pinned = null;
export function pinContract(address) {
  pinned = /^0x[0-9a-fA-F]{40}$/.test(String(address || '')) ? String(address).toLowerCase() : null;
}
export async function lockKeyOf(address) {
  const a = address.toLowerCase();
  const k = await keyOf(a, { fresh: true });
  if (!k.key || !pinned) return k;
  const data = encodeFunctionData({ abi: KEY_HASH, functionName: 'keyHash', args: [a] });
  const onChain = await rpcCall('eth_call', [{ to: pinned, data }, 'latest']).catch(() => null);
  if (!onChain || String(onChain).toLowerCase() !== cc.bundleHash(k.key).toLowerCase()) {
    throw fault('keycheck', 'The chat key of this address does not match the one on the chain. Nothing was sent: try again in a minute.');
  }
  return k;
}
async function chainOf() {
  if (chainId == null) await info().catch(() => null);
  return chainId;
}
const keyCache = new Map(); // address -> { at, key, keys: [{ key, block }] newest first }
// The published key of an address (null: none, or one that cannot be used). all: also its earlier keys with their blocks;
// they are kept for 10 minutes, so reading does not ask the server for the keys of every sender at every look (L5);
// shape() asks again when a signature does not fit.
export async function keyOf(address, { all = false, fresh = false } = {}) {
  const a = address.toLowerCase();
  const c = keyCache.get(a);
  if (c && !fresh && Date.now() - c.at < (all ? 600000 : 60000) && (!all || c.keys)) return c;
  // fresh: 'stale' asks again only when the kept answer is older than 30 seconds
  if (c && fresh === 'stale' && Date.now() - c.at < 30000 && (!all || c.keys)) return c;
  const r = await api(`/chat/key?addr=${a}${all ? '&all=1' : ''}`);
  const usable = !!r.valid && cc.usableBundle(r.key);
  const v = { at: Date.now(), key: usable ? r.key : null, keys: all ? (r.keys || []).map((k) => ({ key: k.key, block: Number(k.block) })) : c && c.keys, block: r.block };
  keyCache.set(a, v);
  return v;
}

// Open the chat keys of `account`: one signature of the fixed text, two the first time (a wallet that signs it in two
// ways is refused before a key is published). onAsk(n, of) tells the page which signature is asked.
export async function openKeys(account, { published = null, onAsk = () => {} } = {}) {
  const text = cc.keyText(account);
  const sign = () => rpcCall('personal_sign', [stringToHex(text), account]);
  const twice = !published;
  onAsk(1, twice ? 2 : 1);
  const k = cc.keysFrom(await sign(), account);
  if (twice) {
    onAsk(2, 2);
    if (!cc.sameKeys(k, cc.keysFrom(await sign(), account))) throw fault('loose', LOOSE);
    return { keys: k, matches: null };
  }
  if (k.bundleHex === published.toLowerCase()) return { keys: k, matches: true };
  // another key than the published one: one more signature tells a loose wallet from a key published elsewhere
  onAsk(2, 2);
  if (!cc.sameKeys(k, cc.keysFrom(await sign(), account))) throw fault('loose', LOOSE);
  return { keys: k, matches: false };
}

// One transaction: publish (or replace) the chat key. -> receipt
export async function publishKey(chat, keys, onStep = () => {}) {
  onStep('wallet');
  const hash = await sendTransaction({ to: chat, data: encodeFunctionData({ abi: ABI, functionName: 'setKey', args: [keys.bundleHex] }), gas: 'estimate' });
  onStep('block', hash);
  const r = await waitForReceipt(hash);
  if (!r || r.status !== '0x1') throw fault('tx', 'The transaction did not go through. Try again.');
  return { hash, block: Number(BigInt(r.blockNumber)) };
}

// A normal message (who writes to whom is public; coins may go with it). -> { hash, block }
export async function sendMessage({ chat, keys, from, to, text, re = null, value = 0n, onStep = () => {} }) {
  const k = await lockKeyOf(to);
  if (!k.key) throw fault('nokey', 'This address has not opened OysBio Chat yet.');
  const env = cc.seal({ me: keys, from, to, toBundle: k.key, text, re, kind: value > 0n ? 'pay' : 'text', chain: await chainOf() });
  return sendData({ chat, to, data: env, value, onStep });
}

// A public message: plain text that anyone can read, from the sender's wallet; no chat keys on either side. -> { hash, block }
export async function sendPublic({ chat, to, text, re = null, value = 0n, onStep = () => {} }) {
  return sendData({ chat, to, data: cc.publicMessage({ text, re, kind: value > 0n ? 'pay' : 'text' }), value, onStep });
}

async function sendData({ chat, to, data, value, onStep }) {
  onStep('wallet');
  const hash = await sendTransaction({ to: chat, data: encodeFunctionData({ abi: ABI, functionName: 'send', args: [to, cc.toHex(data)] }), value, gas: 'estimate' });
  onStep('block', hash);
  const r = await waitForReceipt(hash);
  if (!r || r.status !== '0x1') throw fault('tx', 'The transaction did not go through. Try again.');
  return { hash, block: Number(BigInt(r.blockNumber)) };
}

// A sealed message through the relay (the chain names neither side). -> { hash, block }
export async function sendSealed({ keys, from, to, text, re = null, kind = 'text', x = null, onStep = () => {} }) {
  const k = await lockKeyOf(to);
  if (!k.key) throw fault('nokey', 'This address has not opened OysBio Chat yet.');
  return relay(cc.seal({ me: keys, from, to, toBundle: k.key, text, re, kind, x, chain: await chainOf() }), onStep);
}

// A private message to an address that has no chat key yet: locked for the sender alone (both slots hold the sender's key),
// kind 'waiting', through the relay. deliverWaiting() locks it for the receiver once they have a key. -> { hash, block }
export async function sendWaiting({ keys, from, to, text, re = null, onStep = () => {} }) {
  return relay(cc.seal({ me: keys, from, to, toBundle: keys.bundle, text, re, kind: 'waiting', chain: await chainOf() }), onStep);
}

// Waiting messages of `me` whose receiver has a chat key now: one sealed copy each for the receiver, through the relay, with
// the time it was written and x.waiting = the id of the waiting message, so it is handed over once. Only messages that
// carry my own signature ('ok'): a message that someone else locked for me in my name is never passed on.
// -> the number handed over now
const handed = new Set();
export async function deliverWaiting(messages, me, keys) {
  const mine = String(me).toLowerCase();
  const chain = await chainOf();
  let n = 0;
  for (const m of cc.waitingToHand(messages, mine)) {
    if (handed.has(m.id)) continue;
    const k = await lockKeyOf(m.to).catch(() => ({ key: null }));
    if (!k.key) continue;
    handed.add(m.id);
    // one message that cannot be locked or sent never stops the others (final audit 21 Dec 2026, L6)
    try {
      const env = cc.seal({ me: keys, from: mine, to: m.to, toBundle: k.key, text: m.text, re: m.re, kind: 'text', at: m.at, x: { waiting: m.id }, chain });
      await post('/chat/relay', await relayBody(cc.toHex(env)));
      n++;
    } catch {
      handed.delete(m.id); // the next look tries again
    }
  }
  return n;
}
export const deliveredIds = cc.deliveredIds;
export const mergeCopies = cc.mergeCopies;

async function relay(env, onStep) {
  onStep('relay');
  let id;
  let wait;
  try {
    ({ id, wait } = await post('/chat/relay', await relayBody(cc.toHex(env))));
  } catch (e) {
    // busy or away: the page can offer the wallet way instead (final audit 21 Dec 2026, L3)
    if (e.status === 429 || e.status === 503) throw fault('busy', e.message);
    throw e;
  }
  const end = Date.now() + Math.max(60, wait * 6) * 1000;
  while (Date.now() < end) {
    await sleep(2500);
    const s = await api(`/chat/relay?id=${id}`).catch(() => null);
    if (s && s.state === 'done') return { hash: s.tx, block: s.block };
    if (s && s.state === 'failed') throw fault('relay', s.error || 'The relay could not send this message. Send it again.');
    if (s && s.state === 'sent') onStep('block', s.tx);
  }
  throw fault('relay', 'The relay has not confirmed the message yet. Look again in a minute before you send it again.');
}

// ---- reading ----
// A message as the page shows it, or null when it is not for me.
async function shape(raw, me, keys, sealed) {
  if (!sealed) {
    const p = publicOf(raw);
    if (p) return p;
  }
  const o = cc.open(raw.data, keys);
  if (!o) return null;
  const chain = await chainOf();
  const look = async (fresh) => {
    const senderKeys = (await keyOf(o.body.f, { all: true, fresh }).catch(() => ({ keys: [] }))).keys || [];
    return cc.checkFrom(o, { onChain: sealed ? null : { from: raw.from, to: raw.to }, me, senderKeys, block: raw.block, chain });
  };
  let check = await look(false);
  // the sender may have published a new key since the list was kept
  if (check === 'unsigned') check = await look('stale');
  if (check === 'not-mine') return null;
  return {
    id: o.id, from: o.body.f, to: o.body.t, text: cc.cleanText(o.body.m), at: o.body.a, kind: o.body.k, re: o.body.r || null, x: o.body.x || null,
    value: sealed ? '0' : raw.value, sealed, block: raw.block, tx: raw.tx, log: raw.log, check,
  };
}

// A public message as the pages show it (the chain names its sender and receiver), or null.
function publicOf(raw) {
  const p = cc.readPublic(raw.data);
  if (!p) return null;
  return {
    id: cc.publicId(raw.tx, raw.log), from: raw.from, to: raw.to, text: cc.cleanText(p.m), at: p.a, kind: p.k, re: p.r, x: null,
    value: raw.value, sealed: false, public: true, block: raw.block, tx: raw.tx, log: raw.log, check: 'ok',
  };
}

// Every message to and from an address as anybody sees it (the explorer's Messages tab): public ones with their text, locked
// ones only as locked. cursor: { in, out } blocks (undefined: newest) -> { messages, cursor }; a part whose cursor is 0 is done.
export async function readOpenPage(address, cursor = {}) {
  const a = String(address).toLowerCase();
  const q = (b) => (b === undefined ? '' : `&before=${b}`);
  const [inn, out] = await Promise.all([
    cursor.in === 0 ? null : api(`/chat/messages?addr=${a}&dir=in${q(cursor.in)}`),
    cursor.out === 0 ? null : api(`/chat/messages?addr=${a}&dir=out${q(cursor.out)}`),
  ]);
  const seen = new Set();
  const list = [];
  for (const m of (inn ? inn.messages : []).concat(out ? out.messages : [])) {
    const k = `${m.tx}:${m.log}`;
    if (seen.has(k)) continue; // a message to oneself is in both lists
    seen.add(k);
    list.push(publicOf(m) || { id: k, from: m.from, to: m.to, value: m.value, data: m.data, block: m.block, tx: m.tx, log: m.log, public: false });
  }
  list.sort((x, y) => y.block - x.block || y.log - x.log);
  return { messages: list, cursor: { in: inn ? inn.next : 0, out: out ? out.next : 0 } };
}

// The locked messages of such a list that the chat keys of `me` open, opened in place (the explorer, after the owner of the
// wallet signed the fixed text); the others stay as they are. The keys stay in the tab.
export async function openLocked(list, me, keys) {
  const mine = String(me).toLowerCase();
  return Promise.all(list.map(async (m) => {
    if (m.public || m.opened || !m.data || (m.from !== mine && m.to !== mine)) return m;
    const o = await shape(m, mine, keys, false).catch(() => null);
    return o ? { ...o, opened: true } : m;
  }));
}

// One page of the sealed messages (no address on the chain) that the keys of `me` open. -> { messages, next }
export async function readSealed(me, keys, before) {
  const s = await api(`/chat/sealed${before === undefined ? '' : `?before=${before}`}`);
  const list = [];
  for (const m of s.messages) {
    const o = await shape(m, String(me).toLowerCase(), keys, true).catch(() => null);
    if (o) list.push({ ...o, opened: true });
  }
  return { messages: list, next: s.next };
}

// One page of my messages: normal ones to me and from me, and sealed ones. cursor: { in, out, sealed } blocks (undefined: newest).
// -> { messages, cursor } ; a part whose cursor is 0 is done.
export async function readPage(me, keys, cursor = {}) {
  const q = (b) => (b === undefined ? '' : `&before=${b}`);
  const [inn, out, sealed] = await Promise.all([
    cursor.in === 0 ? null : api(`/chat/messages?addr=${me}&dir=in${q(cursor.in)}`),
    cursor.out === 0 ? null : api(`/chat/messages?addr=${me}&dir=out${q(cursor.out)}`),
    cursor.sealed === 0 ? null : api(`/chat/sealed?${q(cursor.sealed).slice(1)}`),
  ]);
  const list = [];
  for (const m of (inn ? inn.messages : []).concat(out ? out.messages : [])) list.push(await shape(m, me, keys, false));
  for (const m of sealed ? sealed.messages : []) list.push(await shape(m, me, keys, true));
  return {
    messages: list.filter(Boolean),
    cursor: { in: inn ? inn.next : 0, out: out ? out.next : 0, sealed: sealed ? sealed.next : 0 },
  };
}

// The newest messages only (for the refresh while the page is open): stops at blocks already read.
export async function readNew(me, keys, sinceBlock) {
  const p = await readPage(me, keys, {});
  return p.messages.filter((m) => m.block > sinceBlock);
}

// Conversations: one per other address, newest first.
export function conversations(messages, me) {
  const by = new Map();
  for (const m of messages) {
    const other = m.from === me ? m.to : m.from;
    const c = by.get(other) || { address: other, last: null, count: 0, sealed: 0 };
    c.count++;
    if (m.sealed) c.sealed++;
    if (!c.last || m.block > c.last.block || (m.block === c.last.block && (m.log || 0) > (c.last.log || 0))) c.last = m;
    by.set(other, c);
  }
  return [...by.values()].sort((a, b) => b.last.block - a.last.block || (b.last.log || 0) - (a.last.log || 0));
}
