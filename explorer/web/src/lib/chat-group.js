// OysBio Chat groups (22 Dec 2026): many members, on the same contract and in the same envelope as every other message
// (chat-crypto.js, contracts/src/OysBioChat.sol, docs/chat.md "Groups"). Nothing new is deployed and nothing new is published.
//
// A group has one admin (the address that made it), a name, a list of at most GROUP_MAX members and a group key per epoch.
//   group id   g = the first 32 hex characters of sha256("oysbio-chat group v1" | admin | salt): the id names its admin, so
//              nobody else can hand out keys or lists in a group's name
//   group key  32 random bytes per epoch, made by the admin's app. From it come a full chat key bundle (X25519, Ed25519,
//              ML-KEM-768, the layout of chat-crypto.js), so a group message is locked like a message to one address
//   group address  a made-up address from the id (nobody holds its key): the receiver named inside every group message
//
// Three kinds of sealed messages, all of the one envelope size, all through the relay:
//   'group-key'  admin -> one member, locked for that member's published chat key (and the admin): the group id, its salt,
//                name, epoch, list revision and the group key. With out: 1 and no key it tells a member that they were removed.
//   'group'      member -> group, locked for the group key of the epoch (and the sender): a text (m), a list part of the admin
//                (x.l: the members, 40 to a part) or a member leaving (x.q = 1)
// Members find their 'group-key' messages like any private message (their own key opens them), then try the group keys on
// the other sealed messages. In a private group every change of members starts a new epoch with a new key (review of 22 Dec
// 2026, GC5): adding members hands the new key to everyone on the new list, so a new member reads from the moment they are
// added and not what came before; removing members hands it to those who stay only, so a removed member cannot read what
// comes after. The new member list goes first, then the keys (GC1): a key is only ever handed to an address on the list of
// its own epoch. Two windows or devices of the admin that change the members at once make two keys for one epoch: every
// reader picks the same one (keyId, the list that came first), nobody writes under such an epoch, and the admin's app offers
// a new key for the winning list less everyone that either change removed (re-review 22 Dec 2026, GC11). A member list
// names the key it belongs to (x.h).
//
// Two sorts of groups (decided 22 Dec 2026):
//   private  members only: the group key is random, as above
//   public   anyone with the group's link can read: the key comes from the group id itself (publicSecret), the link holds the
//            admin and the salt, so the id is checked against its admin. Only members write: the page shows no message from
//            an address that is not on the member list in force at its block, and none without a valid signature (GC4).
//            Removing a member needs no new key (everyone may read anyway); it takes their messages from the page from then
//            on. Epoch is always 1. A group is taken as public only from what its admin signed (an invite or a member list
//            with pub: 1), never from a link alone (GC2).
//
// Nothing here talks to the network: chat-client.js does that.
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { x25519, ed25519 } from '@noble/curves/ed25519';
import { ml_kem768 } from '@noble/post-quantum/ml-kem';
import { randomBytes, concatBytes, utf8ToBytes, bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as cc from './chat-crypto.js';

// The two kinds of group messages. chat-crypto.js stays byte for byte the copy that OysBio Wallet pins (audit-20261222.test.mjs,
// WF6), so it does not name them; this module adds them to its KINDS when it loads. An app that never loads it (OysBio Wallet up
// to 0.10, an older page) still refuses both kinds: open() gives nothing for them and the message is passed by.
// 'group-key': the admin hands a group key to one member. 'group': a message locked for the group's key.
export const GROUP_KINDS = new Set(['group', 'group-key']);
for (const k of GROUP_KINDS) cc.KINDS.add(k);

export const GROUP_MAX = 100; // members, the admin included
export const PART = 40; // members in one list message (40 addresses fill most of a message)
export const PARTS_MAX = Math.ceil(GROUP_MAX / PART);
export const NAME_MAX = 40;
// a message locked with the key of an epoch that was replaced is still shown when it came within this many blocks of the
// new epoch (it may have been on its way); later ones are not shown (a removed member may still hold the old key)
export const GRACE_BLOCKS = 30;
// ... and within this many blocks when its sender is on the newer list (an honest page that had not read the new key yet);
// the sender always sees their own, with a note (re-review 22 Dec 2026, GC15)
export const LATE_BLOCKS = 600;

const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);
const isHex = (s, n) => typeof s === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(s);
const isEpoch = (e) => Number.isSafeInteger(e) && e >= 1 && e <= 1e6;
const isRev = isEpoch;
// control, bidi and zero-width characters out (GC10)
export const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, NAME_MAX);

