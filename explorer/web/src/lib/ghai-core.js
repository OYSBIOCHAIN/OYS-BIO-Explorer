// The part of every reward that goes to GHAI (contracts/src/OysBioGhaiShare.sol): the ABI of the split, and the words of the pages.
// Mining, validator staking, Stake & earn and the release contract carry it from 28 December 2026 on; an older contract has no
// ghaiPool(), and then the server names no split and the pages look as they always did. The parts are read from the contract
// (splitReward, rewardsOf, rewardFor, rewardTotals), never worked out here. No packages: the explorer server reads this file too.
const u = (name) => ({ name, type: 'uint256' });
const fn = (name, inputs, outputs, stateMutability = 'view') => ({ type: 'function', name, stateMutability, inputs, outputs });

export const GHAI_ABI = [
  fn('ghaiPool', [], [{ name: '', type: 'address' }]),
  fn('GHAI_SHARE_BPS', [], [u('')]),
  fn('splitReward', [u('reward')], [u('toAccount'), u('toGhai')], 'pure'),
  fn('rewardTotals', [], [u('rewards'), u('toAccounts'), u('toGhai'), u('sent'), u('waiting')]),
  { type: 'event', name: 'RewardSplit', inputs: [{ name: 'account', type: 'address', indexed: true }, { ...u('reward'), indexed: false }, { ...u('toAccount'), indexed: false }, { ...u('toGhai'), indexed: false }] },
  { type: 'event', name: 'GhaiPaid', inputs: [{ ...u('amount'), indexed: false }] },
  { type: 'event', name: 'GhaiNotTaken', inputs: [{ ...u('owed'), indexed: false }] },
];
export const GHAI_PAGE = 'https://oys.bio/ghai';

/** A yearly rate as the pages show it, in percent: what the person gets, the part of GHAI (0 without a split), the whole rate. x: { aprBps, split? } */
export function rateOf(x) {
  if (!x) return { you: 0, ghai: 0, total: 0 };
  const total = x.aprBps / 100;
  return x.split ? { you: x.split.toAccountBps / 100, ghai: x.split.toGhaiBps / 100, total } : { you: total, ghai: 0, total };
}
/** "12% in total, 3% goes to GHAI"; empty without a split. */
export const rateNote = (x) => (x && x.split ? `${rateOf(x).total}% in total, ${rateOf(x).ghai}% goes to GHAI` : '');
/** The lowest and the highest rate of a list, as "3.75–9". which: 'you' or 'total' */
export function rateSpan(list, which = 'you') {
  const v = list.map((x) => rateOf(x)[which]);
  if (!v.length) return '';
  const [a, b] = [Math.min(...v), Math.max(...v)];
  return a === b ? String(a) : `${a}–${b}`;
}
/** An amount for reading: two decimals from 1 on, six below it, and never a bare 0 for something. */
export function coins(v) {
  const n = Number(v) || 0;
  if (n > 0 && n < 0.000001) return 'under 0.000001';
  return n.toLocaleString('en-US', { maximumFractionDigits: n >= 1 ? 2 : 6 });
}
