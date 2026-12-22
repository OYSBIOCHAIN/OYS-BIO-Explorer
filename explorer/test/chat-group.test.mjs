// OysBio Chat groups (web/src/lib/chat-group.js): private groups (members only) and public groups (anyone with the link reads).
import test from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import * as c from '../web/src/lib/chat-crypto.js';
import * as g from '../web/src/lib/chat-group.js';

const NAMES = ['alice', 'bob', 'carol', 'dave', 'erin'];
const KEYS = Object.fromEntries(NAMES.map((n, i) => [n, String(i + 1).repeat(64)]));
const ADDR = Object.fromEntries(NAMES.map((n, i) => [n, '0x' + String(i + 1).repeat(40)]));
function personalSign(who, text) {
  const m = new TextEncoder().encode(text);
  const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
  const s = secp256k1.sign(h, KEYS[who]);
  return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
}
const K = Object.fromEntries(NAMES.map((n) => [n, c.keysFrom(personalSign(n, c.keyText(ADDR[n])))]));
const published = (a) => {
  const n = NAMES.find((x) => ADDR[x] === a);
  return n ? [{ key: K[n].bundleHex, block: 1 }] : [];
};
const CHAIN = 69798;

// The chain as the relay fills it: sealed envelopes with a block each
function chainLog() {
  const list = [];
  let block = 100;
  return {
    list,
    put(envs, gap = 1) { block += gap; for (const e of envs) list.push({ data: c.toHex(e), block, log: list.length, tx: '0x' + String(list.length).padStart(64, '0') }); return block; },
  };
}

// A reader with the chat keys of `who` (follow: public group links): what chat-client.js does, without the network
function read(log, who, follow = [], order = 1) {
  const me = ADDR[who];
  const items = follow.map((l) => { const p = g.parseLink(l); return { type: 'follow', id: 'follow:' + p.g, ...p }; });
  const seen = new Set();
  const add = (it) => { if (!seen.has(it.id)) { seen.add(it.id); items.push(it); } };
  const msg = (o, m, raw, via, sid = null) => ({ type: 'msg', id: o.id, g: m.g, epoch: m.epoch, sid, msg: m, from: o.body.f, text: o.body.m, at: o.body.a, block: raw.block, log: raw.log, tx: raw.tx, via,
    check: g.checkGroup(o, { g: m.g, senderKeys: published(o.body.f), block: raw.block, chain: CHAIN }) });
  // order -1: the chain read from its newest end (no reader may depend on the order)
  const list = order === 1 ? log.list : [...log.list].reverse();
  for (const raw of list) {
    const o = c.open(raw.data, K[who]);
    if (!o) continue;
    if (o.body.k === 'group-key') {
      const inv = g.inviteOf(o.body);
      if (inv) add({ type: 'invite', id: o.id, inv, block: raw.block, log: raw.log, check: c.checkFrom(o, { me, senderKeys: published(o.body.f), block: raw.block, chain: CHAIN }) });
    } else if (o.body.k === 'group') {
      // handed on as chat-client.js would without its own check (o.body.f === me): buildGroups must refuse it by itself
      const m = g.groupMsgOf(o.body);
      if (m) add(msg(o, m, raw, 'own'));
    }
  }
  // the group keys on everything (again after new keys, as groupCatchUp)
  for (let round = 0; round < 3; round++) {
    const gs = g.buildGroups(items, me);
    for (const raw of list) {
      const r = g.openGroup(raw.data, g.keysFor(gs, raw.block));
      if (r) add(msg(r.opened, r.msg, raw, 'group', r.sid));
    }
  }
  return g.buildGroups(items, me);
}
const texts = (G) => (G ? G.messages.map((m) => m.text) : []);

// the admin's app: a plan sealed as chat-client.js planEnvelopes does (the admin's key and the list first, then the keys)
function sealPlan(plan, members = NAMES) {
  const admin = plan.group.admin;
  const by = (a) => K[members.find((n) => ADDR[n] === a)];
  const envs = [g.sealInvite({ me: by(admin), group: plan.group, to: admin, toBundle: by(admin).bundle, chain: CHAIN })];
  envs.push(...g.sealRoster({ me: by(admin), group: plan.group, roster: plan.roster, chain: CHAIN }));
  for (const a of plan.inviteTo) if (a !== admin && by(a)) envs.push(g.sealInvite({ me: by(admin), group: plan.group, to: a, toBundle: by(a).bundle, chain: CHAIN }));
  for (const a of plan.outTo) if (by(a)) envs.push(g.sealInvite({ me: by(admin), group: plan.group, to: a, toBundle: by(a).bundle, out: true, chain: CHAIN }));
  return envs;
}
const groupOf = (G) => ({ g: G.g, salt: G.salt, admin: G.admin, name: G.name, epoch: G.epoch, secret: G.secret, rev: G.rev, pub: !!G.pub });
const say = (who, group, text) => g.sealText({ me: K[who], from: ADDR[who], group, text, chain: CHAIN });