export function groupId(admin, salt) {
  if (!isAddr(admin) || !isHex(salt, 32)) throw new Error('groupId: admin and salt');
  return bytesToHex(sha256(utf8ToBytes(`oysbio-chat group v1\n${admin.toLowerCase()}\n${salt}`))).slice(0, 32);
}
export const groupAddr = (g) => '0x' + bytesToHex(sha256(utf8ToBytes(`oysbio-chat group address v1\n${g}`))).slice(0, 40);
// The key of a public group: anyone who knows the id can make it, that is the point
export const publicSecret = (g) => bytesToHex(sha256(utf8ToBytes(`oysbio-chat public group v1\n${g}`)));
// The id of a group key (16 hex characters): names the key a member list belongs to, and orders two keys of one epoch
export const keyId = (secret) => bytesToHex(sha256(utf8ToBytes(`oysbio-chat group key id v1\n${secret}`))).slice(0, 16);
// The link of a group: admin and salt (the id comes from them, so a link cannot name a group of another admin)
export const groupLink = (G) => `${G.admin.toLowerCase()}-${G.salt}`;
export function parseLink(s) {
  const m = /^(0x[0-9a-f]{40})-([0-9a-f]{32})$/.exec(String(s || '').trim().toLowerCase());
  if (!m) return null;
  return { admin: m[1], salt: m[2], g: groupId(m[1], m[2]) };
}

// The chat keys of a group in one epoch, in the shape of chat-crypto.js keysFrom (cc.open and cc.seal take them).
const keyCache = new Map();
export function groupKeys(secret, g, epoch) {
  if (!isHex(secret, 64) || !isHex(g, 32) || !isEpoch(epoch)) throw new Error('groupKeys: secret, group and epoch');
  const id = `${g}:${epoch}:${secret}`;
  if (keyCache.has(id)) return keyCache.get(id);
  const okm = hkdf(sha256, hexToBytes(secret), utf8ToBytes(g), utf8ToBytes(`oysbio-chat group keys v1 ${epoch}`), 128);
  const x = okm.slice(0, 32);
  const e = okm.slice(32, 64);
  const kem = ml_kem768.keygen(okm.slice(64, 128));
  const X = x25519.getPublicKey(x);
  const E = ed25519.getPublicKey(e);
  const bundle = concatBytes(Uint8Array.of(cc.VERSION), X, E, kem.publicKey);
  const k = { x, e, ks: kem.secretKey, X, E, K: kem.publicKey, bundle, bundleHex: cc.toHex(bundle), g, epoch };
  if (keyCache.size > 500) keyCache.clear();
  keyCache.set(id, k);
  return k;
}

// members <-> the packed form of a list part (40 hex characters each, no 0x)
export const packMembers = (list) => list.map((a) => a.toLowerCase().slice(2)).join('');
export function unpackMembers(s) {
  if (typeof s !== 'string' || !s.length || s.length % 40 || s.length > PART * 40 || /[^0-9a-f]/.test(s)) return null;
  const out = [];
  for (let i = 0; i < s.length; i += 40) out.push('0x' + s.slice(i, i + 40));
  return out;
}

// A list of members as typed: unique, lower case, the admin first. -> the list, or an error
export function memberList(admin, list, min = 2) {
  const a = String(admin || '').toLowerCase();
  if (!isAddr(a)) throw new Error('Connect your wallet first.');
  const out = [a];
  for (const m of list) {
    const x = String(m || '').trim().toLowerCase();
    if (!isAddr(x)) throw new Error(`Not an address: ${String(m).slice(0, 50)}`);
    if (!out.includes(x)) out.push(x);
  }
  if (out.length < min) throw new Error('Add at least one member.');
  if (out.length > GROUP_MAX) throw new Error(`A group has at most ${GROUP_MAX} members.`);
  return out;
}

