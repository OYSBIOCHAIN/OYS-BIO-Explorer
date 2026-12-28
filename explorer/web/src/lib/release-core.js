// The release contract (contracts/src/OysBioRelease.sol) and its price reserve, as the explorer server (lib/release.js), the
// page "Token release" (pages/Release.vue) and the tests use them: which contracts, their ABI, and the contract's own sums.

import { RELEASE } from './release-config.js';
export { RELEASE };

// generated from the compiled contracts (only what is used here)
// the first two: version 1.4.0, in which a part of every reward goes to the GHAI pool (ghai-core.js)
export const RELEASE_ABI = [{"inputs":[{"name":"id","type":"uint256"}],"name":"allRewardsOf","outputs":[{"name":"reward","type":"uint256"},{"name":"toOwner","type":"uint256"},{"name":"toGhai","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"APR_BPS","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"AlreadyOpen","type":"error"},{"inputs":[{"name":"ask","type":"uint256"},{"name":"min","type":"uint256"}],"name":"AskTooLow","type":"error"},{"inputs":[{"name":"what","type":"string"}],"name":"BadConfig","type":"error"},{"inputs":[{"name":"bought","type":"uint256"},{"name":"min","type":"uint256"}],"name":"BoughtTooLittle","type":"error"},{"inputs":[],"name":"EnforcedPause","type":"error"},{"inputs":[{"name":"outside","type":"uint256"},{"name":"capacity","type":"uint256"}],"name":"GateClosed","type":"error"},{"inputs":[],"name":"MoreGasNeeded","type":"error"},{"inputs":[{"name":"caller","type":"address"}],"name":"NotAdmin","type":"error"},{"inputs":[{"name":"wanted","type":"uint256"},{"name":"available","type":"uint256"}],"name":"NotAvailable","type":"error"},{"inputs":[{"name":"caller","type":"address"}],"name":"NotGuardian","type":"error"},{"inputs":[],"name":"NotOpen","type":"error"},{"inputs":[{"name":"caller","type":"address"}],"name":"NotOwner","type":"error"},{"inputs":[],"name":"NotThePlan","type":"error"},{"inputs":[],"name":"OnlyAllocations","type":"error"},{"inputs":[],"name":"ReentrancyGuardReentrantCall","type":"error"},{"inputs":[{"name":"amount","type":"uint256"},{"name":"min","type":"uint256"}],"name":"RequestTooSmall","type":"error"},{"inputs":[{"name":"token","type":"address"}],"name":"SafeERC20FailedOperation","type":"error"},{"inputs":[{"name":"amount","type":"uint256"},{"name":"min","type":"uint256"}],"name":"StakeTooSmall","type":"error"},{"inputs":[],"name":"TransferFailed","type":"error"},{"inputs":[{"name":"from","type":"uint256"},{"name":"loaded","type":"uint256"}],"name":"WrongPlace","type":"error"},{"inputs":[],"name":"ZeroAddress","type":"error"},{"inputs":[],"name":"ZeroAmount","type":"error"},{"inputs":[{"indexed":true,"name":"request","type":"uint256"},{"name":"ask","type":"uint256"}],"name":"AskChanged","type":"event"},{"inputs":[{"indexed":true,"name":"request","type":"uint256"},{"name":"amount","type":"uint256"}],"name":"ExitCancelled","type":"event"},{"inputs":[{"indexed":true,"name":"request","type":"uint256"},{"indexed":true,"name":"position","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"ask","type":"uint256"}],"name":"ExitRequested","type":"event"},{"inputs":[{"indexed":true,"name":"request","type":"uint256"},{"indexed":true,"name":"position","type":"uint256"},{"indexed":true,"name":"owner","type":"address"},{"name":"amount","type":"uint256"},{"name":"delivered","type":"bool"}],"name":"Exited","type":"event"},{"inputs":[{"indexed":true,"name":"request","type":"uint256"},{"indexed":true,"name":"seller","type":"address"},{"indexed":true,"name":"buyer","type":"address"},{"name":"amount","type":"uint256"},{"name":"usdPaid","type":"uint256"}],"name":"QueueBought","type":"event"},{"inputs":[{"name":"id","type":"uint256"}],"name":"availableOf","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"brokenSince","outputs":[{"name":"","type":"uint64"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"request","type":"uint256"}],"name":"cancelExit","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"day","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"","type":"uint256"}],"name":"head","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"listingAt","outputs":[{"name":"","type":"uint64"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"loaded","outputs":[{"name":"","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"outside","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"","type":"address"}],"name":"owed","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"paused","outputs":[{"name":"","type":"bool"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"id","type":"uint256"}],"name":"pendingRewards","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"id","type":"uint256"}],"name":"position","outputs":[{"components":[{"name":"owner","type":"address"},{"name":"kind","type":"uint8"},{"name":"initialBps","type":"uint16"},{"name":"parts","type":"uint16"},{"name":"startDay","type":"uint32"},{"name":"balance","type":"uint128"},{"name":"granted","type":"uint128"},{"name":"queued","type":"uint128"},{"name":"earned","type":"uint128"},{"name":"index","type":"uint256"}],"name":"","type":"tuple"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"account","type":"address"}],"name":"positionsOf","outputs":[{"name":"","type":"uint256[]"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"maxSteps","type":"uint256"}],"name":"process","outputs":[{"name":"released","type":"uint256"}],"stateMutability":"nonpayable","type":"function"},{"inputs":[{"name":"q","type":"uint256"}],"name":"queueLength","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"q","type":"uint256"},{"name":"from","type":"uint256"},{"name":"max","type":"uint256"}],"name":"queueSlice","outputs":[{"name":"ids","type":"uint256[]"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"id","type":"uint256"}],"name":"releasedOf","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"id","type":"uint256"}],"name":"requestAt","outputs":[{"components":[{"name":"position","type":"uint256"},{"name":"amount","type":"uint128"},{"name":"ask","type":"uint128"}],"name":"","type":"tuple"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"requestCount","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"id","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"ask","type":"uint256"}],"name":"requestExit","outputs":[{"name":"request","type":"uint256"}],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"reserve","outputs":[{"name":"","type":"address"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"rewardPool","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"room","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"request","type":"uint256"},{"name":"ask","type":"uint256"}],"name":"setAsk","outputs":[],"stateMutability":"nonpayable","type":"function"},{"inputs":[],"name":"today","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[],"name":"usd","outputs":[{"name":"","type":"address"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"","type":"uint256"}],"name":"waiting","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"to","type":"address"}],"name":"withdrawOwed","outputs":[],"stateMutability":"nonpayable","type":"function"}];
export const RESERVE_ABI = [{"inputs":[],"name":"BadDecimals","type":"error"},{"inputs":[],"name":"BadPair","type":"error"},{"inputs":[{"name":"needed","type":"uint256"},{"name":"available","type":"uint256"}],"name":"NotEnoughDollars","type":"error"},{"inputs":[{"name":"wanted","type":"uint256"},{"name":"available","type":"uint256"}],"name":"NotEnoughStock","type":"error"},{"inputs":[{"name":"caller","type":"address"}],"name":"NotGuardian","type":"error"},{"inputs":[{"name":"wanted","type":"uint256"},{"name":"left","type":"uint256"}],"name":"NotToday","type":"error"},{"inputs":[{"name":"usdAmount","type":"uint256"},{"name":"limit","type":"uint256"}],"name":"PriceLimit","type":"error"},{"inputs":[],"name":"ReentrancyGuardReentrantCall","type":"error"},{"inputs":[{"name":"token","type":"address"}],"name":"SafeERC20FailedOperation","type":"error"},{"inputs":[],"name":"TooExpensive","type":"error"},{"inputs":[],"name":"TransferFailed","type":"error"},{"inputs":[],"name":"UnexpectedTransfer","type":"error"},{"inputs":[],"name":"ZeroAddress","type":"error"},{"inputs":[],"name":"ZeroAmount","type":"error"},{"inputs":[{"indexed":true,"name":"seller","type":"address"},{"name":"oys","type":"uint256"},{"name":"usdPaid","type":"uint256"}],"name":"Bought","type":"event"},{"inputs":[],"name":"capacity","outputs":[{"name":"","type":"uint256"}],"stateMutability":"view","type":"function"},{"inputs":[{"name":"minUsd","type":"uint256"}],"name":"sell","outputs":[{"name":"usdOut","type":"uint256"}],"stateMutability":"payable","type":"function"},{"inputs":[],"name":"usd","outputs":[{"name":"","type":"address"}],"stateMutability":"view","type":"function"}];

export const KIND = ['sale', 'stake', 'allocation']; // Kind.Sale, Kind.Open, Kind.Other
export const MAX = 2n ** 256n - 1n;
export const MIN_REQUEST = 10n * 10n ** 18n;
export const MIN_ASK = 600000n; // dollars with 6 decimals for one OYS
export const FLOOR_PRICE = 500000n; // what the reserve pays for one OYS (OysBioPriceReserve.FLOOR_PRICE)
export const BROKEN_DOLLAR_DELAY = 30 * 86400;
/** Gas limits: enough for the five requests and fifty empty places one call may pass; only the gas used is paid. */
export const GAS = { request: 1500000n, process: 2500000n, small: 250000n, sell: 250000n };

/** null when the server names exactly the contracts of this page for `chainId`, otherwise the reason. Nothing is sent then. */
export function releaseMismatch(chainId, info, pins = RELEASE) {
  const want = pins[Number(chainId)];
  if (!want) return 'There is no release contract on this network. Nothing was sent.';
  const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b;
  return info && same(info.address, want.address) && same(info.reserve, want.reserve) ? null : 'The server named another release contract than this page knows. Nothing was sent.';
}

/** Released part of a grant on release day `d` (null: not listed yet), the same whole-number sum as OysBioRelease._released. */
export function releasedOn(p, d) {
  const granted = BigInt(p.granted);
  const first = (granted * BigInt(p.initialBps)) / 10000n;
  if (d == null) return 0n;
  if (d < p.startDay) return 0n;
  const n = d - p.startDay;
  return n >= p.parts ? granted : first + ((granted - first) * BigInt(n)) / BigInt(p.parts);
}
/** Release day at `ts` (0 on the listing day), null before the listing. */
export const dayAt = (info, ts) => (info.listingAt && ts >= info.listingAt ? Math.floor((ts - info.listingAt) / info.day) : null);
export const timeOf = (info, d) => (info.listingAt ? info.listingAt + d * info.day : null);

/**
 * What is released when. now: seconds. lastDay: the day of the last part. next: the next day something is released, or null.
 * rows: the first day, every 30 release days, and the last day, each with the total released by then.
 */
export function schedule(p, info, now) {
  const granted = BigInt(p.granted);
  const lastDay = p.startDay + p.parts;
  const d = dayAt(info, now);
  const released = releasedOn(p, d);
  // the first part on the first day; an allocation without one gets nothing that day, its daily parts begin a day later
  const firstDay = p.initialBps > 0 ? p.startDay : p.startDay + 1;
  let next = null;
  if (granted > 0n && (d == null || d < lastDay)) {
    const n = d == null ? firstDay : Math.max(firstDay, d + 1);
    next = { day: n, at: timeOf(info, n), amount: releasedOn(p, n) - released };
  }
  const days = [];
  if (granted > 0n) {
    for (let x = firstDay; x < lastDay; x += 30) days.push(x);
    days.push(lastDay);
  }
  const rows = days.map((x) => ({ day: x, at: timeOf(info, x), released: releasedOn(p, x), done: d != null && d >= x }));
  return { granted, released, firstDay, lastDay, today: d, done: granted > 0n && released === granted, next, rows };
}
export const share = (part, whole) => (BigInt(whole) > 0n ? Number((BigInt(part) * 1000000n) / BigInt(whole)) / 1000000 : 0);

/** A typed amount as whole units, or null. Never through a float. */
export function toRaw(text, decimals = 18) {
  const m = String(text ?? '').trim().match(/^(\d{1,15})(?:\.(\d*))?$/);
  if (!m || (m[2] || '').length > decimals) return null;
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] || '').padEnd(decimals, '0') || '0');
}
/** Units as text with at most `max` decimals, always rounded DOWN, so the page never shows more than there is. */
export function toText(raw, max = 2, decimals = 18) {
  const v = BigInt(raw ?? 0);
  const one = 10n ** BigInt(decimals);
  const frac = (v % one).toString().padStart(decimals, '0').slice(0, max).replace(/0+$/, '');
  const text = (v / one).toString().replace(/\B(?=(\d{3})+$)/g, ',') + (frac ? '.' + frac : '');
  return text === '0' && v > 0n ? `under ${max ? '0.' + '1'.padStart(max, '0') : '1'}` : text;
}
/** The whole amount, plain, for an input field. */
export function toInput(raw, decimals = 18) {
  const one = 10n ** BigInt(decimals);
  const frac = (BigInt(raw) % one).toString().padStart(decimals, '0').replace(/0+$/, '');
  return (BigInt(raw) / one).toString() + (frac ? '.' + frac : '');
}
/** Dollars the reserve pays for `oys`, rounded down as it does. */
export const returnFor = (oys) => (BigInt(oys) * FLOOR_PRICE) / 10n ** 18n;

