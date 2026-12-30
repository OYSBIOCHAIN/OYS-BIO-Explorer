// The part of every reward for GHAI: the four libraries of the server and the pages read the split from a contract that has a
// GHAI pool, and say nothing about a split for one that has none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { parseEther } from 'viem';
import { EARN, ME, MINING, OTHER, OYS, POOL, RELEASE, RESERVE, SHOP, STAKING, chain, cut, entry, mined } from './ghai-chain.mjs';
import { coins, rateNote, rateOf, rateSpan } from '../web/src/lib/ghai-core.js';
import { splitOf } from '../web/src/lib/ghai-client.js';

const require = createRequire(import.meta.url);
const { createStaking } = require('../lib/staking.js');
const { createEarn } = require('../lib/earn.js');
const { createMining } = require('../lib/mining.js');
const { createRelease } = require('../lib/release.js');
const { createGhai } = require('../lib/ghai.js');
const page = (f) => fs.readFileSync(new URL('../web/src/' + f, import.meta.url), 'utf8');

const base = (x) => ({
  NETWORK: 'testnet', network: { name: 'x', symbol: 'tOYS', chainId: 69789, testnet: true, blockPeriodSeconds: 3 }, ROOT: '/nowhere', rpc: x.rpc, rpcBatch: x.batch,
  systemContracts: () => ({ staking: { address: STAKING }, holderStaking: { address: EARN }, mining: { address: MINING, deployBlock: 100, boosterShop: { address: SHOP, paymentSymbol: 'tUSD', paymentDecimals: 6 } } }),
  envFor: () => '', httpError: (status, m) => Object.assign(new Error(m), { status }), getSigners: async () => null, rateLimit: () => {}, readJson: async (r) => r.body, clientIp: () => '127.0.0.1', log: () => {},
});
const release = (x) => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
  return createRelease({ ...base(x), db, pins: { 69789: { address: RELEASE, reserve: RESERVE, fromBlock: 859_000 } } });
};
const all = async (x) => {
  const s = createStaking(base(x)), e = createEarn(base(x)), m = createMining(base(x)), r = release(x);
  return { staking: await s.apiInfo(), operator: await s.apiOperator(ME), earn: await e.apiInfo(), earnAccount: await e.apiAccount(ME), mining: await m.apiInfo(), recent: await m.apiRecent(), miner: await m.apiAccount(ME), release: await release(x).apiInfo(), releaseAccount: await r.apiAccount(ME) };
};
const GHAI_KEYS = /"(ghai|split|toGhai|toAccount|toAccounts|rewardParts|claimedParts|earned|pays|next|freeUsed|rate|toGhaiBps|shareBps)":/;

test('a contract from before the split: not one word about GHAI in any answer', async () => {
  const x = chain({ split: false, rewards: 134n * OYS, pending: 80n * OYS, claimed: 20n * OYS });
  mined(x, 859_990, 1, ME, parseEther('0.1'));
  const a = await all(x);
  assert.doesNotMatch(JSON.stringify(a), GHAI_KEYS);
  assert.deepEqual(a.staking.params.terms, [{ term: 0, days: 182, aprBps: 1500 }, { term: 1, days: 365, aprBps: 1700 }, { term: 2, days: 1095, aprBps: 2000 }]);
  assert.equal(a.operator.pendingRewards, '80');
  assert.equal(a.earnAccount.positions[0].pending, '80');
  assert.equal(a.mining.pool.balance, '499866', 'the balance of the contract, as before');
  assert.equal(a.recent.items[0].reward, '0.098');
  assert.equal(a.mining.stats.paid24h, '0.1');
});

