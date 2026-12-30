'use strict';
// Validator staking (OysBioValidatorStaking) for the explorer: parameters, reward pool and its
// coverage, every registered validator with its status and rewards, and whether its signing key is
// really in the Clique signer set (the contract cannot see that; the explorer checks it).
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { encodeFunctionData, decodeFunctionResult, formatEther, getAddress } = require('viem');
const { createGhai, parts } = require('./ghai.js');

const CORE = pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'lib', 'staking-core.js')).href;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;

function createStaking({ NETWORK, network, rpc, systemContracts, envFor, httpError, getSigners, log }) {
  const mode = String(envFor('STAKING', NETWORK) || '').toLowerCase();
  const enabled = mode !== 'off' && (network.testnet || mode === 'on');
  const offReason = () => (enabled ? 'Validator staking is not deployed on this network yet.' : network.testnet ? 'Validator staking is switched off on this server.' : 'Validator staking runs on the testnet only for now.');
  let core = null;
  const K = async () => core || (core = await import(CORE));
  const G = createGhai({ rpc }); // a part of every reward for GHAI, from contract version 1.5.0 on
  let cache = null;
  let computing = null;

  function config() {
    if (!enabled) return null;
    const reg = systemContracts();
    const s = reg && reg.staking;
    if (!s || !RE_ADDR.test(s.address || '')) return null;
    return { address: s.address.toLowerCase(), registry: s };
  }

  async function call(to, abi, functionName, args = []) {
    const data = encodeFunctionData({ abi, functionName, args });
    return decodeFunctionResult({ abi, functionName, data: await rpc('eth_call', [{ to, data }, 'latest']) });
  }

  function shape(STATUS, operator, v, pending, signers, terms) {
    const signer = v.signer.toLowerCase();
    const t = terms ? terms[v.term] : null;
    return {
      term: Number(v.term), termDays: t ? t.days : null, aprBps: t ? t.aprBps : null, ...(t && t.split && { split: t.split }), lockUntil: Number(v.lockUntil) || null,
      operator: operator.toLowerCase(), signer, name: v.name, status: STATUS[v.status] || 'Unknown',
      stake: formatEther(v.stake), pendingRewards: formatEther(pending), claimed: formatEther(v.claimed), slashed: formatEther(v.slashed),
      registeredAt: Number(v.registeredAt), activeSince: Number(v.activeSince) || null, unlockAt: Number(v.unlockAt) || null,
      inSignerSet: signers ? signers.includes(signer) : null,
    };
  }

  async function apiInfo() {
    const c = config();
    if (!c) return { enabled: false, reason: offReason() };
    if (cache && Date.now() - cache.at < 5000) return cache.body;
    // one computation at a time, shared by everyone who asks meanwhile
    return computing || (computing = compute(c).finally(() => { computing = null; }));
  }
  // the rates are whole rates; with a GHAI pool each also carries its two parts, as the contract splits it
  async function termsOf(c, durations, aprs) {
    const rate = (await G.share(c.address)) && (await G.rates(c.address, aprs));
    return durations.map((d, i) => ({ term: i, days: Number(d) / 86400, aprBps: Number(aprs[i]), ...(rate && { split: rate.get(Number(aprs[i])) }) }));
  }
  async function compute(c) {
    const { STAKING_ABI, STATUS } = await K();
    const S = (fn, args) => call(c.address, STAKING_ABI, fn, args);
    const [[durations, aprs], minStake, maxValidators, unbonding, pool, [owedNow, perYear], totalLocked, paid, paused, ops, signers, registrar, rewardCap, maxYearly] = await Promise.all([
      S('terms'), S('minStake'), S('maxValidators'), S('unbondingPeriod'), S('rewardPool'), S('obligations').catch(() => [null, null]), S('totalLocked'), S('totalRewardsPaid'),
      S('paused'), S('operators'), getSigners(), S('registrar'), S('rewardCap'), S('maxYearlyRewards'),
    ]);
    const terms = await termsOf(c, durations, aprs);
    const ghai = await G.totals(c.address);
    // Anyone with a bond can register many addresses one after another: the page reads the active validators and the newest
    // registrations only, and obligations() may run out of gas.
    const MAX_LIST = 300;
    const pick = ops.length > MAX_LIST ? [...new Set([...(await S('activeValidators')), ...ops.slice(-MAX_LIST)])] : ops;
    const list = await Promise.all(pick.map(async (o) => {
      const [v, pending] = await S('validator', [o]);
      // earned: what the validator got and will get, and the part of GHAI beside it
      return { ...shape(STATUS, o, v, pending, signers, terms), ...(ghai && { earned: parts(await G.split(c.address, v.claimed + pending)) }) };
    }));
    const order = { Active: 0, Jailed: 1, Pending: 2, Exiting: 3, Rejected: 4, Withdrawn: 5 };
    list.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || Number(b.stake) - Number(a.stake));
    const perYearN = perYear != null ? Number(formatEther(perYear)) : list.filter((x) => x.status === 'Active').reduce((t, x) => t + (Math.min(Number(x.stake), Number(formatEther(rewardCap))) * (x.aprBps || 0)) / 10000, 0);
    const poolN = Number(formatEther(pool));
    const owedN = owedNow != null ? Number(formatEther(owedNow)) : list.reduce((t, x) => t + Number(x.pendingRewards), 0);
    const body = {
      enabled: true, address: c.address, symbol: network.symbol,
      // `closed` in the address book: not opened yet. The page shows it like a pause and takes no registration.
      paused: paused || c.registry.closed === true,
      params: { terms, aprBps: Math.max(...terms.map((t) => t.aprBps)), minStake: formatEther(minStake), maxValidators: Number(maxValidators), unbondingDays: Number(unbonding) / 86400, registrar: registrar.toLowerCase(), rewardCap: formatEther(rewardCap), maxYearlyRewards: formatEther(maxYearly) },
      pool: { balance: formatEther(pool), owedNow: owedNow != null ? formatEther(owedNow) : String(owedN), perYear: perYear != null ? formatEther(perYear) : String(perYearN), coverageYears: perYearN > 0 ? Math.max(0, poolN - owedN) / perYearN : null },
      totals: { staked: formatEther(totalLocked), rewardsPaid: formatEther(paid), active: list.filter((x) => x.status === 'Active' || x.status === 'Jailed').length, pending: list.filter((x) => x.status === 'Pending').length },
      validators: list,
      signerSetChecked: !!signers,
      ...(ghai && { ghai }),
    };
    cache = { at: Date.now(), body };
    return body;
  }

  async function apiOperator(addr) {
    const c = config();
    if (!c) throw httpError(404, offReason());
    if (!RE_ADDR.test(addr || '')) throw httpError(400, 'Bad address');
    const { STAKING_ABI, STATUS } = await K();
    const [[v, pending], [durations, aprs]] = await Promise.all([call(c.address, STAKING_ABI, 'validator', [getAddress(addr)]), call(c.address, STAKING_ABI, 'terms')]);
    const terms = await termsOf(c, durations, aprs);
    const body = { ...shape(STATUS, addr, v, pending, await getSigners(), terms), terms };
    if (!(await G.share(c.address))) return body;
    // rewards: not paid yet. pays: what a claim pays now, less than that only when the reward pool is short. claimedParts: paid so far
    const [rewards, pool, claimed] = await Promise.all([call(c.address, STAKING_ABI, 'rewardsOf', [getAddress(addr)]), call(c.address, STAKING_ABI, 'rewardPool'), G.split(c.address, v.claimed)]);
    return { ...body, rewards: parts(rewards), pays: parts(rewards[0] > pool ? await G.split(c.address, pool) : rewards), claimedParts: parts(claimed) };
  }

  function metrics() {
    // /metrics refreshes the overview in the background (at most once a minute), so the OysbioStakingSignerMismatch rule has data
    // even when nobody opens the staking page; this scrape still reports the last reading
    if (config() && (!cache || Date.now() - cache.at > 60000)) apiInfo().catch((e) => log(`Staking: refresh for metrics failed: ${e.message}`));
    if (!cache) return null;
    const b = cache.body;
    const mismatch = b.validators.filter((v) => b.signerSetChecked && ((v.status === 'Active' && !v.inSignerSet) || ((v.status === 'Exiting' || v.status === 'Withdrawn') && v.inSignerSet))).length;
    return {
      active: b.totals.active, pending: b.totals.pending, staked: Number(b.totals.staked), pool: Number(b.pool.balance),
      coverageYears: b.pool.coverageYears, signerMismatch: mismatch,
    };
  }

  return { enabled, apiInfo, apiOperator, metrics, log };
}

module.exports = { createStaking };
