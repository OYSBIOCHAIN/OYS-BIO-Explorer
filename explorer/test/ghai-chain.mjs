// A chain played in memory for the tests of the GHAI split: the four paying contracts answer eth_call through their real ABIs, with the
// functions of a contract before the split (old) or with it. A function a contract does not have reverts, as on a node.
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, parseEther } from 'viem';
import { GHAI_ABI } from '../web/src/lib/ghai-core.js';
import { STAKING_ABI } from '../web/src/lib/staking-core.js';
import { EARN_ABI } from '../web/src/lib/earn-core.js';
import { MINING_ABI, SHOP_ABI } from '../web/src/lib/mining-core.js';
import { RELEASE_ABI, RESERVE_ABI } from '../web/src/lib/release-core.js';

export const OYS = 10n ** 18n;
export const DAY = 86400;
export const A = (b) => '0x' + b.repeat(20);
export const [STAKING, EARN, MINING, RELEASE, RESERVE, USD, SHOP, POOL, ME, OTHER, RELAYER] = ['51', '52', '53', '54', '55', '56', '57', 'aa', 'e1', 'e2', 'e3'].map(A);
const NOW = Math.floor(Date.now() / 1000);

/** The two parts as OysBioGhaiShare works them out: a quarter, rounded down, to GHAI. */
export const cut = (v) => { const g = (BigInt(v) * 2500n) / 10000n; return [BigInt(v) - g, g]; };
const whole = (v) => [v, ...cut(v)];
/** The functions every contract with a split has. rewards: whole rewards paid so far; waiting: of the part for GHAI, not taken by its pool. */
const share = ({ rewards = 0n, waiting = 0n }) => ({
  ghaiPool: () => POOL, GHAI_SHARE_BPS: () => 2500n, splitReward: ([v]) => cut(v), rewardTotals: () => [rewards, ...cut(rewards), cut(rewards)[1] - waiting, waiting],
});

const validator = (o) => ({ status: 2, signer: A('d1'), registeredAt: BigInt(NOW - 40 * DAY), activeSince: BigInt(NOW - 39 * DAY), lastAccrual: BigInt(NOW - DAY), unlockAt: 0n, lockUntil: BigInt(NOW + 326 * DAY), term: 1, stake: 1_200_000n * OYS, owed: 0n, claimed: 0n, slashed: 0n, name: 'Clinic A', ...o });

