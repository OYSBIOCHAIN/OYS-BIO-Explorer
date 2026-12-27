// OysBio Chat: the list and the thread as the user arranges them on this device (web/src/lib/chat-view.js): pinned, archived,
// muted, read and hidden chats, sorting, filters, day groups and the kind of a message.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from '../web/src/lib/chat-view.js';

const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b0'.repeat(20);
const C = '0x' + 'c0'.repeat(20);
const ME = '0x' + 'e0'.repeat(20);
const G = 'ab'.repeat(16);
const a = v.dmId(A), b = v.dmId(B), c = v.dmId(C), g = v.groupChatId(G);

function memory() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, s) => m.set(k, String(s)), raw: m };
}
const row = (id, blk, extra = {}) => ({ id, last: blk === null ? null : { block: blk, log: 0 }, unread: 0, priv: true, pub: false, hay: '', ...extra });

test('ids: one per address (case ignored) and one per group; the key is per wallet', () => {
  assert.equal(v.dmId(A.toUpperCase().replace('0X', '0x')), a);
  assert.equal(g, 'g:' + G);
  assert.equal(v.viewKey(ME.toUpperCase()), 'oys_chat_view:' + ME);
});

test('cleanView: anything broken or foreign becomes a clean, bounded view', () => {
  assert.deepEqual(v.cleanView(null), v.emptyView());
  assert.deepEqual(v.cleanView('x'), v.emptyView());
  assert.deepEqual(v.cleanView([1, 2]), v.emptyView());
  const o = v.cleanView({ base: -4, read: { [a]: 9, junk: 3, [b]: 'x' }, pin: [a, a, 'g:zz', b, c, g, v.dmId('0x' + '11'.repeat(20)), v.dmId('0x' + '22'.repeat(20))],
    arch: [12, b], mute: ['<script>'], hide: { [c]: 1.5 }, hideMsg: ['0xabc:1', 'bad id!'] });
  assert.equal(o.base, 0);
  assert.deepEqual(o.read, { [a]: 9 });
  assert.equal(o.pin.length, v.MAX_PINS);
  assert.deepEqual(o.pin.slice(0, 4), [a, b, c, g]);
  assert.deepEqual(o.arch, [b]);
  assert.deepEqual(o.mute, []);
  assert.deepEqual(o.hide, {});
  assert.deepEqual(o.hideMsg, ['0xabc:1']);
});

test('readView / saveView: kept per wallet, never shared between two wallets, survive a broken store', () => {
  const s = memory();
  let view = v.setPin(v.emptyView(), a, true).view;
  view = v.setMuted(view, b, true);
  assert.equal(v.saveView(s, ME, view), true);
  assert.deepEqual(v.readView(s, ME).pin, [a]);
  assert.deepEqual(v.readView(s, ME.toUpperCase().replace('0X', '0x')).mute, [b]);
  assert.deepEqual(v.readView(s, A), v.emptyView());
  assert.deepEqual(v.readView(s, ''), v.emptyView());
  s.raw.set(v.viewKey(ME), '{not json');
  assert.deepEqual(v.readView(s, ME), v.emptyView());
  const full = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  assert.equal(v.saveView(full, ME, view), false);
  assert.equal(v.saveView(s, '', view), false);
});

test('pin: newest pin first, at most five, and pinning takes a chat out of the archive', () => {
  let view = v.setArchived(v.emptyView(), a, true);
  view = v.setPin(view, a, true).view;
  assert.deepEqual(view.pin, [a]);
  assert.deepEqual(view.arch, []);
  view = v.setPin(view, b, true).view;
  assert.deepEqual(view.pin, [b, a]);
  for (let i = 0; i < 3; i++) view = v.setPin(view, v.dmId('0x' + String(i + 1).repeat(40)), true).view;
  assert.equal(view.pin.length, 5);
  const r = v.setPin(view, c, true);
  assert.match(r.err, /At most 5 chats can be pinned/);
  assert.equal(r.view, view);
  assert.equal(v.setPin(view, a, true).err, '', 'a pinned chat can be pinned again');
  view = v.setPin(view, a, false).view;
  assert.equal(view.pin.includes(a), false);
  assert.equal(v.setPin(view, 'nope', true).view, view);
});

