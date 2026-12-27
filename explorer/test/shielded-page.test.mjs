// The page of private transfers where it can cost somebody money: a list that is cut off, a file that comes late, amounts that can be read in two
// ways, another order on a second device, another disclosure key. Each test stands for a finding of the review of 20 December 2026 (P1 to P11, F1, F4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, all, c, file, hooks, nextTick, page, scReal, sleep } from './shielded-page-harness.mjs';

const G = 10n ** 9n, final = async () => ({ state: 'final' }), now = () => Math.floor(Date.now() / 1000);
const list = (from, n, amount = '1') => Array.from({ length: n }, (_, i) => `${A(from + i)},${amount}`).join('\n');
const start = (o = {}) => { for (const k of Object.keys(hooks)) delete hooks[k]; const p = page({ svc: final, ...o }); p.open(all); return p; };
const take = async (p, text) => { p.paste.text = text; p.useList(); await nextTick(); };
const filled = (p) => p.everybody.value.filter((l) => !l.blank).length;
const told = (p) => p.log.flatMap((l) => l.pay.map((x) => x[0]));
const once = (p, n) => { const t = told(p); assert.equal(t.length, n); assert.equal(new Set(t).size, n); };
// what the history says after these orders
const history = (orders, time = now()) => orders.map((o, i) => ({ kind: 'sent', time, pos: i, lines: o.pay.map(([to, v]) => ({ id: String(BigInt(to)), to, v })) }));