// ---- plans: what the admin's app sends ----
// A new group. -> { group, inviteTo, roster }   group: { g, salt, admin, name, epoch, secret, rev }
// pub: a public group (anyone with the link reads; a public group may start with the admin alone)
export function planCreate({ admin, name, members, pub = false }) {
  const n = cleanName(name);
  if (!n) throw new Error('Give the group a name.');
  const roster = memberList(admin, members, pub ? 1 : 2);
  const salt = bytesToHex(randomBytes(16));
  const g = groupId(admin, salt);
  const group = { g, salt, admin: admin.toLowerCase(), name: n, epoch: 1, secret: pub ? publicSecret(g) : bytesToHex(randomBytes(32)), rev: 1, pub: !!pub };
  return { group, inviteTo: roster, roster, outTo: [] };
}
// A group is public only when its key is the one of its id, in epoch 1 (GC2: a group marked public by mistake is private)
export const isPublic = (group) => !!(group && group.pub && group.epoch === 1 && group.secret === publicSecret(group.g));
const sortOf = (group) => ({ ...group, pub: isPublic(group) });
// More members. A private group: a new epoch with a new key for everyone on the new list, so the new members read from the
// moment they are added (GC5). A public group: the key (from its id) goes to the new members, the list gets a new revision.
export function planAdd(group, roster, add) {
  group = sortOf(group);
  const next = memberList(group.admin, [...roster, ...add], 1);
  const fresh = next.filter((a) => !roster.includes(a));
  if (!fresh.length) throw new Error('They are in the group already.');
  if (group.pub) return { group: { ...group, rev: group.rev + 1 }, inviteTo: fresh, roster: next, outTo: [] };
  return { group: { ...group, epoch: group.epoch + 1, secret: bytesToHex(randomBytes(32)), rev: group.rev + 1 }, inviteTo: next, roster: next, outTo: [] };
}
// Fewer members: in a private group a new epoch with a new key for those who stay (the admin too); in a public one a new list
// only. A note goes to those who go.
export function planRemove(group, roster, remove) {
  group = sortOf(group);
  const gone = new Set(remove.map((a) => String(a).toLowerCase()));
  if (gone.has(group.admin)) throw new Error('The admin stays in the group.');
  const next = roster.filter((a) => !gone.has(a));
  const outTo = roster.filter((a) => gone.has(a));
  if (!outTo.length) throw new Error('They are not in the group.');
  if (group.pub) return { group: { ...group, rev: group.rev + 1 }, inviteTo: [group.admin], roster: next, outTo };
  return { group: { ...group, epoch: group.epoch + 1, secret: bytesToHex(randomBytes(32)), rev: group.rev + 1 }, inviteTo: next, roster: next, outTo };
}

// A new key for the same members (admin, private group): after two changes made at once (GC11). roster: the members who get
// it (buildGroups fixRoster), outTo: those told they are out (fixOut).
export function planRekey(group, roster, outTo = []) {
  group = sortOf(group);
  if (group.pub) throw new Error('A public group has one key.');
  const next = memberList(group.admin, roster, 1);
  return { group: { ...group, epoch: group.epoch + 1, secret: bytesToHex(randomBytes(32)), rev: group.rev + 1 }, inviteTo: next, roster: next, outTo: outTo.map((a) => String(a).toLowerCase()).filter((a) => !next.includes(a)) };
}

// ---- sealing ----
const notPublic = (group) => {
  if (group.pub && !isPublic(group)) throw new Error('This group is private: its key is not the public one.');
};
const inviteX = (group, out) => {
  notPublic(group);
  const x = out
    ? { g: group.g, s: group.salt, e: group.epoch, r: group.rev, n: group.name, out: 1 }
    : { g: group.g, s: group.salt, e: group.epoch, r: group.rev, n: group.name, k: group.secret };
  if (group.pub) x.pub = 1;
  return x;
};

