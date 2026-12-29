'use strict';
const { encodeFunctionData, decodeFunctionResult, parseAbi } = require('viem');

const ABI = parseAbi(['function releaseTimes() view returns (uint256[])']);
const RELEASE_TIMES = encodeFunctionData({ abi: ABI, functionName: 'releaseTimes' });
const MONTHS = 48;

function unlockedShare(schedule, m) {
  if (!schedule) return 1;
  const atLaunch = (schedule.atLaunchPercent || 0) / 100;
  if (!schedule.months) return atLaunch || 1;
  const [first, last] = schedule.months;
  const n = last - first + 1;
  // a fixed share of the allocation a day (the two sales: 0.15%), months of 30 days
  if (schedule.dailyPercent) return Math.min(1, atLaunch + (schedule.dailyPercent * 30 * Math.min(Math.max(m - first + 1, 0), n)) / 100);
  return atLaunch + (1 - atLaunch) * (Math.min(Math.max(m - first + 1, 0), n) / n);
}

// "plan" in network.json is the release plan that replaces the dates of the genesis
// vesting contracts before the listing. While it is set, the page shows the plan, says so, and leaves out the release counts of
// the contracts it replaces. The liquidity bound to a price (plan.rule) has no date and is never counted. "paidOut" is the part of
// an allocation, in whole coins, that its owner has already: it counts as released from the start.
const planOf = (a, supply) => {
  if (!a.plan) return null;
  const p = a.plan, paidOut = p.paidOut || 0;
  return { months: p.months || null, atLaunchPercent: (p.atLaunchPercent || 0) + (paidOut * 10000) / (supply * a.percent), offsetDays: 0, daily: !!p.daily, dailyPercent: p.dailyPercent || null, rule: p.rule || null, ...(paidOut ? { paidOut } : {}) };
};

function createSupply({ rpcBatch, network, totalSupplyWei, burnedWei }) {
  const allocations = network.allocations || [];
  const plannedWei = BigInt(network.totalSupply) * 10n ** 18n;

  function holdersOf(a) {
    const out = [];
    const add = (address, kind) => {
      if (address && !out.some((h) => h.address === address.toLowerCase())) out.push({ address: address.toLowerCase(), kind });
    };
    if (a.claim && a.claim.address) add(a.claim.address, 'claim');
    if (a.vesting && a.vesting.address) add(a.vesting.address, 'vesting');
    if (a.timelock && a.timelock.address) add(a.timelock.address, 'timelock');
    if (a.safe) add(a.safe, 'safe');
    if (a.address) add(a.address, a.vesting || a.claim || a.timelock || a.safe ? 'safe' : 'address');
    return out;
  }

  async function apiSupply() {
    const rows = allocations.map((a) => ({ a, holders: holdersOf(a) }));
    const calls = [];
    for (const r of rows) {
      for (const h of r.holders) {
        h.i = calls.length;
        calls.push(['eth_getBalance', [h.address, 'latest']]);
        if (h.kind === 'vesting' || h.kind === 'claim') {
          h.t = calls.length;
          calls.push(['eth_call', [{ to: h.address, data: RELEASE_TIMES }, 'latest']]);
        }
      }
    }
    const res = calls.length ? await rpcBatch(calls, true) : [];
    const now = Math.floor(Date.now() / 1000);
    let locked = 0n;
    let company = 0n;
    let onChain = false;
    const list = rows.map(({ a, holders }) => {
      let lockedHere = 0n;
      let companyHere = 0n;
      let releases = null;
      const hs = holders.map((h) => {
        // a balance that could not be read is not 0: its coins would be shown as circulating
        if (!/^0x[0-9a-f]+$/i.test(String(res[h.i]))) throw Object.assign(new Error('The balances could not be read just now. Try again in a minute.'), { status: 503 });
        const balance = BigInt(res[h.i]);
        if (h.kind === 'vesting' || h.kind === 'claim') {
          lockedHere += balance;
          const raw = h.t != null ? res[h.t] : null;
          if (raw && raw !== '0x') {
            try {
              const times = decodeFunctionResult({ abi: ABI, functionName: 'releaseTimes', data: raw }).map(Number);
              if (times.length) {
                onChain = true;
                const done = times.filter((t) => t <= now).length;
                releases = { done, total: times.length, next: done < times.length ? new Date(times[done] * 1000).toISOString() : null, last: new Date(times.at(-1) * 1000).toISOString() };
              }
            } catch {
            }
          }
        } else companyHere += balance;
        return { address: h.address, kind: h.kind, balance: balance.toString() };
      });
      locked += lockedHere;
      company += companyHere;
      const plan = planOf(a, network.totalSupply);
      if (plan) releases = null;
      const schedule = plan || (a.vesting && a.vesting.months ? { months: a.vesting.months, atLaunchPercent: a.vesting.atLaunchPercent || 0, offsetDays: a.vesting.offsetDays || 0 }
        : a.schedule || null);
      return {
        key: a.key, label: a.label, percent: a.percent,
        amount: ((plannedWei * BigInt(a.percent)) / 100n).toString(),
        holders: hs, locked: lockedHere.toString(), company: companyHere.toString(), releases, schedule,
      };
    });
    const burned = BigInt(Math.floor(Number(burnedWei() || 0)));
    const circulating = totalSupplyWei - burned - locked - company;
    const scheduled = list.some((x) => x.schedule);
    const planned = allocations.some((a) => a.plan);
    const curve = scheduled
      ? Array.from({ length: MONTHS + 1 }, (_, m) => ({ month: m, percent: list.reduce((s, x) => s + x.percent * unlockedShare(x.schedule, m), 0) }))
      : null;
    const launchDate = network.launchDate || null;
    const monthsSinceLaunch = launchDate ? Math.max(0, (Date.now() - Date.parse(launchDate)) / (30.44 * 86400000)) : null;
    return {
      symbol: network.symbol,
      totalSupply: totalSupplyWei.toString(),
      plannedSupply: plannedWei.toString(),
      buckets: { circulating: circulating.toString(), locked: locked.toString(), company: company.toString(), burned: burned.toString() },
      allocations: list,
      schedule: curve ? { source: onChain && !planned ? 'chain' : 'plan', notice: planned ? network.allocationsNotice || null : null, launchDate, monthsSinceLaunch, curve } : null,
    };
  }

  return { apiSupply };
}

module.exports = { createSupply, unlockedShare };