test('archive and mute: toggles, and archiving takes the pin away', () => {
  let view = v.setPin(v.emptyView(), a, true).view;
  view = v.setArchived(view, a, true);
  assert.equal(v.isArchived(view, a), true);
  assert.equal(v.isPinned(view, a), false);
  view = v.setArchived(view, a, false);
  assert.equal(v.isArchived(view, a), false);
  view = v.setMuted(view, g, true);
  assert.equal(v.isMuted(view, g), true);
  assert.equal(v.isMuted(v.setMuted(view, g, false), g), false);
});

test('read marks: unread counts only messages from others after the mark (or after the first look on this device)', () => {
  const msgs = [{ from: A, block: 10 }, { from: ME, block: 11 }, { from: A, block: 12 }, { from: A, block: 13 }];
  let view = v.emptyView();
  assert.equal(v.unreadCount(view, a, msgs, ME), 3);
  view = v.setBase(view, 11);
  assert.equal(v.unreadCount(view, a, msgs, ME), 2);
  assert.equal(v.setBase(view, 50).base, 11, 'the first look is kept');
  view = v.markRead(view, a, 12);
  assert.equal(v.unreadCount(view, a, msgs, ME), 1);
  assert.equal(v.markRead(view, a, 5), view, 'an older mark changes nothing');
  view = v.markUnread(view, a);
  assert.equal(v.isMarkedUnread(view, a), true);
  view = v.markRead(view, a, 12);
  assert.equal(v.isMarkedUnread(view, a), false, 'opening the chat takes the hand mark away');
  assert.equal(v.unreadCount(view, a, msgs, ME.toUpperCase().replace('0X', '0x')), 1);
});

test('hide from this device: gone until a newer message comes, and never touches the messages', () => {
  let view = v.setPin(v.emptyView(), a, true).view;
  view = v.hideChat(view, a, 20);
  assert.equal(v.isHidden(view, a, 20), true);
  assert.equal(v.isHidden(view, a, 21), false);
  assert.equal(v.isPinned(view, a), false);
  assert.equal(view.read[a], 20);
  assert.equal(v.isHidden(v.showChats(view), a, 20), false);
  assert.equal(v.isHidden(v.showChat(view, a), a, 20), false);
  assert.equal(v.showChat(view, b), view, 'a chat that was not hidden: nothing changes');
  const both = v.hideChat(view, g, 9);
  assert.deepEqual(Object.keys(v.showChats(both, 'g').hide), [a], 'only the groups come back');
  assert.deepEqual(Object.keys(v.showChats(both, 'a').hide), [g], 'only the one-to-one chats come back');
  view = v.hideMessages(view, ['0x1:0', '0x1:0', '0x2:3', 'bad id!']);
  assert.deepEqual(view.hideMsg, ['0x1:0', '0x2:3']);
  assert.deepEqual(v.showMessages(view, ['0x1:0']).hideMsg, ['0x2:3']);
});

test('sortChats: pinned first in pin order, then newest message first, chats without a message last', () => {
  let view = v.setPin(v.emptyView(), c, true).view;
  view = v.setPin(view, g, true).view; // pin order: g, c
  const rows = [row(a, 30), row(b, 50), row(c, 10), row(g, 5), row(v.dmId('0x' + '99'.repeat(20)), null), { ...row(v.dmId('0x' + '77'.repeat(20)), 50), last: { block: 50, log: 3 } }];
  const out = v.sortChats(rows, view).map((r) => r.id);
  assert.deepEqual(out.slice(0, 2), [g, c]);
  assert.deepEqual(out.slice(2, 5), [v.dmId('0x' + '77'.repeat(20)), b, a]);
  assert.equal(out[5], v.dmId('0x' + '99'.repeat(20)));
  assert.notEqual(v.sortChats(rows, view), rows, 'a new array; the rows stay as they were');
});