// The group key for one member (or, out: true, the note that they were removed). me: the admin's chat keys.
export function sealInvite({ me, group, to, toBundle, out = false, chain = null }) {
  return cc.seal({ me, from: group.admin, to, toBundle, text: '', kind: 'group-key', x: inviteX(group, out), chain });
}
// The member list of a revision, in parts of PART, locked for the group key of the epoch.
export function sealRoster({ me, group, roster, chain = null }) {
  notPublic(group);
  const gk = groupKeys(group.secret, group.g, group.epoch);
  const parts = [];
  for (let i = 0; i < roster.length; i += PART) parts.push(roster.slice(i, i + PART));
  return parts.map((p, i) => cc.seal({ me, from: group.admin, to: groupAddr(group.g), toBundle: gk.bundle, text: '', kind: 'group', chain,
    // the name and the sort go with the list: a reader of a public group has no invite
    x: { g: group.g, e: group.epoch, r: group.rev, p: [i, parts.length], l: packMembers(p), n: group.name, h: keyId(group.secret), ...(group.pub ? { pub: 1 } : {}) } }));
}
// A text to the group. group: { g, epoch, secret } (the current epoch)
export function sealText({ me, from, group, text, re = null, chain = null }) {
  const gk = groupKeys(group.secret, group.g, group.epoch);
  return cc.seal({ me, from, to: groupAddr(group.g), toBundle: gk.bundle, text, re, kind: 'group', chain, x: { g: group.g, e: group.epoch } });
}
// A member leaves (their app shows the group no more; the admin's app offers to remove them, which starts a new epoch).
export function sealLeave({ me, from, group, chain = null }) {
  const gk = groupKeys(group.secret, group.g, group.epoch);
  return cc.seal({ me, from, to: groupAddr(group.g), toBundle: gk.bundle, text: '', kind: 'group', chain, x: { g: group.g, e: group.epoch, q: 1 } });
}

// ---- reading ----
// A 'group-key' message opened by cc.open -> { g, salt, admin, member, epoch, rev, name, secret|null, out } or null.
// The id must name the sender as its admin: a member who passes a key on in their own name is not believed.
export function inviteOf(body) {
  const x = body && body.k === 'group-key' && body.x;
  if (!x || typeof x !== 'object' || !isHex(x.g, 32) || !isHex(x.s, 32) || !isEpoch(x.e) || !isRev(x.r) || typeof x.n !== 'string') return null;
  const out = x.out === 1;
  const pub = x.pub === 1;
  if (!out && !isHex(x.k, 64)) return null;
  if (!isAddr(body.f) || !isAddr(body.t) || groupId(body.f, x.s) !== x.g) return null;
  // a public group has one key, the one from its id, and one epoch
  if (pub && ((!out && x.k !== publicSecret(x.g)) || x.e !== 1)) return null;
  const name = cleanName(x.n);
  if (!name) return null;
  return { g: x.g, salt: x.s, admin: body.f, member: body.t, epoch: x.e, rev: x.r, name, secret: out ? null : x.k, out, pub };
}
// A 'group' message -> { g, epoch, type: 'text'|'roster'|'leave', rev?, part?, of?, members? } or null
export function groupMsgOf(body) {
  const x = body && body.k === 'group' && body.x;
  if (!x || typeof x !== 'object' || !isHex(x.g, 32) || !isEpoch(x.e) || body.t !== groupAddr(x.g)) return null;
  if (x.l != null) {
    const members = unpackMembers(x.l);
    if (!members || !isRev(x.r) || !Array.isArray(x.p) || x.p.length !== 2) return null;
    const [i, n] = x.p;
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(n) || i < 0 || n < 1 || n > PARTS_MAX || i >= n) return null;
    if (x.h != null && !isHex(x.h, 16)) return null;
    return { g: x.g, epoch: x.e, type: 'roster', rev: x.r, part: i, of: n, members, name: cleanName(x.n) || null, pub: x.pub === 1, h: x.h || null };
  }
  if (x.q === 1) return { g: x.g, epoch: x.e, type: 'leave' };
  return { g: x.g, epoch: x.e, type: 'text' };
}

// Try the group keys on an envelope. keys: [{ g, epoch, sid, keys }] -> { opened, g, epoch, sid, msg } or null. The message must
// name the group and the epoch of the key that opened it (and a list the key), so it cannot be moved into another group,
// epoch or key.
export function openGroup(envelope, keys) {
  for (const k of keys) {
    const o = cc.open(envelope, k.keys);
    if (!o) continue;
    const m = groupMsgOf(o.body);
    if (m && m.g === k.g && m.epoch === k.epoch && (!m.h || !k.sid || m.h === k.sid)) return { opened: o, g: k.g, epoch: k.epoch, sid: k.sid || null, msg: m };
  }
  return null;
}
// Who wrote a group message: like chat-crypto.js checkFrom, with the group address as the receiver.
//   -> 'ok' | 'unsigned' | 'copied' | 'network'
export function checkGroup(opened, { g, senderKeys = [], block = null, chain = null }) {
  return cc.checkFrom(opened, { onChain: { from: opened.body.f, to: groupAddr(g) }, me: opened.body.f, senderKeys, block, chain });
}

