// OysBio Chat: keys and locked messages (web/src/lib/chat-crypto.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import * as c from '../web/src/lib/chat-crypto.js';

// a deterministic personal_sign stand-in: RFC 6979 signatures, as wallets give
const KEYS = { alice: '11'.repeat(32), bob: '22'.repeat(32), carol: '33'.repeat(32) };
const ADDR = { alice: '0x' + 'a1'.repeat(20), bob: '0x' + 'b0'.repeat(20), carol: '0x' + 'c0'.repeat(20) };
function personalSign(who, text) {
  const m = new TextEncoder().encode(text);
  const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
  const s = secp256k1.sign(h, KEYS[who]);
  return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
}
const keys = (who) => c.keysFrom(personalSign(who, c.keyText(ADDR[who])));
const A = keys('alice');
const B = keys('bob');
const C = keys('carol');

test('sizes are fixed', () => {
  assert.equal(c.KEY_BYTES, 1249);
  assert.equal(c.ENVELOPE, 4398);
  assert.equal(A.bundle.length, 1249);
  assert.ok(c.ENVELOPE <= 8192, 'fits OysBioChat.MAX_DATA');
});

test('the same signature gives the same keys; another wallet other keys', () => {
  assert.ok(c.sameKeys(A, keys('alice')));
  assert.ok(!c.sameKeys(A, B));
  assert.equal(A.hash, c.bundleHash(A.bundleHex));
  assert.throws(() => c.keysFrom('0x1234'), /65 bytes/);
  assert.match(c.keyText(ADDR.alice), /Address: 0xa1a1/);
  assert.match(c.keyText(ADDR.alice), /app\.oys\.bio/);
});

test('a message opens for receiver and sender, not for a third', () => {
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundleHex, text: 'Halo Bob, ini pesan pertama.', at: 1766300000 });
  assert.equal(env.length, c.ENVELOPE);
  const forBob = c.open(env, B);
  const forAlice = c.open(c.toHex(env), A);
  assert.equal(forBob.body.m, 'Halo Bob, ini pesan pertama.');
  assert.equal(forBob.body.f, ADDR.alice);
  assert.equal(forBob.body.t, ADDR.bob);
  assert.equal(forBob.body.a, 1766300000);
  assert.equal(forAlice.body.m, forBob.body.m);
  assert.equal(forAlice.id, forBob.id);
  assert.equal(c.open(env, C), null);
  assert.equal(c.checkFrom(forBob, { onChain: { from: ADDR.alice, to: ADDR.bob }, me: ADDR.bob, senderKeys: [A.bundleHex] }), 'ok');
});

test('every message has the same size whatever its text', () => {
  const short = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'a' });
  const long = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'x'.repeat(c.MAX_TEXT) });
  assert.equal(short.length, long.length);
  assert.equal(c.open(long, B).body.m.length, c.MAX_TEXT);
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'x'.repeat(c.MAX_TEXT + 1) }), /at most/);
  // multi-byte text is counted in bytes
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: '€'.repeat(501) }), /at most/);
});

test('two messages with the same text look unrelated', () => {
  const m1 = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'same', at: 1 });
  const m2 = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'same', at: 1 });
  let same = 0;
  for (let i = 0; i < m1.length; i++) if (m1[i] === m2[i]) same++;
  assert.ok(same < m1.length / 100, `only chance bytes are equal (${same})`);
  assert.equal(m1[0], m2[0]);
});

test('any changed byte makes the message unreadable', () => {
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'tamper' });
  for (const at of [0, 1, 5, 40, 60, 2000, 2400, 3000, 4000, env.length - 1]) {
    const bad = env.slice();
    bad[at] ^= 1;
    assert.equal(c.open(bad, B), null, `byte ${at}`);
  }
  assert.equal(c.open(env.slice(0, -1), B), null);
  assert.equal(c.open('0xzz', B), null);
});

