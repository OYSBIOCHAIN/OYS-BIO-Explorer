// Mining points: each solution once, limits of a day, and a payment that is never made twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { parseTransaction, keccak256, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
const { createMiningPoints } = createRequire(import.meta.url)('../lib/mining-points.js');

const A = (n) => '0x' + n.toString(16).padStart(40, '0'), D = (n) => '0x' + n.toString(16).padStart(64, '0');
const httpError = (status, message) => Object.assign(new Error(message), { status });
function world(more = {}) {
  const w = { t: Date.UTC(2027, 0, 2, 12), sent: [], mined: new Map(), nonce: 0, balance: parseEther('100'), lost: false, down: false, code: new Set(), n: 0, db: new DatabaseSync(':memory:') };
  const rpc = async (m, p) => {
    if (w.down) throw new Error('no answer');
    if (m === 'eth_getTransactionReceipt') return w.mined.get(p[0]) || null;
    if (m === 'eth_getTransactionCount') return '0x' + w.nonce.toString(16);
    if (m === 'eth_gasPrice') return '0x3b9aca00';
    if (m === 'eth_getBalance') return '0x' + w.balance.toString(16);
    if (m === 'eth_sendRawTransaction') { if (w.lost) throw new Error('the line broke'); w.sent.push(p[0]); return keccak256(p[0]); }
    throw new Error(m);
  };
  w.mine = (raw, status = '0x1') => { w.mined.set(keccak256(raw), { status }); w.nonce++; };
  w.make = () => createMiningPoints({ db: w.db, payer: privateKeyToAccount(w.key ||= generatePrivateKey()), rpc, chainId: 69798, httpError, now: () => w.t, hasCode: async (a) => w.code.has(a), ...more });
  w.p = w.make(); w.add = (a, k) => { for (let i = 0; i < k; i++) w.p.add(a, D(++w.n)); };
  return w;
}