test('a contract with a GHAI pool: rates, rewards, totals and history in their parts, as the contract splits them', async () => {
  const x = chain({ rewards: 200n * OYS, pending: 80n * OYS, claimed: 20n * OYS });
  mined(x, 859_990, 1, ME, parseEther('0.1'));
  const a = await all(x);
  const totals = { pool: POOL, shareBps: 2500, rewards: '200', toAccounts: '150', toGhai: '50', sent: '50', waiting: '0' };
  for (const k of ['staking', 'earn']) assert.deepEqual(a[k].ghai, totals, k);
  assert.deepEqual(a.staking.params.terms.map((t) => t.split), [[1125, 375], [1275, 425], [1500, 500]].map(([toAccountBps, toGhaiBps]) => ({ toAccountBps, toGhaiBps })));
  assert.deepEqual(a.staking.params.terms.map((t) => t.aprBps), [1500, 1700, 2000], 'register still sends the whole rate');
  assert.deepEqual(a.earn.plans.map((p) => p.split.toAccountBps), [375, 450, 600, 750, 900]);
  assert.deepEqual(a.staking.validators[0].earned, { reward: '100', toAccount: '75', toGhai: '25' }, 'paid and not paid yet');
  assert.deepEqual([a.operator.rewards, a.operator.pays, a.operator.claimedParts], [{ reward: '80', toAccount: '60', toGhai: '20' }, { reward: '80', toAccount: '60', toGhai: '20' }, { reward: '20', toAccount: '15', toGhai: '5' }]);
  const p = a.earnAccount.positions[0];
  assert.deepEqual([p.rewards, p.pays, p.split, p.amount], [{ reward: '80', toAccount: '60', toGhai: '20' }, { reward: '80', toAccount: '60', toGhai: '20' }, { toAccountBps: 750, toGhaiBps: 250 }, '10000']);
  // mining: 0.1 whole, 0.075 for the miner before the relay fee of 2%, 2 a day free = 1.5
  assert.deepEqual(a.mining.ghai, { ...totals, perSolution: { reward: '0.1', toAccount: '0.075', toGhai: '0.025' }, freeDaily: { reward: '2', toAccount: '1.5', toGhai: '0.5' }, perDay: { reward: 3600, toAccount: 2700, toGhai: 900 } });
  assert.deepEqual(a.mining.work.split, a.mining.ghai.perSolution);
  assert.equal(a.mining.pool.balance, '499865', 'the reward pool of the contract, without coins that wait for GHAI');
  assert.equal(a.mining.stats.paid24h, '0.1', 'whole rewards');
  assert.deepEqual([a.recent.items[0].reward, a.recent.items[0].fee, a.recent.items[0].toGhai], ['0.0735', '0.0015', '0.025']);
  assert.deepEqual([a.miner.next, a.miner.freeUsed, a.miner.recent[0].toGhai], [{ reward: '0.1', toAccount: '0.075', toGhai: '0.025' }, { reward: '0.8', toAccount: '0.6', toGhai: '0.2' }, '0.025']);
  // the release contract: raw amounts, as everything in its answers
  assert.deepEqual(a.release.rate, { aprBps: 700, split: { toAccountBps: 525, toGhaiBps: 175 } });
  assert.equal(a.release.ghai.toGhai, (50n * OYS).toString());
  const r = a.releaseAccount.positions[0];
  assert.equal(r.rewardParts.toAccount, r.rewards, 'the owner of a position reads one figure, not two');
  assert.equal(BigInt(r.rewardParts.reward), BigInt(r.rewardParts.toAccount) + BigInt(r.rewardParts.toGhai));
});

test('staking that the address book calls closed is shown like a pause, whatever the contract says', async () => {
  const x = chain({}), b = base(x), at = async (closed) => (await createStaking({ ...b, systemContracts: () => ({ staking: { address: STAKING, ...(closed === null ? {} : { closed }) } }) }).apiInfo()).paused;
  assert.deepEqual([await at(null), await at(false), await at(true)], [false, false, true]);
});

test('a booster raises both parts; a miner with one has no free limit', async () => {
  const x = chain({ boost: 30000n });
  const a = await createMining(base(x)).apiAccount(ME);
  assert.deepEqual([a.next, a.freeUsed, a.freeLeftToday], [{ reward: '0.3', toAccount: '0.225', toGhai: '0.075' }, null, null]);
});

test('mining that has not started yet: the parts are known, one solution of an address is not', async () => {
  const x = chain({ started: false }), m = createMining(base(x));
  const i = await m.apiInfo();
  assert.deepEqual([i.notStarted, i.ghai.freeDaily.toAccount, i.ghai.perDay.toAccount], [true, '1.5', 2700]);
  assert.equal((await m.apiAccount(ME)).next, null);
});

test('zero reward: nothing is split, nothing is divided by zero, and a stranger has nothing', async () => {
  const x = chain(), a = await all(x), none = { reward: '0', toAccount: '0', toGhai: '0' };
  assert.deepEqual([a.staking.ghai.rewards, a.operator.rewards, a.operator.claimedParts, a.earnAccount.positions[0].rewards], ['0', none, none, none]);
  assert.deepEqual(a.recent.items, []);
  assert.doesNotMatch(JSON.stringify(a), /NaN|null,"toGhai"|Infinity/);
  assert.equal(splitOf({ logs: [] }, EARN), null);
  assert.equal(splitOf(null, EARN), null);
  assert.deepEqual((await createEarn(base(x)).apiAccount(OTHER)).positions, []);
});

test('the pool did not take the coins: the amount that waits is told, the person is paid in full', async () => {
  const x = chain({ rewards: 200n * OYS, waiting: 30n * OYS });
  mined(x, 859_991, 2, ME, parseEther('0.1'), { taken: false });
  const a = await all(x);
  for (const k of ['staking', 'earn', 'mining']) assert.deepEqual([a[k].ghai.toGhai, a[k].ghai.sent, a[k].ghai.waiting], ['50', '20', '30'], k);
  assert.equal(a.release.ghai.waiting, (30n * OYS).toString());
  assert.deepEqual([a.recent.items[0].reward, a.recent.items[0].toGhai], ['0.0735', '0.025']);
  const [toAccount, toGhai] = cut(80n * OYS);
  const logs = [entry(EARN, 9, 1, 0, 'RewardSplit', { account: ME, reward: 80n * OYS, toAccount, toGhai }), entry(EARN, 9, 1, 1, 'GhaiNotTaken', { owed: toGhai })];
  assert.deepEqual(splitOf({ logs }, EARN), { reward: '80', toAccount: '60', toGhai: '20', waits: true });
  assert.deepEqual(splitOf({ logs: logs.slice(0, 1) }, EARN.toUpperCase().replace('0X', '0x')), { reward: '80', toAccount: '60', toGhai: '20', waits: false });
  assert.equal(splitOf({ logs }, STAKING), null, 'the events of another contract are not a reward of this one');
});