test('a copied message is shown as copied, a forged sender as unsigned', () => {
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'from alice' });
  const o = c.open(env, B);
  // carol posts alice's envelope to bob from her own account
  assert.equal(c.checkFrom(o, { onChain: { from: ADDR.carol, to: ADDR.bob }, me: ADDR.bob, senderKeys: [C.bundleHex] }), 'copied');
  // carol writes with her keys but names alice as sender
  const fake = c.seal({ me: C, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'I am alice' });
  const f = c.open(fake, B);
  assert.equal(c.checkFrom(f, { onChain: null, me: ADDR.bob, senderKeys: [A.bundleHex] }), 'unsigned');
  assert.equal(c.checkFrom(f, { onChain: { from: ADDR.alice, to: ADDR.bob }, me: ADDR.bob, senderKeys: [A.bundleHex] }), 'unsigned');
  // an old key of the sender still proves an old message
  assert.equal(c.checkFrom(o, { onChain: null, me: ADDR.bob, senderKeys: [C.bundleHex, A.bundleHex] }), 'ok');
  // a sealed message bob forwards to carol, unchanged inside, names bob as receiver: carol sees that it is not hers
  const again = c.seal({ me: B, from: ADDR.alice, to: ADDR.carol, toBundle: C.bundle, text: 'x' });
  assert.equal(c.checkFrom(c.open(again, C), { onChain: null, me: ADDR.carol, senderKeys: [A.bundleHex] }), 'unsigned');
});

test('replies, kinds and bad input', () => {
  const env = c.seal({ me: B, from: ADDR.bob, to: ADDR.alice, toBundle: A.bundle, text: 'reply', re: 'ab'.repeat(16), kind: 'pay', x: { value: '1' } });
  const o = c.open(env, A);
  assert.equal(o.body.r, 'ab'.repeat(16));
  assert.equal(o.body.k, 'pay');
  assert.deepEqual(o.body.x, { value: '1' });
  assert.throws(() => c.seal({ me: B, from: ADDR.bob, to: ADDR.alice, toBundle: A.bundle, text: 'x', re: 'nothex' }), /reply/);
  assert.throws(() => c.seal({ me: B, from: ADDR.bob, to: ADDR.alice, toBundle: A.bundle, text: 'x', kind: 'html' }), /kind/);
  assert.throws(() => c.seal({ me: B, from: 'bob', to: ADDR.alice, toBundle: A.bundle, text: 'x' }), /sender/);
  assert.throws(() => c.seal({ me: B, from: ADDR.bob, to: ADDR.alice, toBundle: '0x01', text: 'x' }), /not an OysBio chat key/);
  assert.throws(() => c.parseBundle(new Uint8Array(1249)), /not an OysBio chat key/);
});

test('a message to myself opens', () => {
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.alice, toBundle: A.bundle, text: 'note to self' });
  assert.equal(c.open(env, A).body.m, 'note to self');
});

test('text is cleaned of control and direction characters', () => {
  assert.equal(c.cleanText('a\u202eb\u0007c\nd'), 'abc\nd');
});