/** Why this amount cannot be asked for (null: it can). The contract's own rules, told before the wallet opens. */
export function requestProblem(p, amount) {
  if (amount == null) return 'Type an amount.';
  const can = BigInt(p.available);
  if (amount <= 0n) return 'Type an amount.';
  if (amount > can) return `You can ask for at most ${toText(can, 4)} now.`;
  if (amount < MIN_REQUEST && (amount !== can || BigInt(p.queued) > 0n)) return 'A request is for at least 10 OYS. Less is possible only for everything that is left, with nothing waiting.';
  return null;
}
export const askProblem = (ask) => (ask == null ? 'Type a price.' : ask < MIN_ASK ? 'The lowest price is $0.60.' : ask > 2n ** 128n - 1n ? 'This price is too high.' : null);

/** One request in one word, from what the contract recorded of it. */
export function requestState(r) {
  const left = BigInt(r.left), paid = BigInt(r.paid), sold = BigInt(r.sold), back = BigInt(r.cancelled);
  if (left > 0n) return paid + sold > 0n ? 'partly' : 'waiting';
  if (back > 0n) return paid + sold > 0n ? 'stopped' : 'cancelled';
  if (sold > 0n && sold >= paid) return 'sold';
  return paid > 0n ? 'paid' : 'done';
}

