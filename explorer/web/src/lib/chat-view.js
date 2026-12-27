// OysBio Chat, the list and the thread as the user arranges them (25 December 2026): pinned, archived and muted chats, read
// marks, chats and messages hidden from this device. Kept in this browser only, apart for every wallet (localStorage), never
// written to the chain and never sent anywhere: the messages themselves stay on the chain, whatever is hidden here. Also the
// pure helpers of the page: sorting, filters, search, day labels, avatar tones and the kind of a message. Nothing here reads,
// opens or sends a message, and nothing here imports anything (the wallet's copy of the page uses the same file).

export const MAX_PINS = 5;
const MAX_IDS = 2000;
const MAX_MSG_IDS = 5000;
// a chat: 'a:' + the other address, or 'g:' + the group id (chat-group.js groupId: 32 hex characters)
const CHAT_ID = /^(a:0x[0-9a-f]{40}|g:[0-9a-f]{32})$/;
const MSG_ID = /^[0-9A-Za-z:_.-]{1,160}$/;

export const dmId = (address) => 'a:' + String(address || '').toLowerCase();
export const groupChatId = (g) => 'g:' + String(g || '').toLowerCase();
export const viewKey = (account) => `oys_chat_view:${String(account || '').toLowerCase()}`;

// base: the newest block at the first look on this device, so what came before counts as read
// read: chat -> newest block read; unread: chats marked unread by hand; pin: newest pin first; arch, mute: chats
// hide: chat -> hidden up to this block (a newer message brings the chat back); hideMsg: message ids hidden on this device
export const emptyView = () => ({ v: 1, base: 0, read: {}, unread: [], pin: [], arch: [], mute: [], hide: {}, hideMsg: [] });

const block = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
const ids = (a, re, max) => (Array.isArray(a) ? [...new Set(a.filter((s) => typeof s === 'string' && re.test(s)))].slice(0, max) : []);
const marks = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out = {};
  for (const [k, v] of Object.entries(o).slice(0, MAX_IDS)) if (CHAT_ID.test(k) && block(v) !== null) out[k] = v;
  return out;
};

// whatever was stored (or nothing, or something broken): a whole, clean view
export function cleanView(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return emptyView();
  return {
    v: 1,
    base: block(o.base) ?? 0,
    read: marks(o.read),
    unread: ids(o.unread, CHAT_ID, MAX_IDS),
    pin: ids(o.pin, CHAT_ID, MAX_PINS),
    arch: ids(o.arch, CHAT_ID, MAX_IDS),
    mute: ids(o.mute, CHAT_ID, MAX_IDS),
    hide: marks(o.hide),
    hideMsg: ids(o.hideMsg, MSG_ID, MAX_MSG_IDS),
  };
}

export function readView(storage, account) {
  if (!account) return emptyView();
  try {
    return cleanView(JSON.parse(storage.getItem(viewKey(account)) || 'null'));
  } catch {
    return emptyView();
  }
}

// -> true when kept; false when this browser keeps no data for the site (the view then lasts for this visit only)
export function saveView(storage, account, view) {
  if (!account) return false;
  try {
    storage.setItem(viewKey(account), JSON.stringify(cleanView(view)));
    return true;
  } catch {
    return false;
  }
}

const has = (list, id) => list.includes(id);
const put = (list, id, on) => (on ? (has(list, id) ? list : [id, ...list]) : list.filter((x) => x !== id));

export const isPinned = (view, id) => has(view.pin, id);
export const isArchived = (view, id) => has(view.arch, id);
export const isMuted = (view, id) => has(view.mute, id);
export const isMarkedUnread = (view, id) => has(view.unread, id);

