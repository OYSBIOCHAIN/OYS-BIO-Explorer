'use strict';
const fs = require('fs');
const path = require('path');
const { encodeFunctionData, decodeFunctionResult, parseAbi } = require('viem');

const ABI = parseAbi(['function releaseTimes() view returns (uint256[])', 'function rewardPool() view returns (uint256)']);
const RELEASE_TIMES = encodeFunctionData({ abi: ABI, functionName: 'releaseTimes' });
const REWARD_POOL = encodeFunctionData({ abi: ABI, functionName: 'rewardPool' });
const MONTHS = 48;

function unlockedShare(schedule, m) {
  if (!schedule) return 1;
  const part = (v) => Math.min(1, Math.max(0, v));
  // fixed days after the listing (the airdrop, season by season), months of 30 days
  if (schedule.payments) return schedule.payments.reduce((n, [day, oys]) => n + (!day || day < m * 30 ? oys : 0), 0) / schedule.total;
  // coins paid out early that go back in before the listing: from their day in daily parts, the rest in its months
  if (schedule.back) {
    const [from, to] = schedule.months, b = schedule.back;
    return ((schedule.total - b.oys) * part((m - from + 1) / (to - from + 1)) + b.oys * part((m * 30 - b.startDay) / b.parts)) / schedule.total;
  }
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
// an allocation, in whole coins, that its owner has already: it counts as released from the start, unless the plan says that it goes
// back in before the listing (plan.back). plan.payments: [day after the listing, whole coins] for an allocation paid on fixed days.
const planOf = (a, supply) => {
  if (!a.plan) return null;
  const p = a.plan, paidOut = p.paidOut || 0, total = (supply * a.percent) / 100;
  if (p.payments) return { months: [1, Math.floor(p.payments.at(-1)[0] / 30) + 1], atLaunchPercent: (p.payments[0][0] === 0 ? p.payments[0][1] * 100 : 0) / total, offsetDays: 0, daily: false, dailyPercent: null, rule: null, payments: p.payments, total };
  if (p.back) return { months: p.months, atLaunchPercent: 0, offsetDays: 0, daily: true, dailyPercent: null, rule: null, paidOut, back: p.back, total };
  return { months: p.months || null, atLaunchPercent: (p.atLaunchPercent || 0) + (paidOut * 10000) / (supply * a.percent), offsetDays: 0, daily: !!p.daily, dailyPercent: p.dailyPercent || null, rule: p.rule || null, ...(paidOut ? { paidOut } : {}) };
};

// The contracts that hold the coins of the buyers until their day and the coins bound to a price. They take over from the vesting
// contracts, whose balances are 0 then, and count as locked as soon as the address book names them.
const LOCKS = ['OysBioRelease', 'OysBioPriceReserve'];
// The contracts that pay rewards: what they hold for rewards is nobody's until it is earned. Stakes in them stay with their owners.
const POOLS = ['OysBioMining', 'OysBioValidatorStaking', 'OysBioHolderStaking'];
const bookOf = (network) => path.join(__dirname, '..', '..', 'chain', network.testnet ? 'testnet' : 'mainnet', 'contracts.json');
function contractsIn(book, names) {
  const list = (book && book.contracts) || {};
  return names.filter((name) => list[name] && !list[name].retired).map((name) => {
    if (!/^0x[0-9a-f]{40}$/i.test(String(list[name].address))) throw new Error(`${name} has no address in the address book`);
    return { name, address: list[name].address.toLowerCase() };
  });
}

function createSupply({ rpcBatch, network, totalSupplyWei, burnedWei, contracts }) {
  let seen = null;
  // read again when the file changed; a file that cannot be read keeps the last answer, and without one nothing is shown. A copy of
  // the explorer without an address book has none of these contracts
  const read = (book) => ({ locks: contractsIn(book, LOCKS), pools: contractsIn(book, POOLS) });
  function book() {
    if (contracts) return read({ contracts });
    try {
      const file = bookOf(network), at = fs.statSync(file).mtimeMs;
      if (!seen || seen.at !== at) seen = { at, ...read(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))) };
    } catch (e) {
      if (!seen && e.code === 'ENOENT') return { locks: [], pools: [] };
      if (!seen) throw Object.assign(new Error('The address book could not be read just now. Try again in a minute.'), { status: 503 });
    }
    return seen;
  }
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
    const known = book();
    const other = (x) => !rows.some((r) => r.holders.some((h) => h.address === x.address));
    const extra = known.locks.filter(other);
    const rewards = known.pools.filter(other);
    for (const x of extra) {
      x.i = calls.length;
      calls.push(['eth_getBalance', [x.address, 'latest']]);
    }
    for (const x of rewards) {
      x.i = calls.length;
      calls.push(['eth_call', [{ to: x.address, data: REWARD_POOL }, 'latest']]);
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
    const later = extra.map((x) => {
      if (!/^0x[0-9a-f]+$/i.test(String(res[x.i]))) throw Object.assign(new Error('The balances could not be read just now. Try again in a minute.'), { status: 503 });
      const balance = BigInt(res[x.i]);
      locked += balance;
      return { name: x.name, address: x.address, balance: balance.toString() };
    });
    const rewardPools = rewards.map((x) => {
      // '0x': no contract there yet
      if (!/^0x[0-9a-f]*$/i.test(String(res[x.i]))) throw Object.assign(new Error('The balances could not be read just now. Try again in a minute.'), { status: 503 });
      const balance = res[x.i] === '0x' ? 0n : BigInt(res[x.i]);
      company += balance;
      return { name: x.name, address: x.address, balance: balance.toString() };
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
      ...(later.length ? { lockContracts: later } : {}),
      ...(rewardPools.length ? { rewardPools } : {}),
      allocations: list,
      schedule: curve ? { source: onChain && !planned ? 'chain' : 'plan', notice: planned ? network.allocationsNotice || null : null, launchDate, monthsSinceLaunch, curve } : null,
    };
  }

  return { apiSupply };
}

module.exports = { createSupply, unlockedShare };