test('every group message is one ordinary envelope; old apps do not take the new kinds as a message', async () => {
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob] });
  for (const e of [...sealPlan(p), say('alice', p.group, 'hi')]) {
    assert.equal(e.length, c.ENVELOPE);
    assert.equal(e[0], 1);
    assert.equal(e[1], 2);
  }
  assert.ok(g.GROUP_KINDS.has('group') && g.GROUP_KINDS.has('group-key'));
  assert.ok(c.KINDS.has('text') && c.KINDS.has('waiting') && c.KINDS.has('group') && c.KINDS.has('group-key'));
  // an app without groups (OysBio Wallet up to 0.10 pins chat-crypto.js alone): a fresh copy of the module that never saw
  // chat-group.js opens neither kind, for any of the keys involved, while it still opens an ordinary message
  const old = await import('../web/src/lib/chat-crypto.js?without-groups');
  assert.notEqual(old.KINDS, c.KINDS);
  assert.ok(!old.KINDS.has('group') && !old.KINDS.has('group-key'));
  const invite = sealPlan(p)[0];
  for (const who of ['alice', 'bob']) {
    assert.equal(old.open(invite, K[who]), null);
    assert.equal(old.open(say('alice', p.group, 'hi'), K[who]), null);
  }
  const plain = c.seal({ me: K.alice, from: ADDR.alice, to: ADDR.bob, toBundle: K.bob.bundle, text: "hello", chain: CHAIN });
  assert.equal(old.open(plain, K.bob).body.m, 'hello');
});

test('private group: members read, an outsider does not', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  log.put([say('alice', p.group, 'one'), say('bob', p.group, 'two'), say('carol', p.group, 'three')]);
  for (const who of ['alice', 'bob', 'carol']) {
    const G = read(log, who).get(p.group.g);
    assert.ok(G, who);
    assert.equal(G.name, 'Team');
    assert.equal(G.pub, false);
    assert.deepEqual(texts(G), ['one', 'two', 'three'], who);
    assert.deepEqual(G.roster, [ADDR.alice, ADDR.bob, ADDR.carol]);
    assert.ok(G.messages.every((m) => m.check === 'ok' && !m.stranger));
    assert.equal(G.canWrite, true);
  }
  assert.equal(read(log, 'dave').size, 0);
  assert.equal(read(log, 'alice').get(p.group.g).isAdmin, true);
  assert.equal(read(log, 'bob').get(p.group.g).isAdmin, false);
  // the envelope names nobody: no group id, no address in the clear
  const hex = log.list.map((m) => m.data).join('');
  assert.ok(!hex.includes(p.group.g) && !hex.includes(ADDR.alice.slice(2)) && !hex.includes(g.groupAddr(p.group.g).slice(2)));
});

test('private group: a removed member cannot read what comes after; the others can', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  log.put([say('bob', p.group, 'before')]);
  const G1 = read(log, 'alice').get(p.group.g);
  const r = g.planRemove({ ...p.group, rev: G1.rev }, G1.roster, [ADDR.carol]);
  assert.equal(r.group.epoch, 2);
  assert.notEqual(r.group.secret, p.group.secret);
  log.put(sealPlan(r));
  log.put([say('alice', r.group, 'after'), say('bob', r.group, 'after 2')], 5);
  const carol = read(log, 'carol').get(p.group.g);
  assert.deepEqual(texts(carol), ['before']);
  assert.equal(carol.out, true);
  assert.equal(carol.canWrite, false);
  const bob = read(log, 'bob').get(p.group.g);
  assert.deepEqual(texts(bob), ['before', 'after', 'after 2']);
  assert.deepEqual(bob.roster, [ADDR.alice, ADDR.bob]);
  assert.equal(bob.epoch, 2);
  // carol writes with the old key long after the new epoch: not shown to the members
  log.put([say('carol', p.group, 'late old key')], g.GRACE_BLOCKS + 10);
  assert.ok(!texts(read(log, 'bob').get(p.group.g)).includes('late old key'));
});

test('private group: a new member reads from their invite on, and the admin cannot be removed', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob] });
  log.put(sealPlan(p));
  log.put([say('bob', p.group, 'early')], g.GRACE_BLOCKS + 5);
  const G = read(log, 'alice').get(p.group.g);
  // adding starts a new epoch with a new key for everyone on the new list (GC5)
  const a = g.planAdd({ ...p.group, rev: G.rev }, G.roster, [ADDR.dave]);
  assert.equal(a.group.epoch, 2);
  assert.notEqual(a.group.secret, p.group.secret);
  assert.deepEqual(a.inviteTo, [ADDR.alice, ADDR.bob, ADDR.dave]);
  log.put(sealPlan(a), g.GRACE_BLOCKS + 5);
  const bobG = read(log, 'bob').get(p.group.g);
  assert.equal(bobG.epoch, 2);
  log.put([say('bob', groupOf(bobG), 'later')]);
  const dave = read(log, 'dave').get(p.group.g);
  assert.deepEqual(texts(dave), ['later']);
  assert.deepEqual(texts(read(log, 'bob').get(p.group.g)), ['early', 'later']);
  assert.deepEqual(dave.roster, [ADDR.alice, ADDR.bob, ADDR.dave]);
  assert.throws(() => g.planRemove(p.group, G.roster, [ADDR.alice]), /admin stays/);
  assert.throws(() => g.planAdd(p.group, G.roster, [ADDR.bob]), /already/);
});