/** x: { split (false: contracts from before), rewards, waiting, pool, pending, down } */
export function chain(x = {}) {
  const s = { split: true, rewards: 0n, waiting: 0n, pool: null, pending: 0n, claimed: 0n, plans: [[0, 500], [90, 600], [180, 800], [365, 1000], [730, 1200]], positions: null, head: 860_000, started: true, down: false, logs: [], calls: [], boost: 10000n, freeLeft: parseEther('1.2'), minedBy: 0n, solutions: 0n, ...x };
  const has = s.split ? share(s) : {}, pending = () => s.pending, only = (o) => (s.split ? o : {});
  const spots = s.positions || [{ plan: 3n, amount: 10_000n * OYS, aprBps: 1000n, start: BigInt(NOW - 40 * DAY), lockUntil: BigInt(NOW + 325 * DAY), lastAccrual: BigInt(NOW - 60), owed: 0n, closed: false }];
  const fns = {
    [STAKING]: {
      ...has, ...only({ rewardsOf: () => whole(pending()) }),
      terms: () => [[182n, 365n, 1095n].map((d) => d * 86400n), [1500n, 1700n, 2000n]], minStake: () => 1_000_000n * OYS, maxValidators: () => 10n, unbondingPeriod: () => 21n * 86400n, rewardPool: () => s.pool ?? 8_000_000n * OYS,
      obligations: () => [pending(), 170_000n * OYS], totalLocked: () => 1_200_000n * OYS, totalRewardsPaid: () => s.rewards, paused: () => false, operators: () => [ME], registrar: () => OTHER, rewardCap: () => 1_000_000n * OYS, maxYearlyRewards: () => 2_000_000n * OYS,
      validator: ([o]) => (o.toLowerCase() === ME ? [validator({ claimed: s.claimed }), pending()] : [validator({ status: 0, stake: 0n, name: '', signer: A('00') }), 0n]),
    },
    [EARN]: {
      ...has, ...only({ rewardsOf: ([, i]) => (i === 0n ? whole(pending()) : whole(0n)) }),
      plans: () => s.plans.map(([d, a]) => ({ lockSeconds: BigInt(d * DAY), aprBps: BigInt(a), open: true })), minStake: () => 100n * OYS, maxTotalStaked: () => 8_000_000n * OYS, totalStaked: () => 412_500n * OYS, totalOwed: () => 2_000n * OYS, totalPaid: () => s.rewards,
      rewardPool: () => s.pool ?? 1_000_000n * OYS, paused: () => false, rewardsEnd: () => 0n, maxYearlyRewards: () => 960_000n * OYS, admin: () => OTHER, guardian: () => OTHER,
      positionsOf: ([a]) => (a.toLowerCase() === ME ? [spots, spots.map((_, i) => (i === 0 ? pending() : 0n))] : [[], []]),
    },
    [MINING]: {
      ...has, ...only({ rewardPool: () => s.pool ?? 499_865n * OYS, rewardFor: () => { if (!s.started) throw new Error('execution reverted: NotStarted'); return whole((parseEther('0.1') * s.boost) / 10000n); } }),
      startBlock: () => (s.started ? 100_000n : 990_000n), epochBlocks: () => 100n, targetPerEpoch: () => 125n, maxPerEpoch: () => 250n, durationEpochs: () => 9_000_000n, endBlock: () => 900_100_000n, baseReward: () => parseEther('0.1'), maxRelayFeeBps: () => 1000n, maxBoostBps: () => 30000n, scheduledTotal: () => 112_500_000n * OYS, freeDailyCap: () => 2n * OYS,
      work: () => [7600n, '0x' + 'cc'.repeat(32), (1n << 256n) / 40_000_000n, 410_000n, parseEther('0.1'), 859_990n], paused: () => false, totalPaid: () => s.rewards, totalSolutions: () => 1235n,
      minedBy: () => s.minedBy, solutionsBy: () => s.solutions, boosts: () => [Number(s.boost), s.boost > 10000n ? BigInt(s.head + 400_000) : 0n], freeLeftToday: () => (s.boost > 10000n ? 2n ** 256n - 1n : s.freeLeft),
    },
    [SHOP]: { tiers: () => [[100, 11000], [300, 12500], [1000, 15000], [3000, 20000], [10000, 30000]].map(([p, b]) => ({ price: BigInt(p) * 1_000_000n, boostBps: b, durationBlocks: 864_000n, active: true })), paused: () => false, paymentToken: () => USD },
    [RELEASE]: {
      ...has, ...only({ allRewardsOf: () => whole((s.pending * 4n) / 3n), APR_BPS: () => 700n }),
      reserve: () => RESERVE, usd: () => USD, listingAt: () => BigInt(NOW - 40 * DAY), day: () => BigInt(DAY), today: () => 40n, paused: () => false, brokenSince: () => 0n, room: () => 50_000n * OYS, outside: () => 1000n * OYS, waiting: () => 0n, rewardPool: () => s.pool ?? 90_000n * OYS, loaded: () => true,
      positionsOf: ([a]) => (a.toLowerCase() === ME ? [3n] : []), owed: () => 0n, position: () => ({ owner: ME, kind: 0, initialBps: 2000, parts: 533, startDay: 0, balance: 30_000n * OYS, granted: 30_000n * OYS, queued: 0n, earned: 0n, index: 0n }),
      releasedOf: () => 7_801n * OYS, pendingRewards: pending, availableOf: () => 7_801n * OYS + pending(), head: () => 0n, queueLength: () => 0n, queueSlice: () => [], requestAt: () => ({ position: 0n, amount: 0n, ask: 0n }),
    },
    [RESERVE]: { capacity: () => 60_000n * OYS },
    [USD]: { balanceOf: () => 36_000_000_000n, symbol: () => 'tUSDC' },
  };
  const abi = { [STAKING]: STAKING_ABI, [EARN]: EARN_ABI, [MINING]: MINING_ABI, [SHOP]: SHOP_ABI, [RELEASE]: RELEASE_ABI, [RESERVE]: RESERVE_ABI, [USD]: erc20Abi };
  const block = (n) => ({ number: '0x' + Number(n).toString(16), timestamp: '0x' + (NOW - (s.head - Number(n)) * 3).toString(16) });
  s.rpc = async (m, [q] = []) => {
    if (s.down) throw new Error('fetch failed');
    s.calls.push(m);
    if (m === 'eth_blockNumber') return '0x' + s.head.toString(16);
    if (m === 'eth_getBalance') return '0x' + (499_866n * OYS).toString(16);
    if (m === 'eth_getBlockByNumber') return block(q === 'latest' ? s.head : q);
    if (m === 'eth_getLogs') return s.logs.filter((l) => l.address === q.address && Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock) && [].concat(q.topics[0]).includes(l.topics[0]));
    const to = q.to.toLowerCase(), known = [...abi[to], ...GHAI_ABI];
    let call;
    try { call = decodeFunctionData({ abi: known, data: q.data }); } catch { throw new Error('execution reverted'); }
    const f = fns[to][call.functionName];
    if (!f) throw new Error('execution reverted');
    return encodeFunctionResult({ abi: known, functionName: call.functionName, result: f(call.args || []) });
  };
  s.batch = (calls, tolerant) => Promise.all(calls.map(([m, p]) => s.rpc(m, p).catch((e) => { if (tolerant && !s.down) return null; throw e; })));
  s.log = (address, blockNumber, tx, eventName, args) => s.logs.push(entry(address, blockNumber, tx, s.logs.length, eventName, args, abi[address]));
  s.fns = fns;
  return s;
}

/** One log entry of a contract, written with the ABI. */
export function entry(address, blockNumber, tx, logIndex, eventName, args, abi = []) {
  const e = [...abi, ...GHAI_ABI].find((y) => y.type === 'event' && y.name === eventName), rest = e.inputs.filter((y) => !y.indexed);
  return { address, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x' + logIndex.toString(16), transactionHash: '0x' + String(tx).padStart(64, '0'), topics: encodeEventTopics({ abi: [e], eventName, args }), data: encodeAbiParameters(rest, rest.map((y) => args[y.name])) };
}
/** A paid solution as mining 1.3.0 logs it: RewardSplit, Mined (after the relay fee), and what became of the part for GHAI. */
export function mined(s, blockNumber, tx, who, reward, { split = s.split, fee = 200n, taken = true, boostBps = 10000n } = {}) {
  const [mine, ghai] = split ? cut(reward) : [reward, 0n], f = (mine * fee) / 10000n;
  if (split) s.log(MINING, blockNumber, tx, 'RewardSplit', { account: who, reward, toAccount: mine, toGhai: ghai });
  s.log(MINING, blockNumber, tx, 'Mined', { epoch: 7600n, beneficiary: who, feeRecipient: RELAYER, reward: mine - f, fee: f, digest: '0x' + '11'.repeat(32), target: (1n << 256n) / 40_000_000n, boostBps });
  if (split) s.log(MINING, blockNumber, tx, taken ? 'GhaiPaid' : 'GhaiNotTaken', taken ? { amount: ghai } : { owed: ghai });
}