test('a list of 70 is paid in three orders, each wallet once', async () => {
  const p = start(); await take(p, list(1, 70));
  assert.equal(p.action.value.label, 'Send 70 OYS to 70 wallets');
  await p.go(); assert.deepEqual(p.log.map((l) => l.pay.length), [31, 31, 8]); once(p, 70); assert.equal(filled(p), 0);
});
test('P1: the wallet locks in the middle of a list: the rest waits for the same owner, and only for him', async () => {
  let n = 0; const p = start({ svc: async () => { if (++n === 2) p.wallet.account = null; return { state: 'final' }; } });
  await take(p, list(1, 100)); await p.go(); await sleep(20);
  assert.equal(p.me.value, null); assert.deepEqual([p.cut.value.wallets, p.cut.value.list.length], [31, 69]);
  assert.equal(p.dropped.ids.length, 31, 'the order on its way is remembered');
  assert.equal(filled(p), 0, 'nothing of it stands in the form of somebody else');
});
test('P1: the same file again asks before it pays anybody twice', async () => {
  let n = 0; const p = start({ svc: async () => { if (++n === 1) p.run.stop = true; return { state: 'final' }; } });
  await take(p, list(1, 100)); await p.go(); assert.deepEqual([p.log.length, filled(p)], [1, 69]);
  p.view.history = history(p.log); p.view.turn++;
  // the same file over the rest: 69 lines stand there twice, and the 31 that are paid are named after those are out
  await take(p, list(1, 100)); assert.equal(p.problems.value, 69); p.dropBad(); await nextTick();
  assert.deepEqual([filled(p), p.twiceN.value, p.action.value.ok, p.action.value.label], [100, 31, false, '31 wallets were paid already']);
  await p.go(); assert.equal(p.log.length, 1, 'nothing goes out before that is answered');
  p.dropTwice(); await nextTick(); assert.deepEqual([filled(p), p.twiceN.value, p.left.value.length], [69, 0, 100]);
  await p.go(); once(p, 100);
});
test('P1: paying them again is possible, when it is said; other amounts and older payments are not asked about', async () => {
  const p = start(); p.view.history = hooks.history = history([{ pay: [[A(1), G], [A(2), G]] }]); p.view.turn++;
  await take(p, list(1, 2)); assert.equal(p.twiceN.value, 2); p.again.value = true; assert.equal(p.action.value.ok, true); await p.go(); assert.equal(told(p).length, 2);
  await take(p, list(1, 2)); assert.equal(p.twiceN.value, 2, 'asked anew for the next list');
  p.fill([]); await take(p, list(1, 2, '3')); assert.equal(p.twiceN.value, 0);
  p.view.history = history([{ pay: [[A(1), G], [A(2), G]] }], now() - 8 * 86_400); p.view.turn++; p.fill([]); await take(p, list(1, 2)); assert.equal(p.twiceN.value, 0);
});
test('P1: what was paid is also seen when it appears in the reading right before the order', async () => {
  const p = start(); await take(p, list(1, 3)); assert.equal(p.action.value.ok, true);
  hooks.history = history([{ pay: [[A(2), G]] }]); await p.go();
  assert.equal(p.log.length, 0); assert.match(p.msg.value, /Nothing was sent/);
});
test('P1: no second order to a wallet whose last one is not settled', async () => {
  let n = 0; const p = start({ svc: async () => { if (++n === 1) throw Object.assign(new Error('offline.'), { code: 'offline' }); return { state: 'final' }; } });
  p.rows.value = [{ to: A(5), amount: '2' }]; await nextTick(); await p.go(); assert.ok(p.held.value); p.close(); p.open(all);
  p.rows.value = [{ to: A(5), amount: '2' }]; await nextTick(); await p.go(); assert.equal(p.log.length, 1); assert.match(p.msg.value, /nobody is paid twice/);
  p.rows.value = [{ to: A(6), amount: '2' }]; await nextTick(); await p.go(); assert.equal(p.log.length, 2, 'another wallet can be paid');
  hooks.history = history([p.log[0]]); p.rows.value = [{ to: A(5), amount: '2' }]; await nextTick(); await p.go(); assert.equal(p.log.length, 3, 'and the same one when the history shows the first');
});
test('P1: Close asks while a list is being paid; a click on the open tab and a look at Add take nothing away', async () => {
  let asked = 0, n = 0; const p = start({ prove: async () => { if (++n === 2) p.closeNow(); return { proof: 1, ms: 1 }; } }); hooks.confirm = () => { asked++; return false; };
  await take(p, list(1, 70)); await p.go(); assert.equal(asked, 1); once(p, 70);
  await take(p, list(101, 40)); p.pickTab('send'); await nextTick(); assert.equal(filled(p), 40);
  p.pickTab('add'); await nextTick(); p.pickTab('send'); await nextTick(); assert.equal(filled(p), 40);
});
test('P3: a file that is read while something else starts pays nobody and loses nobody', async () => {
  const p = start(); p.rows.value = [{ to: A(500), amount: '5' }]; await nextTick();
  const r = p.readFile(file(list(1, 40), 20)), g = p.go(); await Promise.all([r, g]); await nextTick();
  assert.equal(p.log.length, 0); assert.equal(filled(p), 41);
  const q = start(), f = q.readFile(file(list(1, 40), 20)); q.wallet.account = A(77); await nextTick(); q.open(all); await f; assert.equal(filled(q), 0, 'not into the form of another account');
});
test('P4: an amount that can be read in two ways is asked about, in a list', async () => {
  const p = start(); await take(p, `${A(1)};1.500\n${A(2)};1,500\n${A(3)};1500\n${A(4)};1.5000\n${A(5)};0.125\n${A(6)};12.5`);
  assert.deepEqual(p.everybody.value.map((l) => !!l.bad), [true, true, false, false, false, false]);
  for (const i of [0, 1]) assert.match(p.everybody.value[i].bad, /Write 1500, or 1\.5000/);
  const q = start(); q.rows.value = [{ to: A(1), amount: '1.125' }]; await nextTick(); assert.equal(q.action.value.label, 'Send 1.125 OYS', 'one wallet: the button says it');
});
test('P5: lines that are removed are followed by the next ones of the list', async () => {
  const p = start(); await take(p, list(1, 100)); for (let i = 0; i < 30; i++) p.dropRow(1); await nextTick();
  assert.deepEqual([p.many.value, p.rows.value.length, p.queue.value.length, p.action.value.label], [true, 31, 39, 'Send 70 OYS to 70 wallets']);
});
test('P6: coins that another order has spent do not count this part of the list as paid', async () => {
  for (const mine of [false, true]) {
    let n = 0; const p = start({ svc: async () => { throw Object.assign(new Error('x.'), { code: ++n === 1 ? 'offline' : 'paused' }); } });
    await take(p, list(1, 70)); await p.go(); assert.ok(p.held.value);
    p.notes.unspent = [{ pos: 2, v: 10n ** 14n }]; if (mine) hooks.history = history(p.log); await p.go(); await nextTick();
    assert.equal(p.held.value, null); assert.deepEqual([filled(p), p.run.wallets], mine ? [39, 31] : [70, 0]); assert.match(p.msg.value, mine ? /are spent now/ : /nothing of it was sent/);
  }
});
test('P7: two lines that have become one person are not both paid', async () => {
  let late = false; const p = start(); p.open((a) => (a === A(1) ? { pk: late ? 77n : 1n, E: new Uint8Array(32) } : a === A(2) ? { pk: 77n, E: new Uint8Array(32) } : all(a)));
  await take(p, list(1, 3)); assert.equal(p.action.value.ok, true); late = true; await p.go(); assert.equal(p.log.length, 0); assert.match(p.msg.value, /Nothing was sent/);
});
test('F1, P8: nothing is sealed to a disclosure key that the user has not seen, also not when it changes on the way', async () => {
  const p = start(); p.s.value = { ...p.s.value, key: { K: 'other', tag: 'k', n: 2 } }; p.rows.value = [{ to: A(1), amount: '1' }]; await nextTick();
  assert.equal(p.otherKey.value, true); await p.go(); assert.equal(p.log.length, 0); assert.match(p.msg.value, /disclosure key/);
  p.takeKey(); await p.go(); assert.deepEqual([p.log.length, hooks.K], [1, 'other']);
  const q = start(); q.tab.value = 'withdraw'; await nextTick(); Object.assign(q.out, { to: A(1), amount: '1' }); await nextTick();
  hooks.rpc = (m) => { if (m === 'eth_getCode') q.s.value = { ...q.s.value, key: { K: 'another', tag: 'k' } }; }; await q.go();
  assert.ok(q.log.length === 0 || hooks.K !== 'another', `sealed to ${hooks.K}`);
});
test('F4: an old state is not used to send', async () => {
  const p = start(); p.s.value = { ...p.s.value, at: now() - scReal.STALE - 5 }; p.rows.value = [{ to: A(1), amount: '1' }]; await nextTick(); await p.go();
  assert.equal(p.log.length, 0); assert.match(p.msg.value, /more than 3 hours old/);
});
test('P9: a saved file holds no formula, and can be taken in again', async () => {
  const p = start(); assert.equal(p.csv([['=1+1', '-2', 'a"b']]), '"\'=1+1","\'-2","a""b"');
  await take(p, `"address","amount","reason"\n"${A(1)}","1.5","An amount above 0, or not"\n"${A(2)}","2","x"`);
  assert.deepEqual(p.rows.value.map((r) => r.amount), ['1.5', '2']); assert.equal(p.problems.value, 0);
});
test('P11: a thousand private addresses are decoded once', async () => {
  const p = start(), E = c.fromHex(`0x09${'00'.repeat(31)}`, 32);
  await take(p, Array.from({ length: 1000 }, (_, i) => `${c.addressText({ pk: BigInt(i + 5), E }, scReal.CHAIN)},1`).join('\n')); assert.equal(p.everybody.value.length, 1000);
  p.everybody.value; p.view.turn++; const t = performance.now(); p.everybody.value; assert.ok(performance.now() - t < 400, `${(performance.now() - t).toFixed(0)} ms`);
});