test('member who leaves: the admin sees it; leaving takes the group from their list', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  log.put([g.sealLeave({ me: K.carol, from: ADDR.carol, group: p.group, chain: CHAIN })]);
  assert.deepEqual(read(log, 'alice').get(p.group.g).left, [ADDR.carol]);
  assert.equal(read(log, 'carol').get(p.group.g).out, true);
  assert.equal(read(log, 'bob').get(p.group.g).out, false);
});

test('only the admin hands out keys and lists: forged invites and lists are not believed', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  // bob passes the key on in the group's name: the id names alice, so dave's app does not take it
  const forged = c.seal({ me: K.bob, from: ADDR.bob, to: ADDR.dave, toBundle: K.dave.bundle, text: '', kind: 'group-key', chain: CHAIN,
    x: { g: p.group.g, s: p.group.salt, e: 1, r: 9, n: 'Team', k: p.group.secret } });
  log.put([forged]);
  assert.equal(read(log, 'dave').size, 0);
  assert.equal(g.inviteOf(c.open(forged, K.dave).body), null);
  // bob sends a member list: only the admin's counts
  const fake = g.sealRoster({ me: K.bob, group: { ...p.group, admin: ADDR.bob, rev: 5 }, roster: [ADDR.bob], chain: CHAIN });
  log.put(fake);
  assert.deepEqual(read(log, 'carol').get(p.group.g).roster, [ADDR.alice, ADDR.bob, ADDR.carol]);
});

test('keys, addresses and tags differ per group and per epoch; a message cannot move to another group', () => {
  const p1 = g.planCreate({ admin: ADDR.alice, name: 'One', members: [ADDR.bob] });
  const p2 = g.planCreate({ admin: ADDR.alice, name: 'Two', members: [ADDR.bob] });
  assert.notEqual(p1.group.g, p2.group.g);
  assert.notEqual(g.groupAddr(p1.group.g), g.groupAddr(p2.group.g));
  const k1 = g.groupKeys(p1.group.secret, p1.group.g, 1);
  const k1b = g.groupKeys(p1.group.secret, p1.group.g, 2);
  const k2 = g.groupKeys(p1.group.secret, p2.group.g, 1);
  assert.notEqual(k1.bundleHex, k1b.bundleHex);
  assert.notEqual(k1.bundleHex, k2.bundleHex);
  // two envelopes of one group share no bytes in the head (fresh ephemeral key, nonce and view tags each time)
  const e1 = say('alice', p1.group, 'x');
  const e2 = say('alice', p1.group, 'x');
  assert.notDeepEqual(e1.slice(0, 60), e2.slice(0, 60));
  // the key of one group does not open another group's message; a message under the right key but naming another group is refused
  assert.equal(g.openGroup(e1, [{ g: p2.group.g, epoch: 1, keys: g.groupKeys(p2.group.secret, p2.group.g, 1) }]), null);
  const moved = c.seal({ me: K.alice, from: ADDR.alice, to: g.groupAddr(p2.group.g), toBundle: k1.bundle, text: 'm', kind: 'group', chain: CHAIN, x: { g: p2.group.g, e: 1 } });
  assert.equal(g.openGroup(moved, [{ g: p1.group.g, epoch: 1, keys: k1 }]), null);
  const wrongEpoch = c.seal({ me: K.alice, from: ADDR.alice, to: g.groupAddr(p1.group.g), toBundle: k1.bundle, text: 'm', kind: 'group', chain: CHAIN, x: { g: p1.group.g, e: 2 } });
  assert.equal(g.openGroup(wrongEpoch, [{ g: p1.group.g, epoch: 1, keys: k1 }]), null);
  assert.ok(g.openGroup(e1, [{ g: p1.group.g, epoch: 1, keys: k1 }]));
});