// ---- the groups of one address, from everything read so far ----
// items: { type: 'follow', g, admin, salt } (a public group by its link),
//        { type: 'invite', inv, block, log, check, local? } and
//        { type: 'msg', g, epoch, sid?, msg, from, text, re, at, id, block, log, tx, check, via: 'group'|'own', local? }
//   via: 'group' when a group key opened it (sid: which key, from openGroup), 'own' when my own chat key did (the sender copy
//   of what I sent; it counts only with a valid signature, GC13)
//   local: read back by the page right after sending (a copy from the chain replaces it; it never sets where a key begins)
// -> Map g -> {
//      g, admin, name, salt, isAdmin, epoch (newest key I hold), secret, sid, rev, out (I was removed or left),
//      keys: [{ g, epoch, sid, start, keys }] (every epoch key I hold), roster (null: not read yet), rosterRev, rosterEpoch,
//      left: [addresses], invited: Map member -> newest epoch handed (admin only), waiting: [members without the current key]
//      (admin only), unfinished (admin: the last change of members has a key but no member list yet: change the members again),
//      conflict (two different keys for the newest epoch: two windows or devices of the admin changed the members at once;
//      nobody writes until the admin gives the group a new key), fixRoster / fixOut (admin, conflict: who gets the new key and
//      who is told they are out), messages: texts, oldest first, with hidden ones left out (late: sent with a replaced key),
//      last: newest signed message, pub (public group), follow (read by its link), member (on the list, may write), canWrite,
//      hidden (not shown) }
export function buildGroups(items, me) {
  const mine = String(me || '').toLowerCase();
  const gs = new Map();
  const get = (inv) => {
    let G = gs.get(inv.g);
    if (!G) {
      G = { g: inv.g, admin: inv.admin, salt: inv.salt, name: inv.name, isAdmin: inv.admin === mine, epoch: 0, secret: null, sid: null, rev: 0, nameRev: 0,
        secrets: new Map(), myInvite: null, invited: new Map(), outs: new Map(), outEpochs: new Map(), rosters: new Map(), leaves: [], texts: [],
        pub: false, follow: false, signedPub: false, signedPrivate: false, candidate: false };
      gs.set(inv.g, G);
    }
    return G;
  };
  const real = (it) => !it.local && Number.isSafeInteger(it.block);
  // every key of an epoch, by its id: two windows of the admin may each have made one (GC11)
  const hold = (G, epoch, secret, block) => {
    const per = G.secrets.get(epoch) || new Map();
    const sid = keyId(secret);
    const k = per.get(sid) || { secret, sid, block: Infinity };
    if (block < k.block) k.block = block;
    per.set(sid, k);
    G.secrets.set(epoch, per);
  };
  // first the keys (invites) that the admin signed, then the messages that need them
  for (const it of items) {
    if (it.type !== 'invite' || it.check !== 'ok') continue;
    const inv = it.inv;
    if (inv.member !== mine && inv.admin !== mine) continue;
    const G = get(inv);
    if (inv.rev >= G.nameRev) { G.name = inv.name; G.nameRev = inv.rev; }
    // where a key begins: its invite on the chain only (GC5, GC7: not a message found under it, not a copy read back)
    if (inv.secret) hold(G, inv.epoch, inv.secret, real(it) ? it.block : Infinity);
    if (inv.pub) G.signedPub = true;
    else G.signedPrivate = true;
    if (inv.admin === mine) {
      // the admin's own record: the newest epoch handed to each member, and the newest list revision that removed them
      if (inv.out) {
        G.outs.set(inv.member, Math.max(G.outs.get(inv.member) || 0, inv.rev));
        G.outEpochs.set(inv.member, Math.max(G.outEpochs.get(inv.member) || 0, inv.epoch));
      } else G.invited.set(inv.member, Math.max(G.invited.get(inv.member) || 0, inv.epoch));
    }
    if (inv.member === mine) {
      const b = G.myInvite;
      const blk = real(it) ? it.block : Infinity;
      // the newest word: a newer epoch, then a newer revision; at one revision a removal wins over a key (GC1)
      const better = !b || inv.epoch > b.epoch || (inv.epoch === b.epoch && (inv.rev > b.rev || (inv.rev === b.rev && (inv.out !== b.out ? inv.out : blk > b.block))));
      if (better) G.myInvite = { ...inv, block: blk };
    }
  }
  // a link names a group; it makes it public for nobody (GC2): its key is only tried, and only when the admin signed nothing
  // private for me. The group shows once a member list that its admin signed as public opens with that key.
  for (const it of items) {
    if (it.type !== 'follow' || !isAddr(it.admin) || !isHex(it.salt, 32) || groupId(it.admin, it.salt) !== it.g) continue;
    const G = get({ g: it.g, admin: it.admin.toLowerCase(), salt: it.salt, name: 'Public group' });
    if (G.signedPrivate) continue;
    G.follow = true;
    if (!G.secrets.has(1)) { hold(G, 1, publicSecret(it.g), 0); G.candidate = true; }
  }
  for (const it of items) {
    if (it.type !== 'msg') continue;
    const G = gs.get(it.g);
    if (!G || !G.secrets.has(it.epoch)) continue;
    // a group message that my own chat key opened (not the group key) counts only as my own sent copy, and only with a valid
    // signature (GC3, GC13): anyone who knows the id could lock one for my key alone, in my name or the admin's
    if (it.via === 'own' && (it.from !== mine || it.check !== 'ok')) continue;
    const sid = it.sid || it.msg.h || null;
    if (sid && !G.secrets.get(it.epoch).has(sid)) continue;
    if (it.msg.type === 'roster') {
      if (it.check !== 'ok' || it.from !== G.admin) continue;
      if (it.msg.pub) G.signedPub = true;
      else G.signedPrivate = true;
      const k = `${it.epoch}:${sid || '-'}:${it.msg.rev}:${it.msg.of}`;
      const r = G.rosters.get(k) || { rev: it.msg.rev, of: it.msg.of, epoch: it.epoch, sid, parts: new Map(), block: Infinity, name: null };
      if (!r.parts.has(it.msg.part)) r.parts.set(it.msg.part, it.msg.members);
      if (Number.isSafeInteger(it.block) && it.block < r.block) r.block = it.block;
      if (it.msg.part === 0 && it.msg.name) r.name = it.msg.name;
      G.rosters.set(k, r);
    } else if (it.msg.type === 'leave') {
      if (it.check === 'ok') G.leaves.push({ ...it, sid });
    } else G.texts.push({ ...it, sid });
  }
  for (const G of gs.values()) {
    // public only from what the admin signed, and never when the admin signed anything private (GC2)
    G.pub = G.signedPub && !G.signedPrivate;
    if (G.candidate && G.signedPrivate) { G.secrets.delete(1); G.follow = false; }
    G.follow = G.follow && G.pub;
    const membersOf = (r) => [...Array(r.of).keys()].flatMap((i) => r.parts.get(i));
    const whole = [...G.rosters.values()].filter((r) => r.parts.size === r.of);
    // one key per epoch wins, by a rule every holder of both gets the same (GC11): the key whose member list came first on the
    // chain, then the lower key id; the invite block only between keys without a whole list; never the order in which this page read them
    const winner = new Map();
    const forks = new Map();
    for (const [e, per] of G.secrets) {
      const listAt = (sid) => Math.min(Infinity, ...whole.filter((r) => r.epoch === e && r.sid === sid).map((r) => r.block));
      // the invite block differs per reader, so it only orders keys without a whole list (GC17)
      const bySid = (a, b) => (a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0);
      const ks = [...per.values()].sort((a, b) => {
        const la = listAt(a.sid), lb = listAt(b.sid);
        if (la !== lb) return la - lb;
        return (Number.isFinite(la) ? 0 : a.block - b.block) || bySid(a, b);
      });
      winner.set(e, ks[0]);
      if (ks.length > 1) forks.set(e, ks.map((k) => k.sid));
    }
    // anyone may read a public group, so everyone reads it from its start
    const startOf = (k) => (G.pub || G.candidate) && k.epoch === 1 ? 0 : (Number.isFinite(k.block) ? k.block : 0);
    const epochs = [...G.secrets.keys()].sort((a, b) => a - b);
    G.epoch = epochs.length ? epochs[epochs.length - 1] : 0;
    G.secret = G.epoch ? winner.get(G.epoch).secret : null;
    G.sid = G.epoch ? winner.get(G.epoch).sid : null;
    G.keys = epochs.flatMap((e) => [winner.get(e), ...[...G.secrets.get(e).values()].filter((k) => k !== winner.get(e))]
      .map((k) => ({ g: G.g, epoch: e, sid: k.sid, start: startOf({ ...k, epoch: e }), keys: groupKeys(k.secret, G.g, e) })));
    // where each epoch began: its first key on the chain
    const starts = new Map();
    for (const k of G.keys) if (!starts.has(k.epoch) || k.start < starts.get(k.epoch)) starts.set(k.epoch, k.start);
    G.starts = starts;
    const nextStart = (e) => { let s = null; for (const [x, b] of starts) if (x > e && b && (s == null || b < s)) s = b; return s; };
    G.conflict = forks.has(G.epoch);
    G.forks = forks;
    // a list counts when its key is the winner of its epoch (an older list without a key id counts too)
    const counts = (r) => !r.sid || !winner.has(r.epoch) || winner.get(r.epoch).sid === r.sid;
    let best = null;
    for (const r of whole) if (counts(r) && (!best || r.epoch > best.epoch || (r.epoch === best.epoch && r.rev > best.rev))) best = r;
    G.roster = best ? membersOf(best) : null;
    G.rosterRev = best ? best.rev : 0;
    G.rosterEpoch = best ? best.epoch : 0;
    if (best && best.name && best.rev >= G.nameRev) { G.name = best.name; G.nameRev = best.rev; }
    G.rev = Math.max(G.rosterRev, G.myInvite ? G.myInvite.rev : 0, ...whole.map((r) => r.rev), ...G.outs.values());
    const ever = new Set([G.admin, ...whole.flatMap(membersOf)]);
    G.ever = ever;
    // removed: my newest word from the admin says so (a key handed after it makes me a member again), or the newest list no
    // longer holds me; left: I said I leave after my newest key
    const removed = !G.isAdmin && ((G.myInvite && G.myInvite.out) || (G.roster && G.myInvite && G.rosterRev >= G.myInvite.rev && !G.roster.includes(mine)));
    const myLeave = G.leaves.filter((l) => l.from === mine).reduce((b, l) => Math.max(b, Number.isSafeInteger(l.block) ? l.block : Infinity), 0);
    const left = !G.isAdmin && G.myInvite && myLeave > G.myInvite.block;
    G.out = !!(removed || left);
    G.leftSelf = !!(left && !removed);
    // in a public group only the members on the list write; whoever follows the link reads
    G.member = !G.out && (G.isAdmin || (G.roster ? G.roster.includes(mine) : !!(G.myInvite && !G.myInvite.out)));
    // two keys for the newest epoch: whoever writes with one of them may reach someone the other change removed, so nobody
    // writes until the admin gives the group a new key (GC11)
    G.canWrite = !!G.secret && G.member && (G.pub || !G.candidate) && !G.conflict;
    G.left = G.roster ? [...new Set(G.leaves.filter((l) => l.epoch === G.epoch && G.roster.includes(l.from) && l.from !== G.admin).map((l) => l.from))] : [];
    // the admin hands the key of the current epoch only to the list of that same epoch, never to an address that a newer or
    // equal revision removed (GC1). A key without its list (a change that stopped halfway) hands nothing: the admin changes
    // the members again, which starts a newer epoch from the last whole list.
    G.unfinished = !!(G.isAdmin && !G.pub && G.epoch > 0 && G.rosterEpoch !== G.epoch);
    G.waiting = G.isAdmin && G.roster && G.rosterEpoch === G.epoch && !G.conflict
      ? G.roster.filter((a) => a !== mine && (G.invited.get(a) || 0) < G.epoch && !((G.outs.get(a) || 0) >= G.rosterRev)) : [];
    // after a fork, the next key goes to the winning list, less anyone that a list of that epoch left out or that a note of
    // that epoch removed: removals of both windows count, additions of the losing one do not (GC11)
    G.fixRoster = null;
    G.fixOut = [];
    if (G.isAdmin && G.conflict) {
      const lists = whole.filter((r) => r.epoch === G.epoch).map((r) => new Set(membersOf(r)));
      const base = G.roster || [];
      G.fixRoster = base.filter((a) => a === G.admin || (lists.every((l) => l.has(a)) && !((G.outEpochs.get(a) || 0) >= G.epoch)));
      const all = new Set([...base, ...lists.flatMap((l) => [...l])]);
      G.fixOut = [...all].filter((a) => !G.fixRoster.includes(a));
    }
    // who may write a message: the admin, or (private) a member on the list of the message's epoch (and key), or (public, or
    // private without a list of that epoch) a member on the list in force at its block. No grace before a list (GC8).
    const lists = whole.filter((r) => Number.isFinite(r.block) && counts(r)).sort((a, b) => a.block - b.block || a.rev - b.rev)
      .map((r) => ({ block: r.block, epoch: r.epoch, members: new Set(membersOf(r)) }));
    const byEpoch = new Map();
    for (const r of whole) byEpoch.set(r.epoch, [...(byEpoch.get(r.epoch) || []), { sid: r.sid, set: new Set(membersOf(r)) }]);
    const memberAt = (m) => {
      if (m.from === G.admin) return true;
      if (!G.pub && byEpoch.has(m.epoch)) return byEpoch.get(m.epoch).some((l) => (!m.sid || !l.sid || l.sid === m.sid) && l.set.has(m.from));
      let l = null;
      for (const r of lists) if (r.block <= m.block && (G.pub || r.epoch <= m.epoch)) l = r;
      if (!l) return !G.pub && !lists.length; // a private group whose lists are not read yet: no judgement
      return l.members.has(m.from);
    };
    // on a list of a newer epoch than e: the sender stayed, so their message under the older key is an honest late one
    const stayed = (a, e) => a === G.admin || whole.some((r) => r.epoch > e && counts(r) && membersOf(r).includes(a));
    const seen = new Set();
    G.hidden = 0;
    G.messages = G.texts.filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      // a message under a replaced key, after the new one came: the sender always sees their own (with a note); the others see
      // it when its sender is on the newer list and it came within LATE_BLOCKS (a page that had not read the new key yet, or
      // a slow relay). Anything later, or from someone who was removed, is not shown (GC15)
      const next = nextStart(m.epoch);
      m.late = next != null && m.block > next + GRACE_BLOCKS;
      if (m.late && m.from !== mine && !(m.block <= next + LATE_BLOCKS && stayed(m.from, m.epoch))) { G.hidden++; return false; }
      // only a valid signature makes the sender who they say (GC4): in a public group (anyone holds its key) the others are
      // not shown; in a private one they are shown with a warning. Someone who is not a member of its time: not shown (GC3)
      if ((G.pub && m.check !== 'ok') || !memberAt(m)) { G.hidden++; return false; }
      return true;
    }).map((m) => ({ ...m, stranger: !ever.has(m.from) }))
      .sort((a, b) => a.block - b.block || (a.log || 0) - (b.log || 0) || a.at - b.at);
    const signed = G.messages.filter((m) => m.check === 'ok');
    G.last = signed[signed.length - 1] || null;
    G.lastBlock = Math.max(G.last ? G.last.block : 0, G.myInvite && Number.isFinite(G.myInvite.block) ? G.myInvite.block : 0, ...G.starts.values());
    delete G.texts;
  }
  return gs;
}