// OYS-573: what the service answers is not enough. An order is shown as done only when a state that stands on the anchor contract holds it.
test('OYS-573: "final" of the service without the order in the state on the chain: not confirmed, the form keeps it, nothing says done', async () => {
  const p = start(); hooks.unseen = true; Object.assign(p.CONFIRM, { tries: 2, pause: 5 });
  await take(p, list(1, 40)); await p.go();
  assert.equal(p.log.length, 1, 'the list stops at the first order that is not clearly done');
  assert.ok(p.held.value); assert.equal(p.done.value, null); assert.equal(p.run.wallets, 0); assert.equal(filled(p), 40);
  assert.match(p.msg.value, /the state on the chain does not show it yet\. It is not confirmed\. Ask again sends the same order/);
  // the state on the chain comes later: the same order again, and now it is done
  hooks.unseen = false; await p.deliver();
  assert.equal(p.held.value, null); assert.ok(p.done.value); assert.equal(p.log.length, 1, 'no second order');
});
test('OYS-573: a service with a second ledger says "final": the contract has another step there, and the page says so instead of done', async () => {
  const p = start(); await take(p, list(1, 2));
  hooks.fresh = async () => { if (p.log.length) throw Object.assign(new Error('The private service shows a state that is not the one on the chain.'), { code: 'statement' }); };
  await p.go();
  assert.equal(p.log.length, 1); assert.ok(p.held.value); assert.equal(p.done.value, null); assert.equal(p.run.wallets, 0);
  assert.match(p.msg.value, /not the one on the chain\. It is not confirmed/);
  hooks.fresh = null;
});
test('OYS-573: the chain cannot be read after the answer: not confirmed, never done', async () => {
  const p = start(); Object.assign(p.CONFIRM, { tries: 2, pause: 5 }); await take(p, list(1, 1));
  hooks.fresh = async () => { if (p.log.length) throw Object.assign(new Error('The chain cannot be read right now.'), { code: 'busy' }); };
  await p.go();
  assert.ok(p.held.value); assert.equal(p.done.value, null); assert.match(p.msg.value, /It is not confirmed/);
  hooks.fresh = null;
});