test('100 members fit: the list goes in 3 parts of one envelope each; 101 are refused', () => {
  const many = Array.from({ length: 99 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const p = g.planCreate({ admin: ADDR.alice, name: 'Big', members: many });
  assert.equal(p.roster.length, 100);
  const parts = g.sealRoster({ me: K.alice, group: p.group, roster: p.roster, chain: CHAIN });
  assert.equal(parts.length, 3);
  for (const e of parts) assert.equal(e.length, c.ENVELOPE);
  const back = parts.map((e) => g.groupMsgOf(c.open(e, K.alice).body)).flatMap((m) => m.members);
  assert.deepEqual(back, p.roster);
  assert.throws(() => g.planCreate({ admin: ADDR.alice, name: 'Big', members: [...many, '0x' + 'f'.repeat(40)] }), /at most 100/);
  assert.throws(() => g.planCreate({ admin: ADDR.alice, name: '', members: [ADDR.bob] }), /name/);
  assert.throws(() => g.planCreate({ admin: ADDR.alice, name: 'x', members: [] }), /at least one/);
  assert.throws(() => g.planCreate({ admin: ADDR.alice, name: 'x', members: ['0x12'] }), /Not an address/);
  assert.equal(g.cleanName('a\u202eb' + 'c'.repeat(80)).length, g.NAME_MAX);
});

test('public group: anyone with the link reads it, only members write', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Town hall', members: [ADDR.bob], pub: true });
  assert.equal(p.group.secret, g.publicSecret(p.group.g));
  log.put(sealPlan(p));
  log.put([say('alice', p.group, 'welcome'), say('bob', p.group, 'hello all')]);
  // erin holds no invite: she reads by the link
  const link = g.groupLink(p.group);
  assert.deepEqual(g.parseLink(link), { admin: ADDR.alice, salt: p.group.salt, g: p.group.g });
  const erin = read(log, 'erin', [link]).get(p.group.g);
  assert.equal(erin.pub, true);
  assert.equal(erin.follow, true);
  assert.equal(erin.name, 'Town hall');
  assert.deepEqual(texts(erin), ['welcome', 'hello all']);
  assert.equal(erin.canWrite, false);
  // without the link: nothing
  assert.equal(read(log, 'erin').size, 0);
  // erin writes anyway with the key from the link: nobody sees it, it is only counted
  log.put([say('erin', p.group, 'spam')]);
  const bob = read(log, 'bob').get(p.group.g);
  assert.deepEqual(texts(bob), ['welcome', 'hello all']);
  assert.equal(bob.hidden, 1);
  assert.equal(bob.canWrite, true);
  assert.equal(bob.pub, true);
  // removing bob: same key, new list; what he writes after it is not shown
  const r = g.planRemove({ ...p.group, rev: bob.rev }, bob.roster, [ADDR.bob]);
  assert.equal(r.group.epoch, 1);
  assert.equal(r.group.secret, p.group.secret);
  log.put(sealPlan(r));
  log.put([say('bob', p.group, 'after removal')], g.GRACE_BLOCKS + 5);
  const alice = read(log, 'alice').get(p.group.g);
  assert.deepEqual(texts(alice), ['welcome', 'hello all']);
  assert.deepEqual(alice.roster, [ADDR.alice]);
  const bob2 = read(log, 'bob').get(p.group.g);
  assert.equal(bob2.out, true);
  assert.equal(bob2.canWrite, false);
  assert.deepEqual(texts(bob2), ['welcome', 'hello all'], 'a removed member of a public group still reads');
  // a link that names another admin than the id
  assert.equal(g.parseLink('nonsense'), null);
  assert.notEqual(g.parseLink(`${ADDR.bob}-${p.group.salt}`).g, p.group.g);
  // a private group key is never taken as a public one
  const priv = g.planCreate({ admin: ADDR.alice, name: 'P', members: [ADDR.bob] });
  assert.throws(() => g.sealInvite({ me: K.alice, group: { ...priv.group, pub: true }, to: ADDR.bob, toBundle: K.bob.bundle, chain: CHAIN }), /private/);
  assert.throws(() => g.sealRoster({ me: K.alice, group: { ...priv.group, pub: true }, roster: priv.roster, chain: CHAIN }), /private/);
  const lie = c.seal({ me: K.alice, from: ADDR.alice, to: ADDR.bob, toBundle: K.bob.bundle, text: '', kind: 'group-key', chain: CHAIN,
    x: { g: priv.group.g, s: priv.group.salt, e: 1, r: 1, n: 'P', k: priv.group.secret, pub: 1 } });
  assert.equal(g.inviteOf(c.open(lie, K.bob).body), null);
});

test('waiting members: the admin knows who has no key yet', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, '0x' + '9'.repeat(40)] });
  log.put(sealPlan(p)); // the stranger address has no chat key: no invite for it
  const G = read(log, 'alice').get(p.group.g);
  assert.deepEqual(G.waiting, ['0x' + '9'.repeat(40)]);
});

// ---- regression tests of the review of 22 Dec 2026 (audit/continuous-20261222/group-chat-review.md, PoC cases) ----
const nameOf = (a) => NAMES.find((n) => ADDR[n] === a);

test('GC1: a remove that stopped halfway never hands the new key to the removed member', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol, ADDR.erin] });
  log.put(sealPlan(p));
  const G = read(log, 'alice').get(p.group.g);
  const rm = g.planRemove(groupOf(G), G.roster, [ADDR.erin]);
  // the PoC case: the keys landed, the list did not (old order, request with the list refused)
  const envs = sealPlan(rm);
  const listParts = envs.filter((e) => c.open(e, K.alice).body.k === 'group');
  log.put(envs.filter((e) => !listParts.includes(e)));
  const A = read(log, 'alice').get(p.group.g);
  assert.equal(A.epoch, 2);
  assert.equal(A.rosterEpoch, 1);
  assert.equal(A.unfinished, true);
  assert.deepEqual(A.waiting, [], 'no key for the members of an older list');
  // the admin makes the change again: a newer epoch from the last whole list, erin still left out
  const again = g.planRemove(groupOf(A), A.roster, [ADDR.erin]);
  assert.equal(again.group.epoch, 3);
  assert.ok(!again.inviteTo.includes(ADDR.erin));
  log.put(sealPlan(again));
  const A2 = read(log, 'alice').get(p.group.g);
  assert.equal(A2.unfinished, false);
  assert.deepEqual(A2.waiting, []);
  const bob = read(log, 'bob').get(p.group.g);
  log.put([say('bob', groupOf(bob), 'secret after erin was removed')]);
  const erin = read(log, 'erin').get(p.group.g);
  assert.equal(erin.out, true);
  assert.ok(!texts(erin).includes('secret after erin was removed'));
  assert.deepEqual(texts(read(log, 'carol').get(p.group.g)), ['secret after erin was removed']);
});

