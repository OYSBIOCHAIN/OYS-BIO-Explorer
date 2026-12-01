import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeAbiParameters, parseEther } from 'viem';

const require = createRequire(import.meta.url);
const { createSupply, unlockedShare } = require('../lib/supply.js');
const mainnet = require('../../chain/mainnet/network.json');

const A = (n) => '0x' + n.toString(16).padStart(40, '0');

// Genesis v2 (26 November 2026): the anti-dump plan unlocks 5.28% at launch and half by month 20.
test('planned curve from network.json: 5.28% at launch, half by month 20, all by month 48', async () => {
  const s = createSupply({ rpcBatch: async (calls) => calls.map(() => '0x0'), network: { ...mainnet, allocations: mainnet.allocations.map(({ address, ...a }) => a) }, totalSupplyWei: parseEther('100000000'), burnedWei: () => 0 });
  const r = await s.apiSupply();
  const c = r.schedule.curve;
  assert.equal(r.schedule.source, 'plan');
  assert.equal(Math.round(c[0].percent * 100) / 100, 5.28);
  assert.ok(c[19].percent < 50 && c[20].percent >= 50, 'half by month 20');
  assert.ok(c[47].percent < 100 && Math.abs(c[48].percent - 100) < 1e-9, 'all by month 48');
  assert.equal(r.allocations.reduce((s2, a) => s2 + BigInt(a.amount), 0n), parseEther('100000000'), 'amounts add up to the planned supply');
  assert.equal(unlockedShare({ months: [4, 15] }, 3), 0, 'cliff');
  assert.equal(unlockedShare({ months: [4, 15] }, 4), 1 / 12);
  assert.equal(unlockedShare({ months: [1, 6], atLaunchPercent: 25 }, 0), 0.25);
  assert.equal(unlockedShare({ atLaunchPercent: 100 }, 0), 1);
});

test('live buckets: vesting and claim balances are locked, Safes and timelocks are company-held, the rest circulates', async () => {
  const now = Math.floor(Date.now() / 1000);
  const times = [now - 2 * 86400, now - 86400, now + 86400, now + 2 * 86400];
  const network = {
    symbol: 'OYS', totalSupply: 1000,
    allocations: [
      { key: 'team', label: 'Team', percent: 50, address: A(1), safe: A(2), vesting: { address: A(1), months: [1, 4], atLaunchPercent: 0 } },
      { key: 'private', label: 'Private', percent: 30, address: A(3), safe: A(4), vesting: { address: A(3), months: [1, 4] }, claim: { address: A(3) } },
      { key: 'treasury', label: 'Treasury', percent: 20, address: A(5), safe: A(6), timelock: { address: A(5) } },
    ],
  };
  const bal = { [A(1)]: parseEther('400'), [A(2)]: parseEther('100'), [A(3)]: parseEther('250'), [A(4)]: 0n, [A(5)]: parseEther('150'), [A(6)]: parseEther('10') };
  const rpcBatch = async (calls) => calls.map(([m, p]) => {
    if (m === 'eth_getBalance') return '0x' + (bal[p[0]] || 0n).toString(16);
    return encodeAbiParameters([{ type: 'uint256[]' }], [times.map(BigInt)]);
  });
  const s = createSupply({ rpcBatch, network, totalSupplyWei: parseEther('1000'), burnedWei: () => Number(parseEther('5')) });
  const r = await s.apiSupply();
  assert.equal(r.schedule.source, 'chain');
  assert.equal(BigInt(r.buckets.locked), parseEther('650'), 'vesting 400 + claim 250');
  assert.equal(BigInt(r.buckets.company), parseEther('260'), 'Safe 100 + timelock 150 + Safe 10');
  assert.equal(BigInt(r.buckets.burned), parseEther('5'));
  assert.equal(BigInt(r.buckets.circulating), parseEther('85'), '1000 - 5 - 650 - 260');
  const team = r.allocations.find((a) => a.key === 'team');
  assert.deepEqual([team.releases.done, team.releases.total], [2, 4]);
  assert.equal(team.releases.next, new Date(times[2] * 1000).toISOString());
  assert.equal(r.allocations.find((a) => a.key === 'private').holders[0].kind, 'claim');
});
