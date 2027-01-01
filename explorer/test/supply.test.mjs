import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeAbiParameters, parseEther } from 'viem';

const require = createRequire(import.meta.url);
const { createSupply, unlockedShare } = require('../lib/supply.js');
const mainnet = require('../../chain/mainnet/network.json');

const A = (n) => '0x' + n.toString(16).padStart(40, '0');

// 8.92% is released at the listing (8.5% to sellers and the pool, 0.12% into the mining pool, 0.3% for the first season of the airdrop), the sale is out after month 18,
// and 7.5% of the supply (liquidity) is bound to a price, not to a date.
test('release plan from network.json: 8.92% at the listing, sale out by month 18, 92.5% by month 48', async () => {
  const s = createSupply({ rpcBatch: async (calls) => calls.map(() => '0x0'), network: { ...mainnet, allocations: mainnet.allocations.map(({ address, ...a }) => a) }, totalSupplyWei: parseEther('100000000'), burnedWei: () => 0 });
  const r = await s.apiSupply();
  const c = r.schedule.curve;
  assert.equal(r.schedule.source, 'plan');
  assert.equal(Math.round(c[0].percent * 100) / 100, 8.92);
  const by = (k) => r.allocations.find((a) => a.key === k);
  assert.equal(unlockedShare(by('private').schedule, 18), 1, 'private out at month 18');
  assert.equal(unlockedShare(by('public').schedule, 0), 0.2);
  for (const k of ['ecosystem', 'treasury', 'staking', 'team', 'advisors']) assert.equal(unlockedShare(by(k).schedule, 18), 0, `${k} waits for the sale`);
  assert.equal(by('team').schedule.paidOut, 1000000);
  // the 1,000,000 of the team that were paid out early go back in: nothing until both sales are out, then daily over a year
  assert.deepEqual([0, 18, 21].map((m) => Math.round(unlockedShare(by('team').schedule, m) * 8e6)), [0, 0, Math.round((90 / 365) * 1e6)]);
  assert.equal(by('team').schedule.atLaunchPercent, 0);
  // the airdrop, season by season, as in chain/mainnet/airdrop.json when that file is there
  const paid = [0, 3, 4, 7, 12, 13, 18, 19, 22, 25, 27, 28, 48].map((m) => Math.round(unlockedShare(by('airdrop').schedule, m) * 3e6));
  assert.deepEqual(paid, [300000, 300000, 500000, 750000, 750000, 1000000, 1000000, 1500000, 2000000, 2500000, 2500000, 3000000, 3000000]);
  assert.deepEqual(by('airdrop').schedule.months, [1, 28]);
  // no more leaves before the sale is out than goes back in
  assert.ok(paid[6] <= by('team').schedule.back.oys);
  assert.equal(unlockedShare(by('team').schedule, 48), 1);
  assert.equal(unlockedShare(by('liquidity').schedule, 48), 0.25, 'the rest of the liquidity has a price, not a date');
  assert.ok(c[47].percent < 92.5 && Math.abs(c[48].percent - 92.5) < 1e-9, '92.5% by month 48');
  assert.equal(r.allocations.reduce((s2, a) => s2 + a.percent, 0), 100);
  assert.ok(r.schedule.notice && r.schedule.notice.includes('release contract'), 'the page says that the plan is not on chain yet');
  assert.equal(r.allocations.reduce((s2, a) => s2 + BigInt(a.amount), 0n), parseEther('100000000'), 'amounts add up to the planned supply');
  assert.equal(unlockedShare({ months: [4, 15] }, 3), 0, 'cliff');
  assert.equal(unlockedShare({ months: [4, 15] }, 4), 1 / 12);
  assert.equal(unlockedShare({ months: [1, 6], atLaunchPercent: 25 }, 0), 0.25);
  assert.equal(unlockedShare({ atLaunchPercent: 100 }, 0), 1);
});

test('a plan replaces the dates of the genesis contracts on the page, never their balances', async () => {
  const now = Math.floor(Date.now() / 1000);
  const network = { symbol: 'OYS', totalSupply: 1000, allocationsNotice: 'planned', allocations: [
    { key: 'private', label: 'Private', percent: 100, address: A(1), vesting: { address: A(1), months: [7, 30] }, plan: { atLaunchPercent: 20, months: [1, 18], daily: true } },
  ] };
  const rpcBatch = async (calls) => calls.map(([m]) => (m === 'eth_getBalance' ? '0x' + parseEther('1000').toString(16) : encodeAbiParameters([{ type: 'uint256[]' }], [[BigInt(now - 5), BigInt(now + 5)]])));
  const r = await createSupply({ rpcBatch, network, totalSupplyWei: parseEther('1000'), burnedWei: () => 0 }).apiSupply();
  assert.equal(r.schedule.source, 'plan');
  assert.equal(r.schedule.notice, 'planned');
  assert.equal(r.allocations[0].releases, null);
  assert.deepEqual(r.allocations[0].schedule, { months: [1, 18], atLaunchPercent: 20, offsetDays: 0, daily: true, dailyPercent: null, rule: null });
  assert.equal(BigInt(r.buckets.locked), parseEther('1000'));
});