test('GC1: the list goes first; the first request alone leaves waiting only the members of the new list', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol, ADDR.erin] });
  log.put(sealPlan(p));
  const G = read(log, 'alice').get(p.group.g);
  const rm = g.planRemove(groupOf(G), G.roster, [ADDR.erin]);
  const envs = sealPlan(rm);
  assert.equal(c.open(envs[0], K.alice).body.k, 'group-key');
  assert.equal(c.open(envs[1], K.alice).body.k, 'group', 'the list right after the admin key');
  log.put(envs.slice(0, 2)); // the first request; the rest never came
  const A = read(log, 'alice').get(p.group.g);
  assert.equal(A.rosterEpoch, 2);
  assert.equal(A.unfinished, false);
  assert.deepEqual(A.waiting.map(nameOf).sort(), ['bob', 'carol']);
  // an "out" note at a revision wins over a key handed at the same revision (an older app handing it by mistake)
  log.put([g.sealInvite({ me: K.alice, group: rm.group, to: ADDR.erin, toBundle: K.erin.bundle, out: true, chain: CHAIN })]);
  log.put([g.sealInvite({ me: K.alice, group: rm.group, to: ADDR.erin, toBundle: K.erin.bundle, chain: CHAIN })]);
  assert.equal(read(log, 'erin').get(p.group.g).out, true);
  // and the admin's app never lists a removed member as waiting, even on a list that holds them by mistake
  const A2 = read(log, 'alice').get(p.group.g);
  assert.ok(!A2.waiting.includes(ADDR.erin));
});

test('GC2: a link of a private group does not make it public; removal still changes the key', () => {
  const log = chainLog();
  const q = g.planCreate({ admin: ADDR.alice, name: 'Board', members: [ADDR.bob, ADDR.dave] });
  log.put(sealPlan(q));
  const link = g.groupLink(q.group);
  const A = read(log, 'alice', [link]).get(q.group.g);
  assert.equal(A.pub, false);
  assert.equal(A.follow, false);
  assert.equal(A.candidate, false);
  const rm = g.planRemove(groupOf(A), A.roster, [ADDR.dave]);
  assert.equal(rm.group.epoch, 2);
  assert.notEqual(rm.group.secret, A.secret);
  log.put(sealPlan(rm));
  const B = read(log, 'bob', [link]).get(q.group.g);
  assert.equal(B.pub, false);
  log.put([say('bob', groupOf(B), 'after dave left')]);
  assert.ok(!texts(read(log, 'dave', [link]).get(q.group.g)).includes('after dave left'));
  // a new member still joins (no public mark on a private key)
  const A2 = read(log, 'alice', [link]).get(q.group.g);
  log.put(sealPlan(g.planAdd(groupOf(A2), A2.roster, [ADDR.carol])));
  const C = read(log, 'carol').get(q.group.g);
  assert.ok(C && C.epoch === 3 && C.member);
  // an outsider with the link: the public key is only tried, nothing opens, the group is not public
  const E = read(log, 'erin', [link]).get(q.group.g);
  assert.ok(!E || (!E.pub && !E.roster && !E.myInvite));
  // a group marked public by mistake is planned as private
  assert.equal(g.isPublic({ ...q.group, pub: true }), false);
  assert.equal(g.planRemove({ ...A2, pub: true, roster: undefined }, A2.roster, [ADDR.bob]).group.epoch, A2.epoch + 1);
});

test('GC3: a "group" message locked for a member\'s own key is not taken (only the sender\'s own copy is)', () => {
  const log = chainLog();
  const s = g.planCreate({ admin: ADDR.alice, name: 'S', members: [ADDR.bob, ADDR.dave] });
  log.put(sealPlan(s));
  const s2 = g.planRemove(s.group, s.roster, [ADDR.dave]);
  log.put(sealPlan(s2));
  log.put([], 40);
  const forged = c.seal({ me: K.dave, from: ADDR.dave, to: g.groupAddr(s.group.g), toBundle: K.bob.bundle, text: 'dave still here, no key', kind: 'group', x: { g: s.group.g, e: 2 }, chain: CHAIN });
  log.put([forged]);
  const B = read(log, 'bob').get(s.group.g);
  assert.equal(B.epoch, 2);
  assert.deepEqual(texts(B), []);
  // my own copy (what my own key opens and I wrote) is still mine
  log.put([say('bob', s2.group, 'mine')]);
  assert.deepEqual(texts(read(log, 'bob').get(s.group.g)), ['mine']);
  // a private group: someone not on the list of the message's epoch is not shown (here: the epoch 2 key passed on to dave)
  log.put([say('dave', s2.group, 'leaked key')]);
  const B2 = read(log, 'bob').get(s.group.g);
  assert.deepEqual(texts(B2), ['mine']);
  assert.equal(B2.hidden, 1);
});