const ERRORS = {
  NotOpen: () => 'Payments open with the listing. Nothing was sent.',
  NotOwner: () => 'This position belongs to another wallet. Switch your wallet to the account that holds it.',
  NotAvailable: ([, can]) => `Only ${toText(can ?? 0, 4)} OYS can be asked for now. Nothing was sent.`,
  RequestTooSmall: () => 'A request is for at least 10 OYS. Nothing was sent.',
  ZeroAmount: () => 'There is nothing left to do here: it was paid, sold or taken back already.',
  AskTooLow: () => 'The lowest price is $0.60. Nothing was sent.',
  MoreGasNeeded: () => 'The transaction had too little gas. Try again with the gas limit this page proposes.',
  TransferFailed: () => 'The address refused the coins. Choose another one.',
  ZeroAddress: () => 'Type the address the coins go to.',
  NotEnoughDollars: ([, have]) => `The reserve holds $${toText(have ?? 0, 2, 6)} now, less than this return needs. Try a smaller amount. Nothing was sent.`,
  PriceLimit: () => 'The reserve would pay less than shown here. Nothing was sent.',
  EnforcedPause: () => 'This is paused at the moment. Nothing was sent.',
  ReentrancyGuardReentrantCall: () => 'The contract is busy. Try again.',
};
/** The refusal of a contract in words. name and args as viem decodes them. */
export const errorText = (name, args = []) => (ERRORS[name] ? ERRORS[name](args) : null);