test('a solution counts once, also after a restart; addresses do not mix', () => {
  const w = world(); w.add(A(1), 3); w.p.add(A(2), D(900)); assert.throws(() => w.p.add(A(2), D(900)), (e) => e.status === 409); assert.throws(() => w.make().add(A(3), D(900)), (e) => e.status === 409);
  assert.equal(w.p.of(A(1)).have, 3); assert.equal(w.p.of(A(1).toUpperCase().replace('0X', '0x')).have, 3); assert.equal(w.p.of(A(3)).have, 0); assert.equal(w.p.of(A(1)).now, 0, 'below the smallest exchange');
});
test('points become coins for the address itself, and only once', async () => {
  const w = world(); w.add(A(1), 25); const r = await w.p.convert(A(1)); const t = parseTransaction(w.sent[0]); assert.deepEqual([t.to, t.value, t.chainId, t.nonce], [A(1), parseEther('0.25'), 69798, 0]); assert.equal(r.txHash, keccak256(w.sent[0])); assert.equal(r.rest.have, 0);
  await assert.rejects(w.p.convert(A(1)), (e) => e.status === 400); w.add(A(1), 20); const two = await Promise.allSettled([w.p.convert(A(1)), w.p.convert(A(1)), w.p.convert(A(1))]); assert.equal(two.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(new Set(w.sent.map((x) => parseTransaction(x).nonce)).size, 2, 'the next payment does not take the number of one on its way');
});
test('the limits of a day: for one address and for everybody; the rest stays for the next day', async () => {
  const w = world({ perDay: 1, pot: 1.5 }); w.add(A(1), 250); w.add(A(2), 250);
  assert.equal((await w.p.convert(A(1))).points, 100); w.mine(w.sent[0]); await assert.rejects(w.p.convert(A(1)), (e) => e.status === 429 && /This address/.test(e.message)); assert.equal(w.p.of(A(1)).have, 150);
  assert.equal((await w.p.convert(A(2))).points, 50); w.mine(w.sent[1]); await assert.rejects(w.p.convert(A(2)), (e) => e.status === 429 && /for today/.test(e.message));
  w.t += 86400e3; assert.equal((await w.p.convert(A(1))).points, 100);
});
test('a payment whose answer was lost is sent again as it was, never as a second payment', async () => {
  const w = world(); w.add(A(1), 30); w.lost = true; const r = await w.p.convert(A(1)); assert.equal(w.sent.length, 0); w.lost = false; w.p = w.make(); await w.p.settle(); await w.p.settle(); assert.equal(new Set(w.sent).size, 1); assert.equal(keccak256(w.sent[0]), r.txHash);
  w.mine(w.sent[0]); await w.p.settle(); const n = w.sent.length; await w.p.settle(); assert.equal(w.sent.length, n); assert.equal(w.p.of(A(1)).have, 0);
});
test('points come back when the payment failed or its number was used by another transaction', async () => {
  const w = world(); w.add(A(1), 30); await w.p.convert(A(1)); w.mine(w.sent[0], '0x0'); await w.p.settle(); assert.equal(w.p.of(A(1)).have, 30); await w.p.convert(A(1)); w.nonce++; await w.p.settle(); assert.equal(w.p.of(A(1)).have, 30); assert.equal(w.p.of(A(1)).now, 30, 'and they do not count against the day');
});
test('nothing is taken when nothing can be paid: no wallet, an empty one, a silent node, a contract, a bad address', async () => {
  const w = world(); w.add(A(1), 30); w.add(A(7), 30); w.code.add(A(7)); await assert.rejects(w.p.convert(A(7)), (e) => e.status === 400); w.balance = 1n; await assert.rejects(w.p.convert(A(1)), (e) => e.status === 503); w.balance = parseEther('9'); w.down = true; await assert.rejects(w.p.convert(A(1)), (e) => e.status === 503); w.down = false;
  for (const bad of ['', '0x1', A(0), null, "' OR 1=1"]) assert.throws(() => w.p.convert(bad), (e) => e.status === 400); const off = world({ payer: null }); off.add(A(1), 30); assert.equal(off.p.of(A(1)).now, 0); assert.throws(() => off.p.convert(A(1)), (e) => e.status === 503); assert.equal(w.p.of(A(1)).have, 30); assert.equal((await w.p.convert(A(1))).points, 30);
});
test('one connection cannot take the pot of everybody; payments on their way are kept back from the balance; a paid solution is no point later', async () => {
  const w = world({ perDay: 1, perNet: 1.5, pot: 100 }); for (const n of [1, 2, 3]) w.add(A(n), 150); assert.equal((await w.p.convert(A(1), 'net')).points, 100); assert.equal((await w.p.convert(A(2), 'net')).points, 50); await assert.rejects(w.p.convert(A(3), 'net'), (e) => e.status === 429 && /your connection/.test(e.message)); assert.equal(w.p.of(A(3)).have, 150); assert.equal((await w.p.convert(A(3), 'other')).points, 100);
  w.t += 86400e3; for (const r of w.sent) w.mine(r); assert.equal((await w.p.convert(A(3), 'net')).points, 50);
  const v = world(); v.add(A(1), 100); v.add(A(2), 100); v.balance = parseEther('1.1'); await v.p.convert(A(1)); await assert.rejects(v.p.convert(A(2)), (e) => e.status === 503); assert.equal(v.p.of(A(2)).have, 100);
  v.p.paid(A(5), 10, D(7777)); assert.throws(() => v.make().add(A(5), D(7777)), (e) => e.status === 409);
});
test('the board: proven work of today and of all days, paid solutions and points together; a place for everybody', () => {
  const w = world(); w.p.paid(A(1), 100); w.p.paid(A(1), 100); w.p.add(A(2), D(1), 300); w.p.add(A(3), D(2), 200); assert.throws(() => w.p.add(A(3), D(2), 200)); w.p.add(A(4), D(3));
  const b = w.p.board('today', A(3)); assert.deepEqual(b.items.map((x) => [x.rank, x.solutions, x.hashes]), [[1, 1, 300], [2, 2, 200], [2, 1, 200]]); assert.deepEqual([b.miners, b.me.rank, b.me.hashes], [3, 2, 200]); assert.ok(b.items.every((x) => x.address.length === 11));
  w.t += 86400e3; assert.deepEqual(w.p.board('today', A(3)), { period: 'today', miners: 0, items: [], me: null }); w.p.paid(A(3), 500); w.t += 16e3; assert.equal(w.p.board('today', A(3)).me.rank, 1); assert.deepEqual([w.p.board('all', A(3)).me.hashes, w.p.board('all', A(3)).items[0].hashes, w.p.board('all', '0x1').me], [700, 700, null]);
  for (let i = 10; i < 80; i++) w.p.paid(A(i), i); w.t += 16e3; const all = w.p.board('all', A(10)); assert.equal(all.items.length, 50); assert.equal(all.miners, 73); assert.equal(all.me.rank, 73);
});