test('a public message reads as text anywhere, and only well-formed ones are taken', () => {
  const b = c.publicMessage({ text: 'Hello, you have no chat key yet.\nSecond line', at: 1766300000 });
  const asText = new TextDecoder().decode(b);
  assert.ok(asText.startsWith('oysbio-chat public v1\n'), 'readable in any explorer');
  assert.match(asText, /Hello, you have no chat key yet\.\nSecond line$/);
  assert.deepEqual(c.readPublic(c.toHex(b)), { m: 'Hello, you have no chat key yet.\nSecond line', k: 'text', a: 1766300000, r: null });
  const re = 'ab'.repeat(16);
  assert.equal(c.readPublic(c.publicMessage({ text: 'yes', kind: 'pay', re, at: 1 })).r, re);
  // a locked message is never taken for a public one, and the other way round
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'hi' });
  assert.equal(c.readPublic(env), null);
  assert.equal(c.open(b, B), null);
  // what is refused: too long, empty, unknown kind, a broken head, bad JSON, a private-transfer kind, not UTF-8
  assert.throws(() => c.publicMessage({ text: 'x'.repeat(c.MAX_TEXT + 1) }), /at most/);
  assert.throws(() => c.publicMessage({ text: '   ' }), /Write a message/);
  assert.throws(() => c.publicMessage({ text: 'a', kind: 'private-transfer' }), /Unknown kind/);
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(c.readPublic(enc('oysbio-chat public v2\n{"k":"text","a":1}\nhi')), null);
  assert.equal(c.readPublic(enc('oysbio-chat public v1\n{"k":"text","a":1\nhi')), null);
  assert.equal(c.readPublic(enc('oysbio-chat public v1\n{"k":"private-transfer","a":1}\nhi')), null);
  assert.equal(c.readPublic(enc('oysbio-chat public v1\n{"k":"text","a":1,"r":"x"}\nhi')), null);
  assert.equal(c.readPublic(enc(`oysbio-chat public v1\n{"k":"text","a":1}\n${'y'.repeat(c.MAX_TEXT + 1)}`)), null);
  assert.equal(c.readPublic(Uint8Array.of(...enc('oysbio-chat public v1\n{"k":"text","a":1}\n'), 0xff, 0xfe)), null);
  assert.equal(c.readPublic('0xzz'), null);
  // the id comes from the transaction and the place in it
  assert.match(c.publicId('0x' + 'ab'.repeat(32), 3), /^[0-9a-f]{32}$/);
  assert.notEqual(c.publicId('0x' + 'ab'.repeat(32), 3), c.publicId('0x' + 'ab'.repeat(32), 4));
});

test('waiting messages: handed over once, only my own signed ones, and a forged copy stops nothing', () => {
  const me = ADDR.alice, them = ADDR.bob;
  const w = (id, extra = {}) => ({ id, from: me, to: them, kind: 'waiting', sealed: true, check: 'ok', at: 10, ...extra });
  const list = [
    w('a'.repeat(32), { at: 20 }),
    w('b'.repeat(32), { at: 5 }),
    w('c'.repeat(32), { check: 'unsigned' }), // locked for me in my name by someone else
    w('d'.repeat(32), { sealed: false }), // not through the relay
    w('e'.repeat(32), { to: me }), // to myself: nobody to hand it to
    { id: 'f'.repeat(32), from: me, to: them, kind: 'text', sealed: true, check: 'ok', x: { waiting: 'a'.repeat(32) } }, // a's copy
    { id: '1'.repeat(32), from: me, to: them, kind: 'text', sealed: true, check: 'unsigned', x: { waiting: 'b'.repeat(32) } }, // forged copy of b
    { id: '2'.repeat(32), from: them, to: me, kind: 'waiting', sealed: true, check: 'ok' }, // theirs, not mine
  ];
  assert.deepEqual([...c.deliveredIds(list, me)], ['a'.repeat(32)]);
  assert.deepEqual(c.waitingToHand(list, me).map((m) => m.id), ['b'.repeat(32)], 'only b: a is done, c-e and the other one are not mine to pass on');
  assert.deepEqual(c.waitingToHand(list, me.toUpperCase().replace('0X', '0x')).map((m) => m.id), ['b'.repeat(32)], 'the case of my address does not matter');
  // a waiting message is locked for me alone: the receiver cannot open it, I can
  const env = c.seal({ me: A, from: me, to: them, toBundle: A.bundle, text: 'for later', kind: 'waiting' });
  assert.equal(c.open(env, B), null);
  const o = c.open(env, A);
  assert.equal(o.body.k, 'waiting');
  assert.equal(o.body.t, them);
  assert.equal(c.checkFrom(o, { onChain: null, me, senderKeys: [A.bundle] }), 'ok');
  // the copy for the receiver keeps the time it was written and names the waiting message
  const copy = c.seal({ me: A, from: me, to: them, toBundle: B.bundle, text: 'for later', kind: 'text', at: o.body.a, x: { waiting: o.id } });
  const got = c.open(copy, B);
  assert.equal(got.body.m, 'for later');
  assert.equal(got.body.a, o.body.a);
  assert.equal(got.body.x.waiting, o.id);
});

