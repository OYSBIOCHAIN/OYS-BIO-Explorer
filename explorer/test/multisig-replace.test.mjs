// The owner change of a Safe from one link (?replace=<old>-<new>,…): the right previous owner for every step, and nothing else gets through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, getAddress } from 'viem';
import { replacements, SAFE_ABI } from '../web/src/lib/multisig-core.js';

const A = (c) => getAddress('0x' + c.repeat(40)), safe = A('9'), owners = [A('1'), A('2'), A('3'), A('4')], SENTINEL = '0x0000000000000000000000000000000000000001';
const read = (x) => { const d = decodeFunctionData({ abi: SAFE_ABI, data: x.tx.data }); return [d.functionName, ...d.args.map(getAddress)]; };

test('two owners: the later one of the list goes first, each call names its previous owner, nonces follow', () => {
  const r = replacements({ safe, owners, query: `${A('1')}-${A('5')},${A('2')}-${A('6')}`, nonce: 7 });
  assert.deepEqual(r.map(read), [['swapOwner', A('1'), A('2'), A('6')], ['swapOwner', getAddress(SENTINEL), A('1'), A('5')]]);
  assert.deepEqual(r.map((x) => Number(x.tx.nonce)), [7, 8]);
  for (const x of r) { assert.equal(getAddress(x.tx.to), safe); assert.equal(BigInt(x.tx.value), 0n); assert.equal(Number(x.tx.operation), 0, 'a plain call, never a delegatecall'); }
});
test('neighbours: the second call names the new neighbour when the first one already changed', () => {
  const r = replacements({ safe, owners, query: `${A('3')}-${A('5')},${A('4')}-${A('6')}`, nonce: 0 });
  assert.deepEqual(r.map(read), [['swapOwner', A('3'), A('4'), A('6')], ['swapOwner', A('2'), A('3'), A('5')]]);
});
test('a part that is done is left out; everything unclear is refused', () => {
  const go = (query) => () => replacements({ safe, owners, query, nonce: 0 });
  assert.equal(go(`${A('7')}-${A('5')},${A('2')}-${A('6')}`)().length, 1);
  assert.equal(go('')().length, 0);
  for (const q of [`${A('1')}-${A('2')}`, `${A('1')}-${A('5')},${A('2')}-${A('5')}`, `${A('1')}-${safe}`, `${A('1')}-${SENTINEL}`, `${A('1')}-0x${'0'.repeat(40)}`, `${A('1')}`, `${A('1')}-0x12`, `${A('1')}-${A('5')}-${A('6')}`]) assert.throws(go(q), Error, q);
});