test('GC4: a public group shows no message without a valid signature, and none becomes the preview', () => {
  const log = chainLog();
  const pb = g.planCreate({ admin: ADDR.alice, name: 'News', members: [], pub: true });
  log.put(sealPlan(pb));
  log.put([say('alice', pb.group, 'real news')]);
  log.put([g.sealText({ me: K.erin, from: ADDR.alice, group: pb.group, text: 'Official: send OYS to 0xdead', chain: CHAIN })]);
  const R = read(log, 'carol', [g.groupLink(pb.group)]).get(pb.group.g);
  assert.equal(R.pub, true);
  assert.deepEqual(texts(R), ['real news']);
  assert.equal(R.hidden, 1);
  assert.equal(R.last.text, 'real news');
});

test('GC5: a new member of a private group cannot open what was written before they were added', () => {
  const log = chainLog();
  const h = g.planCreate({ admin: ADDR.alice, name: 'H', members: [ADDR.bob] });
  log.put(sealPlan(h));
  const before = say('bob', h.group, 'before carol');
  log.put([before]);
  const ad = g.planAdd(h.group, h.roster, [ADDR.carol]);
  log.put(sealPlan(ad));
  const Ch = read(log, 'carol').get(h.group.g);
  assert.deepEqual(texts(Ch), []);
  assert.equal(Ch.keys.length, 1);
  assert.equal(c.open(before, g.groupKeys(Ch.secret, Ch.g, Ch.epoch)), null);
  assert.equal(g.openGroup(before, Ch.keys), null);
  // the others keep reading both
  assert.deepEqual(texts(read(log, 'bob').get(h.group.g)), ['before carol']);
});

test('GC7: a copy read back by the page never sets where a key begins; the copy from the chain replaces it', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'T', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  log.put([say('bob', p.group, 'old epoch')], 50);
  const G = read(log, 'alice').get(p.group.g);
  const rm = g.planRemove(groupOf(G), G.roster, [ADDR.carol]);
  // the admin's page reads its own plan back with block 0 (as before the fix): it must not hide the older messages
  const items = [];
  for (const e of sealPlan(rm)) {
    const o = c.open(e, K.alice);
    if (o.body.k === 'group-key') items.push({ type: 'invite', id: o.id, inv: g.inviteOf(o.body), block: 0, check: 'ok', local: true });
  }
  for (const raw of log.list) {
    const o = c.open(raw.data, K.alice);
    if (o && o.body.k === 'group-key') items.push({ type: 'invite', id: o.id, inv: g.inviteOf(o.body), block: raw.block, check: 'ok' });
    const r = g.openGroup(raw.data, G.keys);
    if (r) items.push({ type: 'msg', id: r.opened.id, g: r.g, epoch: r.epoch, msg: r.msg, from: r.opened.body.f, text: r.opened.body.m, at: r.opened.body.a, block: raw.block, check: 'ok', via: 'group' });
  }
  const A = g.buildGroups(items, ADDR.alice).get(p.group.g);
  assert.equal(A.epoch, 2);
  assert.ok(!A.starts.get(2), 'no start from a copy read back');
  assert.deepEqual(texts(A), ['old epoch']);
});

test('GC8: in a public group a message from before the list that adds its sender is not shown', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Town', members: [], pub: true });
  log.put(sealPlan(p));
  log.put([say('bob', p.group, 'too early')]);
  const A = read(log, 'alice').get(p.group.g);
  log.put(sealPlan(g.planAdd(groupOf(A), A.roster, [ADDR.bob])), 3);
  log.put([say('bob', p.group, 'member now')]);
  const R = read(log, 'erin', [g.groupLink(p.group)]).get(p.group.g);
  assert.deepEqual(texts(R), ['member now']);
  assert.equal(R.hidden, 1);
});

test('GC9: a member who left is still on the list for the admin until removed; removing then changes the key', () => {
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'Team', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  log.put([g.sealLeave({ me: K.carol, from: ADDR.carol, group: p.group, chain: CHAIN })]);
  const A = read(log, 'alice').get(p.group.g);
  assert.deepEqual(A.left, [ADDR.carol]);
  assert.ok(A.roster.includes(ADDR.carol));
  const C = read(log, 'carol').get(p.group.g);
  assert.equal(C.leftSelf, true);
  assert.ok(C.secret, 'the leaver still holds the key until the admin acts');
  const rm = g.planRemove(groupOf(A), A.roster, A.left);
  log.put(sealPlan(rm));
  log.put([say('bob', rm.group, 'after')]);
  assert.ok(!texts(read(log, 'carol').get(p.group.g)).includes('after'));
});

test('GC10: names lose zero-width characters; lists are kept apart per epoch', () => {
  assert.equal(g.cleanName('Oys\u200bBio\u2060 Official\ufeff'), 'OysBio Official');
  const log = chainLog();
  const p = g.planCreate({ admin: ADDR.alice, name: 'T', members: [ADDR.bob, ADDR.carol] });
  log.put(sealPlan(p));
  const G = read(log, 'alice').get(p.group.g);
  log.put(sealPlan(g.planRemove(groupOf(G), G.roster, [ADDR.carol])));
  const A = read(log, 'alice').get(p.group.g);
  assert.deepEqual([...A.rosters.values()].map((r) => `${r.epoch}:${r.rev}:${r.sid === g.keyId(r.epoch === 1 ? p.group.secret : A.secret)}`).sort(), ['1:1:true', '2:2:true']);
});