// ---- final audit 21 Dec 2026 ----
const slotTags = (env) => [0, 1].map((i) => c.toHex(env.subarray(c.HEAD_BYTES + i * c.SLOT_BYTES, c.HEAD_BYTES + i * c.SLOT_BYTES + 2)));

test('L4: the key text names both sites that ask for it and what the signature gives away', () => {
  const t = c.keyText(ADDR.alice);
  assert.match(t, /Sign it only on app\.oys\.bio or explorer\.oys\.bio/);
  assert.match(t, /read your messages and write in your name/);
});

test('L2: a message for its sender alone does not stand out by its view tags; it still opens for the sender only', () => {
  let same = 0;
  for (let i = 0; i < 40; i++) {
    const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: A.bundle, text: 'w' + i, kind: 'waiting' });
    const [x, y] = slotTags(env);
    if (x === y) same++;
    assert.equal(c.open(env, A).body.m, 'w' + i);
    assert.equal(c.open(env, B), null);
  }
  assert.ok(same <= 1, `equal view tags in ${same} of 40`);
  const self = c.seal({ me: A, from: ADDR.alice, to: ADDR.alice, toBundle: A.bundle, text: 'note' });
  assert.equal(c.open(self, A).body.m, 'note');
});

test('L6: a chat key whose X25519 part gives no shared secret is not usable, and nothing is locked for it', () => {
  const bad = new Uint8Array(B.bundle);
  bad.fill(0, 1, 33);
  assert.equal(c.usableBundle(bad), false);
  assert.equal(c.usableBundle(c.toHex(bad)), false);
  assert.equal(c.usableBundle(B.bundleHex), true);
  assert.equal(c.usableBundle('0x01'), false);
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: bad, text: 'x' }), /cannot be used/);
});

test('audit 24 Dec: a chat key with a bad ML-KEM part or a small-order Ed25519 part is not usable', () => {
  const badKem = new Uint8Array(B.bundle);
  badKem[65] = 0xff;
  badKem[66] |= 0x0f; // first 12-bit number 4095 >= 3329
  assert.equal(c.usableBundle(badKem), false);
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: badKem, text: 'x' }), /cannot be used/);
  const lastKem = new Uint8Array(B.bundle);
  lastKem[65 + 1151] = 0xff;
  lastKem[65 + 1150] |= 0xf0; // last 12-bit number of the vector
  assert.equal(c.usableBundle(lastKem), false);
  const smallEd = new Uint8Array(B.bundle);
  smallEd.fill(0, 33, 65);
  smallEd[33] = 1; // the identity point
  assert.equal(c.usableBundle(smallEd), false);
  assert.equal(c.usableBundle(c.toHex(smallEd)), false);
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'signed' });
  const opened = c.open(env, B);
  assert.equal(c.signedBy(opened, A.bundle), true);
  const smallA = new Uint8Array(A.bundle);
  smallA.fill(0, 33, 65);
  smallA[33] = 1;
  assert.equal(c.signedBy(opened, smallA), false);
  for (const k of [A, B, C]) assert.equal(c.usableBundle(k.bundle), true);
});

test('I3: the limit counts the text as it stands in the JSON, so a text under the counter always fits', () => {
  assert.equal(c.textBytes('ab'), 2);
  assert.equal(c.textBytes('a"b\n'), 6);
  assert.equal(c.textBytes('€'), 3);
  const quotes = '"'.repeat(c.MAX_TEXT / 2);
  assert.equal(c.textBytes(quotes), c.MAX_TEXT);
  assert.equal(c.open(c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: quotes, re: 'ab'.repeat(16), x: { waiting: 'cd'.repeat(16) }, chain: 69797 }), B).body.m, quotes);
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: quotes + '"' }), /at most/);
  const lines = '\n'.repeat(c.MAX_TEXT / 2);
  assert.equal(c.open(c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: lines }), B).body.m, lines);
});

