'use strict';
// Holder staking (OysBioHolderStaking) for the explorer: plans with their rate and lock, totals, the
// reward pool and how long it lasts, and the positions of one wallet with the rewards earned so far.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, formatEther } = require('viem');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'earn-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const YEAR = 365 * 86400;

function createEarn({ NETWORK, network, rpc, systemContracts, envFor, httpError }) {
  const mode = String(envFor('EARN', NETWORK) || '').toLowerCase();
  const enabled = mode !== 'off' && (network.testnet || mode === 'on');
  let core = null;
  const K = async () => core || (core = await import(CORE));
  let cache = null;
  let computing = null;

  function config() {
    if (!enabled) return null;
    const reg = systemContracts();
    const s = reg && reg.holderStaking;
    if (!s || !RE_ADDR.test(s.address || '')) return null;
    return { address: s.address.toLowerCase(), registry: s };
  }
  async function call(to, fn, args = []) {
    const { EARN_ABI } = await K();
    const data = encodeFunctionData({ abi: EARN_ABI, functionName: fn, args });
    return decodeFunctionResult({ abi: EARN_ABI, functionName: fn, data: await rpc('eth_call', [{ to, data }, 'latest']) });
  }

  async function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, reason: enabled ? 'Staking is not deployed on this network yet.' : 'Staking is not open on this network yet.' };
    if (cache && Date.now() - cache.at < 5000) return cache.body;
    // one computation at a time, shared by everyone who asks meanwhile (continuous audit 22 Dec 2026, M8)
    return computing || (computing = compute(c).finally(() => { computing = null; }));
  }
  async function compute(c) {
    const S = (fn, args) => call(c.address, fn, args);
    const [plans, minStake, cap, staked, owed, paid, pool, paused, end, maxYearly, admin, guardian] = await Promise.all([
      S('plans'), S('minStake'), S('maxTotalStaked'), S('totalStaked'), S('totalOwed'), S('totalPaid'), S('rewardPool'), S('paused'), S('rewardsEnd'), S('maxYearlyRewards'), S('admin'), S('guardian'),
    ]);
    const body = {
      enabled: true, address: c.address, symbol: network.symbol, paused, rewardsEnd: Number(end) || null,
      plans: plans.map((p, i) => ({ id: i, lockDays: Number(p.lockSeconds) / 86400, aprBps: Number(p.aprBps), open: p.open })),
      minStake: formatEther(minStake), cap: formatEther(cap), totalStaked: formatEther(staked), totalOwed: formatEther(owed), totalPaid: formatEther(paid),
      rewardPool: formatEther(pool), maxYearlyRewards: formatEther(maxYearly), admin: admin.toLowerCase(), guardian: guardian.toLowerCase(),
      // Years the pool lasts at the highest open rate on what is staked now.
      poolYears: (() => {
        const top = Math.max(0, ...plans.filter((p) => p.open).map((p) => Number(p.aprBps)));
        const perYear = (Number(formatEther(staked)) * top) / 10000;
        return perYear > 0 ? Math.max(0, Number(formatEther(pool)) - Number(formatEther(owed))) / perYear : null;
      })(),
      note: c.registry.note || '',
    };
    cache = { at: Date.now(), body };
    return body;
  }

  async function apiAccount(addr) {
    if (!RE_ADDR.test(addr)) throw httpError(400, 'Bad address.');
    const c = config();
    if (!c) return { enabled: false, positions: [] };
    // lower case: the check above accepts any letter case, the encoder rejects a mixed-case address
    // with a wrong checksum (that answered 502 "Internal error"; continuous audit 25 Dec 2026, M3)
    const [list, pending] = await call(c.address, 'positionsOf', [addr.toLowerCase()]);
    const now = Math.floor(Date.now() / 1000);
    return {
      enabled: true, account: addr.toLowerCase(),
      positions: list.map((p, i) => ({
        id: i, plan: Number(p.plan), amount: formatEther(p.amount), aprBps: Number(p.aprBps), start: Number(p.start), lockUntil: Number(p.lockUntil),
        unlocked: Number(p.lockUntil) <= now, closed: p.closed, owed: formatEther(p.owed), pending: formatEther(pending[i]),
        perSecond: (Number(formatEther(p.amount)) * Number(p.aprBps)) / 10000 / YEAR,
      })).filter((p) => !p.closed || Number(p.pending) > 0),
    };
  }

  return { apiInfo, apiAccount, enabled };
}

module.exports = { createEarn };