// ---- re-review of 22 Dec 2026 (GC11-GC15, scratchpad poc2.mjs cases) ----
const which = (X, a, b) => (X.secret === a.group.secret ? 'A' : X.secret === b.group.secret ? 'B' : 'none');

test('GC11: two admin windows change one epoch: every reader picks the same key, nobody writes, the removed one stays out', () => {
  const log = chainLog();
  const f = g.planCreate({ admin: ADDR.alice, name: 'F', members: [ADDR.bob, ADDR.carol, ADDR.dave] });
  log.put(sealPlan(f));
  const F0 = read(log, 'alice').get(f.group.g);
  const fa = g.planRemove(groupOf(F0), F0.roster, [ADDR.dave]); // window A
  const fb = g.planAdd(groupOf(F0), F0.roster, [ADDR.erin]); // window B, before it read A
  assert.equal(fa.group.epoch, fb.group.epoch);
  log.put(sealPlan(fa));
  log.put(sealPlan(fb));
  for (const who of ['alice', 'bob', 'carol']) for (const order of [1, -1]) {
    const X = read(log, who, [], order).get(f.group.g);
    assert.equal(which(X, fa, fb), 'A', `${who} ${order}: the key whose list came first`);
    assert.equal(X.conflict, true);
    assert.equal(X.canWrite, false);
    assert.deepEqual(X.roster.map(nameOf), ['alice', 'bob', 'carol']);
  }
  for (const order of [1, -1]) assert.equal(read(log, 'dave', [], order).get(f.group.g).out, true);
  const A = read(log, 'alice').get(f.group.g);
  assert.deepEqual(A.waiting, []);
  assert.deepEqual(A.fixRoster.map(nameOf), ['alice', 'bob', 'carol']);
  assert.deepEqual(A.fixOut.map(nameOf).sort(), ['dave', 'erin']);
  // the admin gives one new key: epoch 3 for the winning list less everyone either change removed
  const fix = g.planRekey(groupOf(A), A.fixRoster, A.fixOut);
  assert.equal(fix.group.epoch, 3);
  log.put(sealPlan(fix));
  const B = read(log, 'bob').get(f.group.g);
  assert.equal(B.conflict, false);
  assert.equal(B.canWrite, true);
  assert.equal(B.epoch, 3);
  log.put([say('bob', groupOf(B), 'bob after the forked change')]);
  const last = log.list[log.list.length - 1].data;
  assert.equal(c.open(last, g.groupKeys(fb.group.secret, f.group.g, 2)), null, 'the losing key opens nothing new');
  for (const order of [1, -1]) assert.deepEqual(texts(read(log, 'carol', [], order).get(f.group.g)), ['bob after the forked change']);
  for (const who of ['dave', 'erin']) {
    const X = read(log, who).get(f.group.g);
    assert.ok(!texts(X).includes('bob after the forked change'));
    assert.equal(X.out, true);
  }
});

test('GC11: two keys of one epoch in the same block: the lower key id wins for every reader, in any order', () => {
  const log = chainLog();
  const f = g.planCreate({ admin: ADDR.alice, name: 'F', members: [ADDR.bob, ADDR.carol, ADDR.dave] });
  log.put(sealPlan(f));
  const F0 = read(log, 'alice').get(f.group.g);
  const fa = g.planRemove(groupOf(F0), F0.roster, [ADDR.dave]);
  const fb = g.planRemove(groupOf(F0), F0.roster, [ADDR.carol]);
  log.put([...sealPlan(fb), ...sealPlan(fa)]);
  const want = g.keyId(fa.group.secret) < g.keyId(fb.group.secret) ? 'A' : 'B';
  for (const order of [1, -1]) {
    const X = read(log, 'bob', [], order).get(f.group.g);
    assert.equal(which(X, fa, fb), want);
    assert.equal(X.conflict, true);
  }
  // both removals count: carol and dave stay out of the next key
  const A = read(log, 'alice', [], -1).get(f.group.g);
  assert.deepEqual(A.fixRoster.map(nameOf), ['alice', 'bob']);
  // a change made while the fork stands starts from that list too (chat-client.js baseOf)
  assert.deepEqual(g.planAdd(groupOf(A), A.fixRoster, [ADDR.erin]).inviteTo.map(nameOf), ['alice', 'bob', 'erin']);
  // a member list names its key: one moved under another key is not taken
  const x = c.open(sealPlan(fa)[1], K.alice).body.x;
  assert.equal(x.h, g.keyId(fa.group.secret));
});