test('M2: a message names its network; a copy posted on the other network is shown as such', () => {
  const env = c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'testnet only', chain: 69798 });
  const o = c.open(env, B);
  assert.equal(o.body.c, 69798);
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: [A.bundleHex], chain: 69798 }), 'ok');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: [A.bundleHex], chain: 69797 }), 'network');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: [A.bundleHex] }), 'ok', 'network not known');
  const old = c.open(c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'from before' }), B);
  assert.equal(old.body.c, undefined);
  assert.equal(c.checkFrom(old, { me: ADDR.bob, senderKeys: [A.bundleHex], chain: 69797 }), 'ok', 'a message without a network still counts');
  assert.throws(() => c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'x', chain: -1 }), /chain id/);
});

test('L4: a key that was replaced proves only messages from before the key that replaced it', () => {
  const o = c.open(c.seal({ me: A, from: ADDR.alice, to: ADDR.bob, toBundle: B.bundle, text: 'signed with the old key' }), B);
  const list = [{ key: C.bundleHex, block: 100 }, { key: A.bundleHex, block: 50 }];
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: list, block: 90 }), 'ok');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: list, block: 100 }), 'unsigned');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: list, block: 120 }), 'unsigned');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: list }), 'ok', 'block not known');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: [{ key: A.bundleHex, block: 50 }], block: 500 }), 'ok', 'the newest key counts for every block');
  assert.equal(c.checkFrom(o, { me: ADDR.bob, senderKeys: [{ key: A.bundleHex, block: 100 }, { key: A.bundleHex, block: 50 }], block: 500 }), 'ok', 'the same key published again');
});

test('M2 and L1: per id one copy counts: a signed one, then the first on the chain; a later copy never moves or hides it', () => {
  const m = (o) => ({ id: 'a'.repeat(32), tx: '0x' + String(o.block).padStart(64, '0'), log: 0, check: 'ok', text: 't', ...o });
  const map = c.mergeCopies(new Map(), [m({ block: 7, text: 'copy by eve' }), m({ block: 5, text: 'yes, go ahead' })]);
  assert.equal(map.get('a'.repeat(32)).block, 5);
  assert.equal(map.get('a'.repeat(32)).text, 'yes, go ahead');
  assert.equal(map.get('a'.repeat(32)).again, true);
  // the receiver puts other text under the signature (L1): it shows as unsigned and never replaces the real copy
  c.mergeCopies(map, [m({ block: 9, text: 'I take it back', check: 'unsigned' })]);
  assert.equal(map.get('a'.repeat(32)).text, 'yes, go ahead');
  const fake = c.mergeCopies(new Map(), [m({ block: 3, text: 'fake first', check: 'unsigned' }), m({ block: 4, text: 'real' })]);
  assert.equal(fake.get('a'.repeat(32)).text, 'real', 'a signed copy wins over an earlier unsigned one');
  // the same place again changes nothing
  const one = c.mergeCopies(new Map(), [m({ block: 5 })]);
  c.mergeCopies(one, [m({ block: 5 })]);
  assert.equal(one.get('a'.repeat(32)).again, undefined);
  // a handed-over copy that the receiver forged under its id still counts as delivered
  const me = ADDR.alice;
  const list = [...c.mergeCopies(new Map(), [
    { id: 'e'.repeat(32), from: me, to: ADDR.bob, kind: 'waiting', sealed: true, check: 'ok', block: 1, log: 0, tx: '0x1' },
    { id: 'f'.repeat(32), from: me, to: ADDR.bob, kind: 'text', sealed: true, check: 'ok', x: { waiting: 'e'.repeat(32) }, block: 2, log: 0, tx: '0x2' },
    { id: 'f'.repeat(32), from: me, to: ADDR.bob, kind: 'text', sealed: true, check: 'unsigned', x: null, block: 3, log: 0, tx: '0x3' },
  ]).values()];
  assert.equal(c.waitingToHand(list, me).length, 0);
});