test('a fixed daily share: 0.15% a day is 4.5% a month, everything in month 18', async () => {
  const s = { months: [1, 18], atLaunchPercent: 20, dailyPercent: 0.15 };
  const at = (m) => Math.round(unlockedShare(s, m) * 1e6) / 1e6;
  assert.deepEqual([0, 1, 2, 10, 17, 18, 48].map(at), [0.2, 0.245, 0.29, 0.65, 0.965, 1, 1]);
  const fs = await import('node:fs');
  const net = JSON.parse(fs.readFileSync(new URL('../../chain/mainnet/network.json', import.meta.url), 'utf8'));
  for (const k of ['private', 'public']) assert.equal(net.allocations.find((a) => a.key === k).plan.dailyPercent, 0.15);
  assert.equal(net.allocations.reduce((x, a) => x + a.percent, 0), 100);
  assert.ok(net.allocations.every((a) => Number.isInteger(a.percent)), 'whole percentages');
});

// 1,000 coins: 940 in the genesis contract, 10 in the Safe, 50 outside; then the release contract and the price reserve take over
test('the release contract and the price reserve count as locked as soon as the address book names them', async () => {
  const network = { symbol: 'OYS', totalSupply: 1000, allocations: [{ key: 'private', label: 'Private', percent: 100, address: A(1), safe: A(2), vesting: { address: A(1), months: [1, 4] } }] };
  const bal = { [A(1)]: parseEther('940'), [A(2)]: parseEther('10') };
  let asked = 0;
  const rpcBatch = async (calls) => { asked = calls.length; return calls.map(([m, p]) => (m !== 'eth_getBalance' ? encodeAbiParameters([{ type: 'uint256[]' }], [[9999999999n]]) : p[0] in bal ? (bal[p[0]] === null ? null : '0x' + bal[p[0]].toString(16)) : '0x0')); };
  const ask = async (contracts) => { const r = await createSupply({ rpcBatch, network, totalSupplyWei: parseEther('1000'), burnedWei: () => 0, contracts }).apiSupply(); return { r, b: ['locked', 'company', 'circulating'].map((k) => Number(BigInt(r.buckets[k]) / 10n ** 18n)) }; };
  const today = await ask({ WOYS: { address: A(9) } });
  assert.deepEqual([today.b, asked, 'lockContracts' in today.r], [[940, 10, 50], 3, false], 'without entries nothing more is asked or shown');
  Object.assign(bal, { [A(1)]: 0n, [A(7)]: parseEther('840'), [A(8)]: parseEther('100') });
  const book = { OysBioRelease: { address: A(7).toUpperCase().replace('0X', '0x') }, OysBioPriceReserve: { address: A(8) } };
  const then = await ask(book);
  assert.deepEqual(then.b, [940, 10, 50], 'nothing becomes circulating because the coins moved');
  assert.deepEqual(then.r.lockContracts.map((x) => x.name), ['OysBioRelease', 'OysBioPriceReserve']);
  assert.deepEqual((await ask({ ...book, OysBioRelease: { address: A(7), retired: true } })).b, [100, 10, 890], 'a retired contract is no lock');
  assert.deepEqual((await ask({ OysBioRelease: { address: A(1) } })).b, [0, 10, 990], 'a contract that is an allocation already is counted once');
  bal[A(8)] = null;
  await assert.rejects(ask(book), (e) => e.status === 503, 'a balance that cannot be read is no 0');
  await assert.rejects(ask({ OysBioRelease: { address: '' } }), /no address/);
});

test('an address book that names one of the two gives its address', () => {
  for (const n of ['mainnet', 'testnet']) for (const k of ['OysBioRelease', 'OysBioPriceReserve']) {
    const c = require(`../../chain/${n}/contracts.json`).contracts[k];
    assert.ok(!c || /^0x[0-9a-f]{40}$/.test(c.address), `${n} ${k}`);
  }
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
  const s = createSupply({ rpcBatch, network, totalSupplyWei: parseEther('1000'), burnedWei: () => Number(parseEther('5')), contracts: {} });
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
