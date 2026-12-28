'use strict';
// Reads how a paying contract splits its rewards with the GHAI pool (contracts/src/OysBioGhaiShare.sol), for mining, validator
// staking, Stake & earn and the release contract. Contracts from before 28 December 2026 have no ghaiPool(): share() is null for
// them and nothing else is asked. The parts always come from the contract itself.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, formatEther } = require('viem');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'ghai-core.js')).href;
const KEEP = 500; // splits kept in memory: the same rates and amounts are asked for again and again, and the answer never changes

function createGhai({ rpc }) {
  let core = null;
  const K = async () => core || (core = await import(CORE));
  const shares = new Map(); // contract -> { pool, shareBps } or null; both are fixed when a contract is made
  const splits = new Map();

  async function call(to, functionName, args = [], block = 'latest') {
    const { GHAI_ABI: abi } = await K();
    const data = await rpc('eth_call', [{ to, data: encodeFunctionData({ abi, functionName, args }) }, block]);
    return data === '0x' ? null : decodeFunctionResult({ abi, functionName, data });
  }

  /** { pool, shareBps }, or null for a contract without a split. Only a clear refusal of the contract means null: a node that does not answer throws. */
  async function share(address, block = 'latest') {
    if (shares.has(address)) return shares.get(address);
    let pool;
    try {
      pool = await call(address, 'ghaiPool', [], block);
    } catch (e) {
      if (!/revert/i.test(e.message || '')) throw e;
      shares.set(address, null);
      return null;
    }
    if (pool == null) return null; // no code there (yet): asked again the next time
    const got = { pool: pool.toLowerCase(), shareBps: Number(await call(address, 'GHAI_SHARE_BPS', [], block)) };
    shares.set(address, got);
    return got;
  }

  /** The contract's own split of `amount`: [amount, toAccount, toGhai]. */
  async function split(address, amount, block = 'latest') {
    const key = `${address}|${amount}`;
    let got = splits.get(key);
    if (!got) {
      const r = await call(address, 'splitReward', [BigInt(amount)], block);
      if (r == null) throw new Error('the split of a reward cannot be read');
      got = [BigInt(amount), r[0], r[1]];
      if (splits.size >= KEEP) splits.delete(splits.keys().next().value);
      splits.set(key, got);
    }
    return got;
  }

  /** Yearly rates split by the contract: Map of bps -> { toAccountBps, toGhaiBps }. */
  async function rates(address, list, block = 'latest') {
    const all = [...new Set(list.map(Number))];
    const got = await Promise.all(all.map((bps) => split(address, bps, block)));
    return new Map(all.map((bps, i) => [bps, { toAccountBps: Number(got[i][1]), toGhaiBps: Number(got[i][2]) }]));
  }

  /** The totals of the contract with its pool, for the answer of the API. text: how an amount is written. */
  async function totals(address, { block = 'latest', text = formatEther } = {}) {
    const s = await share(address, block);
    const r = s && (await call(address, 'rewardTotals', [], block));
    if (s && r == null) throw new Error('the totals of the rewards cannot be read');
    return s ? { ...s, rewards: text(r[0]), toAccounts: text(r[1]), toGhai: text(r[2]), sent: text(r[3]), waiting: text(r[4]) } : null;
  }

  return { share, split, rates, totals };
}

/** [whole, toAccount, toGhai] as the API names them. */
const parts = ([reward, toAccount, toGhai], text = formatEther) => ({ reward: text(reward), toAccount: text(toAccount), toGhai: text(toGhai) });

module.exports = { createGhai, parts };
