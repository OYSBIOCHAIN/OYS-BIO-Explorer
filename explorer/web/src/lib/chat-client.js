// OysBio Chat in the browser: the explorer API (lib/chat.js on the server), the wallet, and chat-crypto.js together.
// The keys of a wallet live in this tab only; nothing is stored, and the server never sees a key or a text.
import { decodeFunctionResult, encodeFunctionData, parseAbi, stringToHex } from 'viem';
import { api, post } from './api.js';
import { rpcCall, sendTransaction, waitForReceipt } from './wallet.js';
import * as cc from './chat-crypto.js';
import * as cg from './chat-group.js';
import { sha256 } from '@noble/hashes/sha2';
import { utf8ToBytes } from '@noble/hashes/utils';

// Small proof of work for the relay: a nonce so that sha256(hex + ":" + nonce) starts with `bits` zero bits.
// The prefix is hashed once (a sha256 state that is copied per nonce), the page gets a turn every few thousand tries, and the
// number of bits a server asks for is held to 20 (a server asking for more must not freeze the tab). Several messages in one
// request (groups) are worked at up to MANY_POW_CAP bits: the work grows with their number (lib/chat.js apiRelayMany).
export const MANY_POW_CAP = 24;
export const manyPowBits = (base, n) => (base > 0 ? base + Math.ceil(Math.log2(Math.max(1, n))) : 0);
export async function relayWork(hex, bits, cap = 20) {
  const want = Math.max(0, Math.min(cap, Number.isFinite(Number(bits)) ? Number(bits) | 0 : 0));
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

// the chain id of this network, from the server's answer: new messages name it inside, so a copy posted on the other network is
// shown as such
let chainId = null;
export async function info() {
  const r = await api('/chat');
  if (r && Number.isSafeInteger(r.chainId) && r.chainId > 0) chainId = r.chainId;
  return r;
}
// OysBio Wallet pins the chat contract from its own list (wallet/src/private/net.js): the key that a message is locked with is
// then checked against keyHash() of that contract through the wallet's own node, so an explorer that hands out another key cannot
// read what is locked with it. On a web page the server that answers also serves the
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

// OysBio Names as recipients: a chat, a public message or a group member may be typed as a name ("yourname", 5 to 10 characters,
// a-z and 0-9; docs/oysbio-names.md). The name is turned into its address only by addressOf() of the network's Names contract: a
// name that is not registered, or has expired, gives no address, so nothing is sent to it. OysBio Wallet pins the Names contract
// of each network (pinNames) and reads addressOf() through its own node, like the chat key above; a web page asks the explorer
// that serves it (GET /api/names/resolve, itself a read of addressOf on the chain). An answer is kept for a minute; a name that
// does not resolve is never kept.
const NAMES_READ = parseAbi(['function addressOf(string name) view returns (address)']);
const ADDR = /^0x[0-9a-f]{40}$/;
const ZERO = /^0x0{40}$/;
let namesPinned = null;
export function pinNames(address) {
  namesPinned = /^0x[0-9a-fA-F]{40}$/.test(String(address || '')) ? String(address).toLowerCase() : null;
}
/** What a person typed, read as an OysBio name ("YourName " -> "yourname"); null when it cannot be one. */
export function chatName(s) {
  const t = String(s || '').trim().toLowerCase();
  return /^[a-z0-9]{5,10}$/.test(t) ? t : null;
}
export const NAME_UNKNOWN = (name) => `The name ${name} is not registered or has expired. Check the spelling, or enter the address (0x…).`;
const NAME_DOWN = 'OysBio names cannot be checked right now. Try again in a moment, or enter the address (0x…).';
// The warnings of the send screens: other held names that look almost
// the same and point elsewhere, and a holder that changed in the last 90 days. They come from the explorer's /api/names/resolve
// (lookalikes, holder) and only count for the very name and address read above; they never change the address, which comes from
// the chain (in OysBio Wallet from its own node). No answer, or another name or address in it, gives no warning, never an error.
const shortAddr = (a) => `${a.slice(0, 8)}…${a.slice(-6)}`;
// at most 5 s for the warnings, so an explorer that does not answer never holds up a name the node already resolved
const within = (p, ms) => {
  let id;
  return Promise.race([p, new Promise((r) => { id = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(id));
};
export function nameWarnings(name, address, r) {
  const out = [];
  if (!r || typeof r !== 'object' || r.name !== name || String(r.address || '').toLowerCase() !== address) return out;
  const looks = (Array.isArray(r.lookalikes) ? r.lookalikes : [])
    .map((l) => ({ name: chatName(l && l.name), address: String((l && l.address) || '').toLowerCase() }))
    .filter((l) => l.name && l.name !== name && ADDR.test(l.address) && l.address !== address)
    .slice(0, 5);
  if (looks.length) out.push(`Careful: ${looks.map((l) => `${l.name} (${shortAddr(l.address)})`).join(', ')} ${looks.length > 1 ? 'look' : 'looks'} almost the same as ${name} and ${looks.length > 1 ? 'point' : 'points'} to another address. Check that ${name} (${shortAddr(address)}) is the one you mean.`);
  const h = r.holder;
  if (h && typeof h === 'object' && h.recent === true) {
    const since = Number(h.since);
    const day = Number.isFinite(since) && since > 0 ? new Date(since * 1000).toISOString().slice(0, 10) : '';
    const prev = ADDR.test(String(h.previous || '').toLowerCase()) ? String(h.previous).toLowerCase() : '';
    out.push(`${name} changed hands${day ? ` on ${day}` : ' recently'}${prev ? `; before that it pointed to ${shortAddr(prev)}` : ''}. Messages and payments now go to ${shortAddr(address)}: compare the full address with the person.`);
  }
  return out;
}
const nameCache = new Map(); // name -> { at, address, warn }
/** -> { name, address, warn } with the address in lower case, read on the chain, and warn: the warnings to show (nameWarnings);
 * throws a plain-language error with code 'name'. */
export async function resolveChatName(text) {
  const name = chatName(text);
  if (!name) throw fault('name', 'An OysBio name has 5 to 10 characters: a-z and 0-9 only.');
  const hit = nameCache.get(name);
  if (hit && Date.now() - hit.at < 60_000) return { name, address: hit.address, warn: hit.warn };
  let address = null;
  let extra = null;
  if (namesPinned) {
    const data = encodeFunctionData({ abi: NAMES_READ, functionName: 'addressOf', args: [name] });
    const out = await rpcCall('eth_call', [{ to: namesPinned, data }, 'latest']).catch(() => null);
    let a = null;
    try { a = out ? String(decodeFunctionResult({ abi: NAMES_READ, functionName: 'addressOf', data: out })).toLowerCase() : null; } catch { a = null; }
    if (!a || !ADDR.test(a)) throw fault('name', NAME_DOWN);
    address = ZERO.test(a) ? null : a;
    // the warnings only: the address above stays the one the node gave
    if (address) extra = await within(api(`/names/resolve?name=${name}`).catch(() => null), 5000);
  } else {
    let r;
    try {
      r = await api(`/names/resolve?name=${name}`);
    } catch (e) {
      if (e && e.status === 404) r = null;
      else throw fault('name', NAME_DOWN);
    }
    const a = r && r.name === name ? String(r.address || '').toLowerCase() : '';
    address = ADDR.test(a) && !ZERO.test(a) ? a : null;
    extra = r;
  }
  if (!address) throw fault('name', NAME_UNKNOWN(name));
  const warn = nameWarnings(name, address, extra);
  if (nameCache.size > 200) nameCache.clear();
  nameCache.set(name, { at: Date.now(), address, warn });
  return { name, address, warn };
}
async function chainOf() {
  if (chainId == null) await info().catch(() => null);
  return chainId;
}
const keyCache = new Map(); // address -> { at, key, keys: [{ key, block }] newest first }
// The published key of an address (null: none, or one that cannot be used). all: also its earlier keys with their blocks; they
// are kept for 10 minutes, so reading does not ask the server for the keys of every sender at every look; shape() asks again when
// a signature does not fit.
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
// ways is refused before a key is published). onAsk(n, of) tells the page which signature is asked. current(): the account the
// page uses now; when it is another one by the time the wallet has answered, no keys are given out, so the page never reads or
// writes for one account with the keys of another.
export async function openKeys(account, { published = null, onAsk = () => {}, current = () => account } = {}) {
  const text = cc.keyText(account);
  const sign = async () => {
    const sig = await rpcCall('personal_sign', [stringToHex(text), account]);
    if (String(current() || '').toLowerCase() !== String(account).toLowerCase()) throw fault('moved', 'Your wallet uses another account now. Nothing was opened; start again with this account.');
    return sig;
  };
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

// The block of a transaction that went through. No receipt within the waiting time is not a failure: the message (and the coins
// with it) may still arrive, so the page must not offer to send it again.
async function mined(hash) {
  const r = await waitForReceipt(hash);
  if (!r) throw Object.assign(fault('tx', 'It was sent, but its confirmation has not been seen yet. Do not send it again: look for it in your wallet or on the explorer first.'), { unsure: true });
  if (r.status !== '0x1') throw fault('tx', 'The transaction did not go through. Try again.');
  return { hash, block: Number(BigInt(r.blockNumber)) };
}

// One transaction: publish (or replace) the chat key. -> receipt
export async function publishKey(chat, keys, onStep = () => {}, from = undefined) {
  onStep('wallet');
  const hash = await sendTransaction({ to: chat, data: encodeFunctionData({ abi: ABI, functionName: 'setKey', args: [keys.bundleHex] }), gas: 'estimate', expect: from });
  onStep('block', hash);
  return mined(hash);
}

// A normal message (who writes to whom is public; coins may go with it). -> { hash, block }
export async function sendMessage({ chat, keys, from, to, text, re = null, value = 0n, onStep = () => {} }) {
  const k = await lockKeyOf(to);
  if (!k.key) throw fault('nokey', 'This address has not opened OysBio Chat yet.');
  const env = cc.seal({ me: keys, from, to, toBundle: k.key, text, re, kind: value > 0n ? 'pay' : 'text', chain: await chainOf() });
  return sendData({ chat, from, to, data: env, value, onStep });
}

// A public message: plain text that anyone can read, from the sender's wallet; no chat keys on either side. -> { hash, block }
export async function sendPublic({ chat, from, to, text, re = null, value = 0n, onStep = () => {} }) {
  return sendData({ chat, from, to, data: cc.publicMessage({ text, re, kind: value > 0n ? 'pay' : 'text' }), value, onStep });
}

// from: the account the message was written with; another one in the wallet is refused
async function sendData({ chat, from, to, data, value, onStep }) {
  onStep('wallet');
  const hash = await sendTransaction({ to: chat, data: encodeFunctionData({ abi: ABI, functionName: 'send', args: [to, cc.toHex(data)] }), value, gas: 'estimate', expect: from });
  onStep('block', hash);
  return mined(hash);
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
    // one message that cannot be locked or sent never stops the others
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
    // busy or away: the page can offer the wallet way instead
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
  // a sealed message my own key does not open may be one of my groups
  if (!o) return sealed ? groupTry(raw, me) : null;
  // group messages are kept apart (groups()), never shown in a conversation; they only count when they came through the relay
  if (cg.GROUP_KINDS.has(o.body.k)) {
    if (sealed) await groupOwn(o, raw, me);
    return null;
  }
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
    id: o.id, from: o.body.f, to: o.body.t, text: cc.cleanText(o.body.m), at: cc.boundAt(o.body.a), kind: o.body.k, re: o.body.r || null, x: o.body.x || null,
    value: sealed ? '0' : raw.value, sealed, block: raw.block, tx: raw.tx, log: raw.log, check,
  };
}

// A public message as the pages show it (the chain names its sender and receiver), or null.
function publicOf(raw) {
  const p = cc.readPublic(raw.data);
  if (!p) return null;
  return {
    id: cc.publicId(raw.tx, raw.log), from: raw.from, to: raw.to, text: cc.cleanText(p.m), at: cc.boundAt(p.a), kind: p.k, re: p.r, x: null,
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
  me = String(me).toLowerCase();
  useGroups(me);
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

// Conversations: one per other address, newest first. Anyone can seal a message that names another sender, so `last` is the newest
// message whose signature fits; one that does not fit stands there only when the conversation has no other.
export function conversations(messages, me) {
  const by = new Map();
  for (const m of messages) {
    const other = m.from === me ? m.to : m.from;
    const c = by.get(other) || { address: other, last: null, count: 0, sealed: 0 };
    c.count++;
    if (m.sealed) c.sealed++;
    const ok = m.check === 'ok';
    const newer = !c.last || m.block > c.last.block || (m.block === c.last.block && (m.log || 0) > (c.last.log || 0));
    if (!c.last || (ok === (c.last.check === 'ok') ? newer : ok)) c.last = m;
    by.set(other, c);
  }
  return [...by.values()].sort((a, b) => b.last.block - a.last.block || (b.last.log || 0) - (a.last.log || 0));
}

// ---- groups (chat-group.js, docs/chat.md "Groups") ----
// What the keys of `me` opened so far that belongs to groups: invites (group keys), group messages and public groups followed
// by their link. Kept in this tab only, for one address at a time; nothing is stored here (the page keeps followed links).
let gMe = null;
let gItems = new Map(); // envelope id (or 'follow:' + g) -> item
let gMap = new Map(); // g -> group, from buildGroups
let gDirty = false;
const gScanned = new Set(); // `${g}:${epoch}`: keys whose older messages were looked for
let gVersion = 0;
const handedGroup = new Set();
function useGroups(me) {
  const m = me ? String(me).toLowerCase() : null;
  if (m === gMe) return;
  gMe = m;
  gItems = new Map();
  gMap = new Map();
  gDirty = false;
  gScanned.clear();
  handedGroup.clear();
  gVersion++;
}
export function resetGroups() { useGroups(null); }
// changes each time something about the groups was learned (the page redraws then)
export const groupsVersion = () => gVersion;
function addItem(it) {
  const old = gItems.get(it.id);
  // one copy per envelope: a copy from the chain before one the page read back after sending, a signed one before one without,
  // then the first on the chain (as mergeCopies)
  if (old) {
    if (!!old.local !== !!it.local) { if (it.local) return; }
    else if ((old.check === 'ok') !== (it.check === 'ok') ? old.check === 'ok' : old.block <= it.block) return;
  }
  gItems.set(it.id, it);
  gDirty = true;
  gVersion++;
}
function groupState() {
  if (gDirty) {
    gMap = cg.buildGroups([...gItems.values()], gMe);
    gDirty = false;
  }
  return gMap;
}
async function signerKeys(address, fresh) {
  return (await keyOf(address, { all: true, fresh }).catch(() => ({ keys: [] }))).keys || [];
}
// a group message: the signature against the sender's published keys; the receiver must be the group's own address
async function groupCheck(opened, g, block) {
  const chain = await chainOf();
  const look = async (fresh) => cg.checkGroup(opened, { g, senderKeys: await signerKeys(opened.body.f, fresh), block, chain });
  const c = await look(false);
  return c === 'unsigned' ? look('stale') : c;
}
// via: 'group' (a group key opened it; sid: which key) or 'own' (my own chat key: my sent copy); opened is kept to check it
// again later
function msgItem(o, m, raw, check, via, sid = null) {
  return { type: 'msg', id: o.id, g: m.g, epoch: m.epoch, sid, msg: m, from: o.body.f, text: m.type === 'text' ? cc.cleanText(o.body.m) : '', re: o.body.r || null,
    at: cc.boundAt(o.body.a), block: raw.block, log: raw.log, tx: raw.tx, check, via, local: !!raw.local, opened: o };
}
// a group-kind message that my own key opened: an invite for me (or one I handed out as admin), or my own group message
async function groupOwn(o, raw, me) {
  if (me !== gMe) return;
  if (o.body.k === 'group-key') {
    const inv = cg.inviteOf(o.body);
    if (!inv) return;
    const chain = await chainOf();
    const look = async (fresh) => cc.checkFrom(o, { onChain: null, me, senderKeys: await signerKeys(o.body.f, fresh), block: raw.block, chain });
    let check = await look(false);
    if (check === 'unsigned') check = await look('stale');
    if (check === 'not-mine') return;
    addItem({ type: 'invite', id: o.id, inv, block: raw.block, log: raw.log, tx: raw.tx, check, local: !!raw.local });
    return;
  }
  // a group message that my own key opened: only my own sent copy. Anyone who knows a group's id could lock a "group" message for
  // my key alone, without holding the group key
  if (o.body.f !== me) return;
  const m = cg.groupMsgOf(o.body);
  if (!m) return;
  // and only with a valid signature: a copy of mine always has one, a text someone else locked for my key in my name does not.
  // The same message is found again with the group key if it was really sent to the group.
  const check = await groupCheck(o, m.g, raw.block);
  if (check === 'ok') addItem(msgItem(o, m, raw, check, 'own'));
}
// a sealed message for one of my groups
async function groupTry(raw, me, only = null) {
  if (me !== gMe) return null;
  const keys = only || cg.keysFor(groupState(), raw.block);
  if (!keys.length) return null;
  const r = cg.openGroup(raw.data, keys);
  if (!r) return null;
  // in a public group anyone holds the key: a sender on none of its lists is not shown anyway, so their published keys are not
  // looked up; the message is checked when a list names them
  const G = groupState().get(r.g);
  const skip = G && (G.pub || G.candidate) && !G.ever.has(r.opened.body.f);
  addItem(msgItem(r.opened, r.msg, raw, skip ? 'skipped' : await groupCheck(r.opened, r.g, raw.block), 'group', r.sid));
  return null;
}
// messages passed by above whose sender a member list now names: checked now
async function recheckSkipped(me) {
  const state = groupState();
  for (const it of [...gItems.values()]) {
    if (me !== gMe) return;
    if (it.type !== 'msg' || it.check !== 'skipped') continue;
    const G = state.get(it.g);
    if (!G || !G.ever.has(it.from)) continue;
    it.check = await groupCheck(it.opened, it.g, it.block);
    gDirty = true;
    gVersion++;
  }
}

// Group keys learned after the older pages were read: those pages are read again for them, down to where each key began
// (for a public group: to the first page). -> the number of group messages found
export async function groupCatchUp(me, { maxPages = 400 } = {}) {
  me = String(me).toLowerCase();
  if (me !== gMe) return 0;
  await recheckSkipped(me);
  const todo = [];
  for (const G of groupState().values()) for (const k of G.keys) if (!gScanned.has(`${k.g}:${k.epoch}:${k.sid}`)) todo.push(k);
  if (!todo.length) return 0;
  const floor = Math.max(0, Math.min(...todo.map((k) => (k.start || 0) - cg.GRACE_BLOCKS)));
  const was = gItems.size;
  let before;
  for (let i = 0; i < maxPages; i++) {
    const s = await api(`/chat/sealed${before === undefined ? '' : `?before=${before}`}`);
    for (const m of s.messages) {
      if (m.block < floor) continue;
      const keys = todo.filter((k) => !(k.start && m.block < k.start - cg.GRACE_BLOCKS));
      if (keys.length) await groupTry(m, me, keys).catch(() => null);
    }
    if (!s.next || s.next < floor) break;
    before = s.next;
  }
  if (me !== gMe) return 0;
  for (const k of todo) gScanned.add(`${k.g}:${k.epoch}:${k.sid}`);
  await recheckSkipped(me);
  return Math.max(0, gItems.size - was);
}

// Every group of `me`, newest first (chat-group.js buildGroups: name, admin, isAdmin, pub, follow, member, canWrite, roster,
// out, left, waiting, messages, hidden, last, lastBlock)
export function groups(me) {
  if (String(me || '').toLowerCase() !== gMe) return [];
  // a link alone shows a group once its member list was read, and only when its admin signed it public: a link of a private group
  // shows nothing
  return [...groupState().values()].filter((G) => (G.epoch > 0 || G.out) && (G.isAdmin || G.myInvite || G.roster) && (!G.candidate || G.pub))
    .sort((a, b) => b.lastBlock - a.lastBlock);
}
export const groupLink = cg.groupLink;
// Read a public group by its link (admin-salt). -> its id; groupCatchUp() then reads its messages
export function followGroup(me, link) {
  me = String(me).toLowerCase();
  useGroups(me);
  const p = cg.parseLink(link);
  if (!p) throw fault('group', 'This is not a group link.');
  addItem({ type: 'follow', id: `follow:${p.g}`, g: p.g, admin: p.admin, salt: p.salt, block: 0, check: 'ok' });
  return p.g;
}
export function unfollowGroup(me, g) {
  if (String(me || '').toLowerCase() !== gMe || !gItems.delete(`follow:${g}`)) return;
  gDirty = true;
  gVersion++;
}

// Several sealed messages through the relay: in requests of at most relay.many.max, each with one small proof of work over
// all of them. A server without /chat/relay-many takes them one by one.
// -> { last: { hash, block } of the last one, at: per envelope its { hash, block }, or null when the relay had it already }
let many = null;
async function manyConf() {
  if (!many) {
    const c = await api('/chat').catch(() => null);
    const m = c && c.relay && c.relay.many;
    // max 0 (or more work than a page does): one by one
    const max = m ? Number(m.max) | 0 : 0;
    const bits = m ? Number(m.powBits) | 0 : 0;
    many = max > 0 && bits >= 0 && manyPowBits(bits, Math.min(24, max)) <= MANY_POW_CAP ? { max: Math.min(24, max), bits } : { max: 0, bits: 0 };
  }
  return many;
}
async function relayMany(envs, onStep = () => {}) {
  const at = envs.map(() => null);
  if (!envs.length) return { last: null, at };
  await manyConf();
  if (!many.max) {
    for (let i = 0; i < envs.length; i++) at[i] = await relay(envs[i], onStep);
    return { last: at[at.length - 1], at };
  }
  const hexes = envs.map((e) => cc.toHex(e).toLowerCase());
  let last = null;
  for (let i = 0; i < hexes.length; i += many.max) {
    const part = hexes.slice(i, i + many.max);
    onStep('relay', { done: i, of: hexes.length });
    const body = { data: part };
    // base bits + ceil(log2(count)): never less work per message than single ones
    if (many.bits > 0) body.pow = await relayWork(part.join(''), manyPowBits(many.bits, part.length), MANY_POW_CAP);
    let r;
    try {
      r = await post('/chat/relay-many', body);
    } catch (e) {
      if (e.status === 429 || e.status === 503) throw fault('busy', e.message);
      if (e.status === 404) {
        many = { max: 0, bits: 0 };
        const rest = await relayMany(envs.slice(i), onStep);
        rest.at.forEach((x, k) => { at[i + k] = x; });
        return { last: rest.last || last, at };
      }
      throw e;
    }
    if (!r.id) continue; // all of them on their way already
    last = await waitJob(r.id, r.wait, onStep);
    for (let k = 0; k < part.length; k++) at[i + k] = last;
  }
  return { last, at };
}
async function waitJob(id, wait, onStep) {
  const end = Date.now() + Math.max(60, (wait || 10) * 6) * 1000;
  while (Date.now() < end) {
    await sleep(2500);
    const s = await api(`/chat/relay?id=${id}`).catch(() => null);
    if (s && s.state === 'done') return { hash: s.tx, block: s.block };
    if (s && s.state === 'failed') throw fault('relay', s.error || 'The relay could not send these messages. Try again.');
    if (s && s.state === 'sent') onStep('block', s.tx);
  }
  throw fault('relay', 'The relay has not confirmed the messages yet. Look again in a minute before you try again.');
}

// The published chat keys of members, a few at a time. -> Map address -> key (members without a usable key are left out)
async function memberKeys(list) {
  const out = new Map();
  const todo = [...list];
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, async () => {
    while (todo.length) {
      const a = todo.shift();
      const k = await lockKeyOf(a).catch(() => ({ key: null }));
      if (k.key) out.set(a, k.key);
    }
  }));
  return out;
}
const groupOf = (G) => ({ g: G.g, salt: G.salt, admin: G.admin, name: G.name, epoch: G.epoch, secret: G.secret, rev: G.rev, pub: !!G.pub });
// What a plan sends, in this order: the key to the admin (so its other devices find it) and the new member list in the first
// request, so the list of an epoch is on the chain before any of its keys goes to a member; then the key to every member in
// inviteTo that has a chat key, and the note to removed members. A plan of more than one request sends the list once more at its
// end, so a member whose key came later also finds it after their key.
// -> { envs, waiting: members without a chat key }
async function planEnvelopes(plan, keys) {
  const chain = await chainOf();
  const admin = plan.group.admin;
  const others = [...new Set([...plan.inviteTo, ...plan.outTo])].filter((a) => a !== admin);
  const found = await memberKeys(others);
  const roster = () => cg.sealRoster({ me: keys, group: plan.group, roster: plan.roster, chain });
  const envs = [cg.sealInvite({ me: keys, group: plan.group, to: admin, toBundle: keys.bundle, chain }), ...roster()];
  const waiting = [];
  for (const a of plan.inviteTo) {
    if (a === admin) continue;
    if (found.has(a)) envs.push(cg.sealInvite({ me: keys, group: plan.group, to: a, toBundle: found.get(a), chain }));
    else waiting.push(a);
  }
  for (const a of plan.outTo) if (found.has(a)) envs.push(cg.sealInvite({ me: keys, group: plan.group, to: a, toBundle: found.get(a), out: true, chain }));
  if (envs.length > Math.max(1, (await manyConf()).max)) envs.push(...roster());
  return { envs, waiting };
}
// What was sent is read back at once (my own key opens the sender copy), each with the block of its own request, as a copy that
// the one read from the chain replaces; one without a block (the relay had it already) is left to the chain
async function readBack(env, r, keys, me) {
  if (!r || !Number.isSafeInteger(r.block)) return;
  const o = cc.open(env, keys);
  if (o) await groupOwn(o, { block: r.block, log: 0, tx: r.hash || null, local: true }, me);
}
async function runPlan(plan, keys, me, onStep) {
  const { envs, waiting } = await planEnvelopes(plan, keys);
  const { last, at } = await relayMany(envs, onStep);
  for (let i = 0; i < envs.length; i++) await readBack(envs[i], at[i], keys, me);
  return { g: plan.group.g, waiting, sent: envs.length, ...(last || {}) };
}

// A new group: me is its admin. members: addresses (me is added); pub: a public group. -> { g, waiting, sent, hash, block }
export async function createGroup({ keys, me, name, members, pub = false, onStep = () => {} }) {
  me = String(me).toLowerCase();
  useGroups(me);
  return runPlan(cg.planCreate({ admin: me, name, members, pub }), keys, me, onStep);
}
function adminGroup(me, g) {
  const G = groupState().get(g);
  if (!G || !G.isAdmin || String(me).toLowerCase() !== G.admin) throw fault('group', 'Only the admin of this group can change its members.');
  if (!G.roster || !G.secret) throw fault('group', 'The member list of this group has not been read yet. Wait a moment and try again.');
  return G;
}
// Right before a change of members the newest messages are read once more: if another window or device of the admin changed the
// members meanwhile, this change is refused instead of making a second key for the same epoch
async function sameAsChain(me, keys, G) {
  const s = await api('/chat/sealed');
  for (const m of s.messages) await shape(m, me, keys, true).catch(() => null);
  await groupCatchUp(me, { maxPages: 20 }).catch(() => 0);
  const now = groupState().get(G.g);
  if (!now || now.epoch !== G.epoch || now.sid !== G.sid || now.rev !== G.rev || !!now.conflict !== !!G.conflict) {
    throw fault('group', 'The members of this group were changed in another window or device just now. Look at the list again, then make your change.');
  }
  return now;
}
// the members a change starts from: after two changes made at once, the winning list less everyone either of them removed
const baseOf = (G) => (G.conflict ? G.fixRoster : G.roster);
// More members (admin only). A private group gets a new key for everyone on the new list, so the new members read what is written
// from now on and not before; a public group hands them its one key (they read everything).
export async function addMembers({ keys, me, g, add, onStep = () => {} }) {
  me = String(me).toLowerCase();
  const G = await sameAsChain(me, keys, adminGroup(me, g));
  return runPlan(cg.planAdd(groupOf(G), baseOf(G), add), keys, me, onStep);
}
// Fewer members (admin only): a private group gets a new key for those who stay, so the removed ones cannot read what comes
// after; a public group a new list, so what they write is not shown.
export async function removeMembers({ keys, me, g, remove, onStep = () => {} }) {
  me = String(me).toLowerCase();
  const G = await sameAsChain(me, keys, adminGroup(me, g));
  return runPlan(cg.planRemove(groupOf(G), baseOf(G), remove), keys, me, onStep);
}
// After two changes of members made at once (another window or device): a new key for the winning list less everyone either
// change removed; those left out are told (admin only, private groups)
export async function rekeyGroup({ keys, me, g, onStep = () => {} }) {
  me = String(me).toLowerCase();
  const G = await sameAsChain(me, keys, adminGroup(me, g));
  if (!G.conflict) throw fault('group', 'This group needs no new key.');
  return runPlan(cg.planRekey(groupOf(G), G.fixRoster, G.fixOut), keys, me, onStep);
}
function writerGroup(me, g) {
  const G = groupState().get(g);
  if (!G || !G.canWrite) throw fault('group', 'You are not a member of this group.');
  return G;
}
// A text to a group, through the relay. -> { hash, block }
export async function sendGroupText({ keys, me, g, text, re = null, onStep = () => {} }) {
  me = String(me).toLowerCase();
  const G = writerGroup(me, g);
  const env = cg.sealText({ me: keys, from: me, group: groupOf(G), text, re, chain: await chainOf() });
  const r = await relay(env, onStep);
  await readBack(env, r, keys, me);
  return r;
}
// Leave a group (a member; the admin removes members instead). The admin's app then offers to remove them.
export async function leaveGroup({ keys, me, g, onStep = () => {} }) {
  me = String(me).toLowerCase();
  const G = writerGroup(me, g);
  if (G.isAdmin) throw fault('group', 'The admin cannot leave: remove the other members instead.');
  const env = cg.sealLeave({ me: keys, from: me, group: groupOf(G), chain: await chainOf() });
  const r = await relay(env, onStep);
  await readBack(env, r, keys, me);
  return r;
}
// The admin's app hands the current key to members who had no chat key before (like deliverWaiting): only to members on the list
// of the current epoch who were never removed at that list or later (chat-group.js waiting), then that list again, so a key that
// comes long after the list still finds it. -> the number of keys handed
export async function deliverGroupWaiting(me, keys) {
  me = String(me).toLowerCase();
  if (me !== gMe) return 0;
  const chain = await chainOf();
  const envs = [];
  const marks = [];
  for (const G of groupState().values()) {
    if (!G.isAdmin || !G.secret || G.unfinished || G.conflict || !G.waiting.length) continue;
    const todo = G.waiting.filter((a) => !handedGroup.has(`${G.g}:${G.epoch}:${a}`));
    if (!todo.length) continue;
    const found = await memberKeys(todo);
    const plan = cg.planWaiting(G, [...found.keys()]);
    if (!plan) continue;
    for (const a of plan.inviteTo) {
      envs.push(cg.sealInvite({ me: keys, group: plan.group, to: a, toBundle: found.get(a), chain }));
      marks.push(`${G.g}:${G.epoch}:${a}`);
    }
    envs.push(...cg.sealRoster({ me: keys, group: plan.group, roster: plan.roster, chain }));
  }
  if (!marks.length) return 0;
  marks.forEach((k) => handedGroup.add(k));
  try {
    await relayMany(envs);
  } catch {
    marks.forEach((k) => handedGroup.delete(k)); // the next look tries again
    return 0;
  }
  return marks.length;
}