// pinning: at most MAX_PINS; a pinned chat leaves the archive (and archiving one takes its pin away), as in a phone's chat app
export function setPin(view, id, on) {
  if (!CHAT_ID.test(id)) return { view, err: '' };
  if (on && !has(view.pin, id) && view.pin.length >= MAX_PINS) return { view, err: `At most ${MAX_PINS} chats can be pinned. Unpin one first.` };
  return { view: { ...view, pin: put(view.pin, id, on), arch: on ? put(view.arch, id, false) : view.arch }, err: '' };
}
export function setArchived(view, id, on) {
  if (!CHAT_ID.test(id)) return view;
  return { ...view, arch: put(view.arch, id, on), pin: on ? put(view.pin, id, false) : view.pin };
}
export function setMuted(view, id, on) {
  return CHAT_ID.test(id) ? { ...view, mute: put(view.mute, id, on) } : view;
}
// read up to a block: later messages count as unread again; a hand mark "unread" goes
export function markRead(view, id, upTo) {
  if (!CHAT_ID.test(id)) return view;
  const b = block(upTo) ?? 0;
  const was = view.read[id] ?? 0;
  if (b <= was && !has(view.unread, id)) return view;
  return { ...view, read: { ...view.read, [id]: Math.max(was, b) }, unread: put(view.unread, id, false) };
}
export function markUnread(view, id) {
  return CHAT_ID.test(id) ? { ...view, unread: put(view.unread, id, true) } : view;
}
// the newest block of the first look on this device: set once
export function setBase(view, upTo) {
  const b = block(upTo);
  return view.base || !b ? view : { ...view, base: b };
}

// hidden from this device: the chat comes back with a message newer than the block it was hidden at
export function hideChat(view, id, upTo) {
  if (!CHAT_ID.test(id)) return view;
  const b = block(upTo) ?? 0;
  return { ...view, hide: { ...view.hide, [id]: b }, pin: put(view.pin, id, false), unread: put(view.unread, id, false), read: { ...view.read, [id]: Math.max(view.read[id] ?? 0, b) } };
}
export function isHidden(view, id, lastBlock) {
  const h = view.hide[id];
  return h !== undefined && (block(lastBlock) ?? 0) <= h;
}
// kind: 'a' (one-to-one chats) or 'g' (groups) brings back only those; nothing: all of them
export function showChats(view, kind) {
  if (kind !== 'a' && kind !== 'g') return { ...view, hide: {} };
  return { ...view, hide: Object.fromEntries(Object.entries(view.hide).filter(([k]) => !k.startsWith(kind + ':'))) };
}
export function showChat(view, id) {
  if (view.hide[id] === undefined) return view;
  const { [id]: _gone, ...hide } = view.hide;
  return { ...view, hide };
}
export function hideMessages(view, list) {
  const add = (Array.isArray(list) ? list : []).filter((s) => typeof s === 'string' && MSG_ID.test(s));
  return { ...view, hideMsg: [...new Set([...add, ...view.hideMsg])].slice(0, MAX_MSG_IDS) };
}
export function showMessages(view, list) {
  const drop = new Set(Array.isArray(list) ? list : []);
  return { ...view, hideMsg: view.hideMsg.filter((x) => !drop.has(x)) };
}

// unread in one chat: messages from others after the read mark (or after the first look on this device)
export function unreadCount(view, id, messages, me) {
  const after = view.read[id] ?? view.base ?? 0;
  const mine = String(me || '').toLowerCase();
  let n = 0;
  for (const m of messages || []) if (m && m.from !== mine && Number(m.block) > after) n++;
  return n;
}

// rows of the list: { id, last: { block, log } | null, unread, priv, pub, hay } -> what the list shows, in order:
// pinned first (newest pin first), then the newest message first; chats without any message after them
export function sortChats(rows, view) {
  const pin = (id) => { const i = view.pin.indexOf(id); return i < 0 ? Infinity : i; };
  return [...rows].sort((x, y) => {
    const px = pin(x.id);
    const py = pin(y.id);
    if (px !== py) return px < py ? -1 : 1;
    const xb = x.last ? x.last.block : -1;
    const yb = y.last ? y.last.block : -1;
    return yb - xb || ((y.last && y.last.log) || 0) - ((x.last && x.last.log) || 0);
  });
}