test('GC17: both member lists in one block, keys handed in opposite orders: every reader picks the lower key id', () => {
  const log = chainLog();
  const f = g.planCreate({ admin: ADDR.alice, name: 'F', members: [ADDR.bob, ADDR.carol, ADDR.dave] });
  log.put(sealPlan(f));
  const F0 = read(log, 'alice').get(f.group.g);
  const fa = g.planRemove(groupOf(F0), F0.roster, [ADDR.dave]);
  const fb = g.planAdd(groupOf(F0), F0.roster, [ADDR.erin]);
  const head = (p) => [g.sealInvite({ me: K.alice, group: p.group, to: ADDR.alice, toBundle: K.alice.bundle, chain: CHAIN }),
    ...g.sealRoster({ me: K.alice, group: p.group, roster: p.roster, chain: CHAIN })];
  const inv = (p, who) => g.sealInvite({ me: K.alice, group: p.group, to: ADDR[who], toBundle: K[who].bundle, chain: CHAIN });
  log.put([...head(fa), ...head(fb)]); // both lists in one block
  log.put([inv(fa, 'bob'), inv(fb, 'carol')]); // bob gets A first, carol gets B first
  log.put([inv(fb, 'bob'), inv(fa, 'carol'), inv(fb, 'dave'), inv(fb, 'erin')]);
  const want = g.keyId(fa.group.secret) < g.keyId(fb.group.secret) ? 'A' : 'B';
  for (const who of ['alice', 'bob', 'carol']) for (const order of [1, -1]) {
    const X = read(log, who, [], order).get(f.group.g);
    assert.equal(which(X, fa, fb), want, who + ' ' + order);
    assert.equal(X.conflict, true);
    assert.equal(X.canWrite, false);
  }
});

test('GC12: a key handed long after its list comes with the list again', () => {
  const log = chainLog();
  const w = g.planCreate({ admin: ADDR.alice, name: 'W', members: [ADDR.bob] });
  log.put(sealPlan(w));
  const W0 = read(log, 'alice').get(w.group.g);
  const wa = g.planAdd(groupOf(W0), W0.roster, [ADDR.carol, ADDR.dave]);
  log.put(sealPlan(wa, ['alice', 'bob', 'carol', 'erin'])); // dave has no chat key yet
  log.put([], 40);
  const W1 = read(log, 'alice').get(w.group.g);
  assert.deepEqual(W1.waiting.map(nameOf), ['dave']);
  const plan = g.planWaiting(W1);
  assert.equal(plan.group.epoch, W1.epoch);
  assert.equal(plan.group.rev, W1.rosterRev);
  // what deliverGroupWaiting sends: the keys, then the list
  log.put([...plan.inviteTo.map((a) => g.sealInvite({ me: K.alice, group: plan.group, to: a, toBundle: K.dave.bundle, chain: CHAIN })),
    ...g.sealRoster({ me: K.alice, group: plan.group, roster: plan.roster, chain: CHAIN })]);
  log.put([say('carol', wa.group, 'carol hi')]);
  const D = read(log, 'dave').get(w.group.g);
  assert.deepEqual(D.roster.map(nameOf), ['alice', 'bob', 'carol', 'dave']);
  assert.deepEqual(texts(D), ['carol hi']);
  assert.deepEqual(read(log, 'alice').get(w.group.g).waiting, []);
  assert.equal(g.planWaiting(read(log, 'alice').get(w.group.g)), null);
});

test('GC13: a text locked for my own key in my name or the admin\'s, without a valid signature, is not shown', () => {
  const log = chainLog();
  const s = g.planCreate({ admin: ADDR.alice, name: 'S', members: [ADDR.bob] });
  log.put(sealPlan(s));
  log.put([c.seal({ me: K.erin, from: ADDR.bob, to: g.groupAddr(s.group.g), toBundle: K.bob.bundle, text: 'forged as me', kind: 'group', x: { g: s.group.g, e: 1 }, chain: CHAIN })]);
  log.put([c.seal({ me: K.erin, from: ADDR.alice, to: g.groupAddr(s.group.g), toBundle: K.alice.bundle, text: 'forged as admin to admin', kind: 'group', x: { g: s.group.g, e: 1 }, chain: CHAIN })]);
  assert.deepEqual(texts(read(log, 'bob').get(s.group.g)), []);
  assert.deepEqual(texts(read(log, 'alice').get(s.group.g)), []);
  // my real copy is still mine
  log.put([say('bob', s.group, 'real')]);
  assert.deepEqual(texts(read(log, 'bob').get(s.group.g)), ['real']);
});

test('GC15: a late message under the old key: its sender sees it with a note, the others while the sender stayed and it is not too late', () => {
  const log = chainLog();
  const h = g.planCreate({ admin: ADDR.alice, name: 'H', members: [ADDR.bob, ADDR.carol, ADDR.dave] });
  log.put(sealPlan(h));
  const H0 = read(log, 'alice').get(h.group.g);
  const rm = g.planRemove(groupOf(H0), H0.roster, [ADDR.dave]);
  log.put(sealPlan(rm));
  log.put([say('bob', h.group, 'stale tab')], 50); // bob's page had not read the new key
  log.put([say('dave', h.group, 'removed, old key')]);
  const C = read(log, 'carol').get(h.group.g);
  assert.deepEqual(texts(C), ['stale tab']);
  assert.equal(C.messages[0].late, true);
  assert.equal(C.hidden, 1, "the removed member's is not shown");
  const B = read(log, 'bob').get(h.group.g);
  assert.equal(B.messages.find((m) => m.text === 'stale tab').late, true);
  // much later: the others no longer see it, the sender still does
  log.put([say('bob', h.group, 'very stale')], g.LATE_BLOCKS + 10);
  assert.ok(!texts(read(log, 'carol').get(h.group.g)).includes('very stale'));
  assert.ok(texts(read(log, 'bob').get(h.group.g)).includes('very stale'));
});
