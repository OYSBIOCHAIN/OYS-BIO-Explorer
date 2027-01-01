import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REWARD_CONTRACTS, paymentTo, splitOperations } from '../web/src/lib/monthly-payments.js';

const MINING = '0xc876f67a61ac710fa58d4223c5f0af50073e1ffd', STAKING = '0x636ff74208bc884cd4a26a9f0e9ce962c9ac42e0';
const pay = (target, value, readyAt, more = {}) => ({ id: `${target}${readyAt}`, calls: [{ target, value, data: '0x' }], delay: 90 * 86400, readyAt, status: 'queued', ...more });

test('the reward contracts are those of the registry', () => {
  for (const [id, net] of [[69797, 'mainnet'], [69798, 'testnet']]) {
    const file = new URL(`../../chain/${net}/contracts.json`, import.meta.url);
    if (!fs.existsSync(file)) continue;
    const src = JSON.parse(fs.readFileSync(file, 'utf8')).healthPool.sources, of = (k) => src.find((s) => s.key === k).address.toLowerCase();
    assert.deepEqual(REWARD_CONTRACTS[id], { [of('mining')]: 'Mining', [of('validatorStaking')]: 'Validator staking' });
  }
});
test('only a plain, long queued payment to a reward contract leaves the proposals', () => {
  assert.equal(paymentTo(pay(MINING, '5', 9), 69797), 'Mining');
  assert.equal(paymentTo(pay(`0x${MINING.slice(2).toUpperCase()}`, '5', 9), 69797), 'Mining');
  assert.equal(paymentTo(pay(`0x${'1'.repeat(40)}`, '5', 9), 69797), null, 'another address');
  assert.equal(paymentTo(pay(MINING, '5', 9), 69798), null, 'another network');
  assert.equal(paymentTo(pay(MINING, '0', 9), 69797), null, 'no coins');
  assert.equal(paymentTo(pay(MINING, '5', 9, { delay: 172800 }), 69797), null, 'the usual 48 hours');
  const p = pay(MINING, '5', 9); p.calls[0].data = '0x8456cb59'; assert.equal(paymentTo(p, 69797), null, 'a call');
  const two = pay(MINING, '5', 9); two.calls.push(two.calls[0]); assert.equal(paymentTo(two, 69797), null, 'two calls');
});
test('every operation is in exactly one list, payments by date, sums and next date per contract', () => {
  const ops = [pay(STAKING, '7', 30), pay(MINING, '5', 20), pay(MINING, '4', 10, { status: 'executed' }), pay(STAKING, '9', 5, { status: 'cancelled' }), { id: 'p', calls: [], delay: 172800, status: 'executed' }];
  const s = splitOperations(ops, 69797);
  assert.equal(s.proposals.length + s.payments.length, ops.length); assert.deepEqual(s.proposals.map((o) => o.id), ['p']);
  assert.deepEqual(s.payments.map((o) => o.readyAt), [5, 10, 20, 30]);
  const m = s.groups.find((x) => x.name === 'Mining'), v = s.groups.find((x) => x.name === 'Validator staking');
  assert.deepEqual([m.count, m.paid, m.total, m.next.readyAt], [2, 1, 9n, 20]); assert.deepEqual([v.count, v.paid, v.total, v.next.readyAt], [1, 0, 7n, 30]);
  assert.deepEqual(splitOperations(undefined, 69797), { proposals: [], payments: [], groups: [] });
});