test('a reward pool that is short: what a claim pays now is told apart from what is owed', async () => {
  const x = chain({ pending: 80n * OYS, pool: 8n * OYS }), a = await all(x);
  for (const p of [a.operator, a.earnAccount.positions[0]]) assert.deepEqual([p.rewards.toAccount, p.pays], ['60', { reward: '8', toAccount: '6', toGhai: '2' }]);
});

test('a node that does not answer is never read as "no part for GHAI"', async () => {
  const x = chain({ down: true }), g = createGhai({ rpc: x.rpc });
  await assert.rejects(g.share(EARN), /fetch failed/);
  x.down = false;
  assert.deepEqual(await g.share(EARN), { pool: POOL, shareBps: 2500 });
  const n = x.calls.length;
  await g.share(EARN);
  assert.equal(x.calls.length, n, 'and it is asked once');
  const old = chain({ split: false }), h = createGhai({ rpc: old.rpc });
  assert.equal(await h.share(EARN), null);
  assert.equal(await h.totals(EARN), null);
});

test('one reward and its part for GHAI belong together only inside one transaction', async () => {
  const x = chain();
  mined(x, 859_980, 1, ME, parseEther('0.1'));
  mined(x, 859_981, 2, OTHER, parseEther('0.3'), { boostBps: 30000n });
  x.logs.push(entry(MINING, 859_982, 3, x.logs.length, 'RewardSplit', { account: ME, reward: 4n * OYS, toAccount: 3n * OYS, toGhai: OYS })); // alone
  const { items } = await createMining(base(x)).apiRecent();
  assert.deepEqual(items.map((i) => [i.beneficiary, i.toGhai]), [[OTHER, '0.075'], [ME, '0.025']]);
});

test('the words: what the person gets first, the whole and the part of GHAI beside it', () => {
  const t = { aprBps: 1200, split: { toAccountBps: 900, toGhaiBps: 300 } };
  assert.deepEqual(rateOf(t), { you: 9, ghai: 3, total: 12 });
  assert.equal(rateNote(t), '12% in total, 3% goes to GHAI');
  assert.deepEqual([rateNote({ aprBps: 1200 }), rateOf({ aprBps: 1200 }).you, rateNote(null), rateOf(null).you], ['', 12, '', 0]);
  const list = [{ aprBps: 500, split: { toAccountBps: 375, toGhaiBps: 125 } }, t];
  assert.deepEqual([rateSpan(list), rateSpan(list, 'total'), rateSpan([t]), rateSpan([])], ['3.75–9', '5–12', '9', '']);
  assert.deepEqual([coins('0'), coins('0.075'), coins('1234.567'), coins('0.0000000001'), coins(undefined)], ['0', '0.075', '1,234.57', 'under 0.000001', '0']);
});

test('the pages never work out the part themselves, and link to GHAI', () => {
  for (const f of ['pages/Mining.vue', 'pages/Staking.vue', 'pages/Earn.vue', 'pages/Release.vue', 'components/RewardSplit.vue', 'lib/ghai-core.js', 'lib/ghai-client.js']) {
    const s = page(f).replace(/<template v-if="!ghai"> From the Network Launch, [^<]*<a [^>]*>GHAI<\/a>[^<]*<\/template>/, ''); // the plan, told only by a contract from before the split
    assert.doesNotMatch(s, /\b2500\b|\* ?0\.25|\* ?0\.75|\b25%/, `${f}: the share is read, not written`);
    assert.doesNotMatch(s, /charity|independent audit/i, f);
    if (/^pages/.test(f)) { assert.match(s, /<RewardSplit/, f); assert.match(s, /const ghai = computed\(/, f); assert.match(s, /programme of the OysBio Foundation/, f); }
  }
  const st = page('pages/Staking.vue');
  assert.doesNotMatch(st, /planned to go to/);
  assert.match(st, /<template v-if="!ghai"> From the Network Launch, 25% of every reward goes to.*?<\/template><template v-else>\{\{ ` \$\{ghai\.shareBps \/ 100\}` \}\}% of every reward goes to/, 'the rule before, the share of the contract after');
  assert.match(page('components/RewardSplit.vue'), /:href="GHAI_PAGE" target="_blank" rel="noopener"/, 'a miner that runs in this tab keeps running');
});

test('stake and register name the whole rate as the least they accept: the contract compares whole rates', () => {
  assert.match(page('pages/Earn.vue'), /functionName: 'stake', args: \[BigInt\(plan\.value\), BigInt\(chosen\.value\.aprBps\)\]/);
  assert.match(page('pages/Staking.vue'), /functionName: 'register', args: \[[^\]]*BigInt\(chosenTerm\.value \? chosenTerm\.value\.aprBps : 0\)\]/);
});