// The keys to try on a sealed message of a block: per group the epochs (and, after a fork, every key of an epoch) that had
// begun by then and were not replaced long before (each try costs one X25519 step). A replaced key is tried for LATE_BLOCKS
// more, so a late message of a member who stayed is still found (GC15).
export function keysFor(groups, block) {
  const out = [];
  for (const G of groups.values()) {
    for (const k of G.keys) {
      let next = null;
      for (const x of G.keys) if (x.epoch > k.epoch && x.start && (next == null || x.start < next)) next = x.start;
      if (block != null && k.start && block < k.start - GRACE_BLOCKS) continue;
      if (block != null && next != null && block > next + LATE_BLOCKS) continue;
      out.push(k);
    }
  }
  return out;
}

// The admin's app hands the current key to members who had no chat key before: their keys, then the member list of the epoch
// again (re-review 22 Dec 2026, GC12: a member whose key comes long after the list would never try the key on it).
// -> { group, inviteTo, roster, outTo } in the shape of a plan, or null
export function planWaiting(G, members = G.waiting) {
  if (!G || !G.isAdmin || !G.secret || G.unfinished || G.conflict || !G.roster || !members || !members.length) return null;
  return { group: { g: G.g, salt: G.salt, admin: G.admin, name: G.name, epoch: G.epoch, secret: G.secret, rev: G.rosterRev, pub: !!G.pub }, inviteTo: members, roster: G.roster, outTo: [] };
}