export const FILTERS = ['all', 'unread', 'private', 'public'];
// filter: all | unread | private | public; archived: the archive folder instead of the list; query: words in the name, the
// address or the last message. Hidden chats never show; archived ones only in the folder.
export function filterChats(rows, view, { filter = 'all', query = '', archived = false } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return rows.filter((r) => {
    if (isHidden(view, r.id, r.last ? r.last.block : 0)) return false;
    // a search in the main list also finds archived chats; inside the archive it stays there
    if (isArchived(view, r.id) !== !!archived && !(q && !archived)) return false;
    if (filter === 'unread' && !(r.unread > 0 || isMarkedUnread(view, r.id))) return false;
    if (filter === 'private' && !r.priv) return false;
    if (filter === 'public' && !r.pub) return false;
    return !q || String(r.hay || '').toLowerCase().includes(q);
  });
}

// unread chats for a badge: muted, archived and hidden ones leave the count alone
export function unreadChats(rows, view) {
  return rows.filter((r) => !isMuted(view, r.id) && !isArchived(view, r.id) && !isHidden(view, r.id, r.last ? r.last.block : 0)
    && (r.unread > 0 || isMarkedUnread(view, r.id))).length;
}

// what a message is, in the words the page uses for it
//   public: plain text anyone can read; private: through the relay, the chain shows neither side; locked: sent from a wallet,
//   the chain shows both addresses but never the text; waiting: locked for its sender until the receiver has a chat key;
//   note: the note of a private transfer (the amount is the sender's own word)
export function kindOf(m) {
  if (!m) return 'private';
  if (m.public) return 'public';
  if (m.kind === 'waiting') return 'waiting';
  if (m.kind === 'private-transfer') return 'note';
  if (m.sealed) return 'private';
  return 'locked';
}

// a deterministic tone for an address or a group: 0..5
export function toneOf(seed) {
  let h = 0;
  for (const ch of String(seed || '').toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 6;
}

// day labels of the thread, in the reader's own time zone
const dayStr = (s) => new Date(s * 1000).toDateString();
export const sameDay = (a, b) => dayStr(a) === dayStr(b);
export function dayLabel(s, now = Date.now()) {
  const d = new Date(s * 1000);
  const t = new Date(now);
  if (d.toDateString() === t.toDateString()) return 'Today';
  const y = new Date(t);
  y.setDate(t.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
}
// messages in order -> [{ day, label, items }]
export function byDay(list, now = Date.now()) {
  const out = [];
  for (const m of list || []) {
    const last = out[out.length - 1];
    if (last && sameDay(last.items[last.items.length - 1].at, m.at)) last.items.push(m);
    else out.push({ day: dayStr(m.at), label: dayLabel(m.at, now), items: [m] });
  }
  return out;
}
// the same sender within a few minutes of the message before: drawn as one run of bubbles
export function sameRun(list, i, gap = 300) {
  const a = list[i - 1];
  const b = list[i];
  return !!(a && b && a.from === b.from && sameDay(a.at, b.at) && Math.abs(b.at - a.at) <= gap);
}

// messages chosen in the thread, as plain text for the clipboard: one line of time and sender above each text
export function selectionText(list, whoOf) {
  return (list || []).map((m) => {
    const d = new Date(m.at * 1000);
    const when = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return `[${when}] ${whoOf(m)}:\n${m.text}`;
  }).join('\n\n');
}

// messages on their way that the chain now shows (the same transaction): no longer drawn as sending or sent
export function settled(pending, seen) {
  const tx = new Set((seen || []).map((m) => m && m.tx).filter(Boolean));
  return (pending || []).filter((p) => !(p.state === 'sent' && p.tx && tx.has(p.tx)));
}