test('filterChats: archive folder, unread, private, public, search and hidden chats', () => {
  let view = v.setArchived(v.emptyView(), b, true);
  view = v.hideChat(view, c, 40);
  view = v.markUnread(view, g);
  const rows = [row(a, 30, { unread: 2, hay: 'ana 0xa1 hello there' }), row(b, 20, { hay: 'ben' }), row(c, 40), row(g, 10, { priv: false, pub: true, hay: 'oysbio builders' })];
  assert.deepEqual(v.filterChats(rows, view).map((r) => r.id), [a, g]);
  assert.deepEqual(v.filterChats(rows, view, { archived: true }).map((r) => r.id), [b]);
  assert.deepEqual(v.filterChats(rows, view, { filter: 'unread' }).map((r) => r.id), [a, g]);
  assert.deepEqual(v.filterChats(rows, view, { filter: 'private' }).map((r) => r.id), [a]);
  assert.deepEqual(v.filterChats(rows, view, { filter: 'public' }).map((r) => r.id), [g]);
  assert.deepEqual(v.filterChats(rows, view, { query: '  HELLO ' }).map((r) => r.id), [a]);
  assert.deepEqual(v.filterChats(rows, view, { query: 'builders' }).map((r) => r.id), [g]);
  assert.deepEqual(v.filterChats(rows, view, { query: 'ben' }).map((r) => r.id), [b], 'a search finds archived chats too');
  assert.deepEqual(v.filterChats(rows, view, { query: 'ana', archived: true }).map((r) => r.id), [], 'inside the archive a search stays there');
  assert.deepEqual(v.filterChats([...rows.slice(0, 2), row(c, 41), rows[3]], view).map((r) => r.id), [a, c, g], 'a newer message brings it back');
  assert.equal(v.unreadChats(rows, view), 2);
  assert.equal(v.unreadChats(rows, v.setMuted(view, a, true)), 1, 'muted chats leave the badge alone');
});

test('kindOf: the honest name of every kind of message', () => {
  assert.equal(v.kindOf({ public: true, sealed: false }), 'public');
  assert.equal(v.kindOf({ kind: 'waiting' }), 'waiting');
  assert.equal(v.kindOf({ kind: 'private-transfer', sealed: true }), 'note');
  assert.equal(v.kindOf({ sealed: true }), 'private');
  assert.equal(v.kindOf({ sealed: false }), 'locked');
});

test('toneOf: deterministic, 0..5, case ignored', () => {
  const t = v.toneOf(A);
  assert.equal(v.toneOf(A.toUpperCase()), t);
  for (const s of [A, B, C, G, '', 'x']) assert.ok(v.toneOf(s) >= 0 && v.toneOf(s) < 6);
  assert.ok(new Set([A, B, C, G, ME, 'a', 'b', 'c', 'd', 'e', 'f'].map(v.toneOf)).size > 2);
});

test('days: Today, Yesterday, a date; byDay groups a thread by local day; runs join one sender within five minutes', () => {
  const now = new Date(2026, 11, 25, 21, 0, 0).getTime();
  const at = (d, h, m = 0) => Math.floor(new Date(2026, 11, d, h, m).getTime() / 1000);
  assert.equal(v.dayLabel(at(25, 8), now), 'Today');
  assert.equal(v.dayLabel(at(24, 23, 59), now), 'Yesterday');
  assert.match(v.dayLabel(at(20, 9), now), /20 Dec/);
  assert.match(v.dayLabel(Math.floor(new Date(2025, 0, 3).getTime() / 1000), now), /2025/);
  const list = [{ from: A, at: at(24, 22) }, { from: A, at: at(25, 8) }, { from: A, at: at(25, 8, 3) }, { from: B, at: at(25, 8, 4) }, { from: B, at: at(25, 9) }];
  const days = v.byDay(list, now);
  assert.deepEqual(days.map((d) => [d.label, d.items.length]), [['Yesterday', 1], ['Today', 4]]);
  assert.deepEqual(list.map((_, i) => v.sameRun(list, i)), [false, false, true, false, false]);
  assert.deepEqual(v.byDay([], now), []);
});

test('selectionText: time, sender and text of every chosen message', () => {
  const at = Math.floor(new Date(2026, 11, 25, 9, 5).getTime() / 1000);
  const s = v.selectionText([{ from: A, at, text: 'one' }, { from: ME, at, text: 'two' }], (m) => (m.from === ME ? 'You' : 'Ana'));
  assert.match(s, /^\[25 Dec 2026 09:05\] Ana:\none\n\n\[25 Dec 2026 09:05\] You:\ntwo$/);
});

test('settled: a sent message leaves the pending list once the chain shows its transaction', () => {
  const pending = [{ lid: 1, state: 'sending' }, { lid: 2, state: 'sent', tx: '0xaa' }, { lid: 3, state: 'failed' }, { lid: 4, state: 'sent', tx: '0xbb' }];
  assert.deepEqual(v.settled(pending, [{ tx: '0xaa' }]).map((p) => p.lid), [1, 3, 4]);
  assert.deepEqual(v.settled(pending, []).map((p) => p.lid), [1, 2, 3, 4]);
});
