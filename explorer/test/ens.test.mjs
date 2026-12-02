// explorer/lib/ens.js against a stand-in for the Ethereum client: names of addresses in batches, names that are not in
// ENS normal form left out, caching, the limit for all visitors together, resolving names, and what looks like a name.
//   node --test explorer/test/ens.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createEns } = require('../lib/ens.js');
const A = (n) => '0x' + String(n).padStart(40, '0');

function fake() {
  const calls = { name: 0, addr: 0 };
  const names = { [A(1)]: 'alice.eth', [A(2)]: 'Bob.eth', [A(3)]: 'аpple.eth' }; // Bob is not normalised, аpple has a Cyrillic а
  return {
    calls,
    client: {
      getEnsName: async ({ address }) => { calls.name++; return names[address] || null; },
      getEnsAddress: async ({ name }) => { calls.addr++; return name === 'alice.eth' ? '0x' + '1'.padStart(40, '0').toUpperCase().replace('0X', '0x') : name === 'zero.eth' ? '0x' + '0'.repeat(40) : null; },
    },
  };
}

test('ens: names of addresses, only in ENS normal form, cached', async () => {
  const f = fake();
  let t = 1000;
  const E = createEns({ client: f.client, now: () => t });
  const r = await E.apiNames(new URLSearchParams(`addresses=${A(1)},${A(2)},${A(3)},${A(4)}`));
  assert.deepEqual(r.names, { [A(1)]: 'alice.eth', [A(2)]: null, [A(3)]: null, [A(4)]: null });
  assert.equal(f.calls.name, 4);
  await E.apiNames(new URLSearchParams(`addresses=${A(1)},${A(4)}`));
  assert.equal(f.calls.name, 4, 'a name and a "no name" are both kept');
  t += 7 * 3600 * 1000;
  await E.apiNames(new URLSearchParams(`addresses=${A(1)},${A(4)}`));
  assert.equal(f.calls.name, 5, 'after six hours "no name" is asked again, a name is kept a day');
  assert.deepEqual((await E.apiNames(new URLSearchParams(''))).names, {});
  await assert.rejects(E.apiNames(new URLSearchParams('addresses=0x12')), /0x addresses/);
  await assert.rejects(E.apiNames(new URLSearchParams(`addresses=${Array.from({ length: 51 }, (_, i) => A(i + 10)).join(',')}`)), /at most 50/);
});

test('ens: resolving names, a zero address is no address, bad names refused', async () => {
  const f = fake();
  const E = createEns({ client: f.client });
  assert.deepEqual(await E.apiResolve(new URLSearchParams('name=Alice.ETH')), { name: 'alice.eth', address: A(1) });
  await assert.rejects(E.apiResolve(new URLSearchParams('name=zero.eth')), (e) => e.status === 404);
  await assert.rejects(E.apiResolve(new URLSearchParams('name=nobody.eth')), (e) => e.status === 404);
  await assert.rejects(E.apiResolve(new URLSearchParams('name=no dot')), (e) => e.status === 400);
  await assert.rejects(E.apiResolve(new URLSearchParams('name=')), (e) => e.status === 400);
  await E.apiResolve(new URLSearchParams('name=alice.eth'));
  assert.equal(f.calls.addr, 3, 'alice.eth was kept: Alice.ETH, zero.eth and nobody.eth asked once each');
  for (const [q, want] of [['vitalik.eth', true], ['my.domain.eth', true], ['0x1234', false], ['USDC', false], ['123', false], ['a.b', false]]) assert.equal(E.looksLikeName(q), want, q);
});

test('ens: lookups for all visitors together are limited per minute', async () => {
  let n = 0;
  const E = createEns({ client: { getEnsName: async () => { n++; return null; }, getEnsAddress: async () => null }, now: () => 5000 });
  for (let i = 0; i < 13; i++) await E.apiNames(new URLSearchParams(`addresses=${Array.from({ length: 50 }, (_, k) => A(i * 50 + k + 1)).join(',')}`));
  assert.equal(n, 600, 'at most 600 fresh lookups a minute; the rest answer "no name" for now');
});
