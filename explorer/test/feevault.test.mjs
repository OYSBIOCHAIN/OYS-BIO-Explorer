import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { feeVaultOf, paysVault, burnedWei } = require('../lib/feevault.js');
const testnet = require('../../chain/testnet/network.json');
const mainnet = require('../../chain/mainnet/network.json');

test('network.json: both networks have their fee vault', () => {
  assert.deepEqual(feeVaultOf(testnet), { block: 289000, address: '0xe6063c83766d29dc35956c3389674b00a92c64ea' });
  assert.deepEqual(feeVaultOf(mainnet), { block: 184000, address: '0x842f1b0b10b44e374d8a80dd9fac17542908794c' });
});

test('burned before the fee vault block, nothing from it on', () => {
  const fv = { block: 100, address: '0x' + '1'.repeat(40) };
  assert.equal(burnedWei(fv, 99, 21000n, 7n), 147000n);
  assert.equal(burnedWei(fv, 100, 21000n, 7n), 0n);
  assert.equal(burnedWei(null, 100, 21000n, 7n), 147000n);
  assert.equal(burnedWei(fv, 100, null, 7n), null);
  assert.equal(paysVault(fv, 99), false);
  assert.equal(paysVault(fv, 100), true);
  assert.equal(paysVault(fv, null), false);
  assert.equal(paysVault(null, 1e9), false);
});

test('a broken feeVault entry stops the explorer instead of guessing', () => {
  for (const bad of [{ block: -1, address: '0x' + '1'.repeat(40) }, { block: 5, address: '0x12' }, { block: 5, address: '0x' + '0'.repeat(40) }, { block: 'x', address: '0x' + '1'.repeat(40) }]) {
    assert.throws(() => feeVaultOf({ feeVault: bad }));
  }
});
