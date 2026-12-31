import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { createSupply } = createRequire(import.meta.url)('../lib/supply.js');
const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const network = { symbol: 'OYS', totalSupply: 100, allocations: [{ key: 'a', label: 'A', percent: 60, address: A(1) }, { key: 'b', label: 'B', percent: 40, address: A(2) }] };
const make = (second) => createSupply({ rpcBatch: async () => ['0x' + (60n * 10n ** 18n).toString(16), second], network, totalSupplyWei: 100n * 10n ** 18n, burnedWei: () => 0, contracts: {} });

test('a balance that could not be read is an error, not 0 (its coins would move into "circulating")', async () => {
  assert.equal((await make('0x' + (40n * 10n ** 18n).toString(16)).apiSupply()).buckets.circulating, '0');
  assert.equal((await make('0x0').apiSupply()).buckets.circulating, String(40n * 10n ** 18n));
  await assert.rejects(make(null).apiSupply(), (e) => e.status === 503);
});
