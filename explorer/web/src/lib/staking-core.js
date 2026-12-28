// ABI of OysBioValidatorStaking (contracts/src/OysBioValidatorStaking.sol), shared by the explorer
// server, the Staking page and the tests.
const fn = (name, inputs = [], outputs = [{ type: 'uint256' }], stateMutability = 'view') => ({ type: 'function', name, stateMutability, inputs, outputs });
const ad = (name) => ({ name, type: 'address' });
const err = (name, ...types) => ({ type: 'error', name, inputs: types.map((type) => ({ type })) });

export const STATUS = ['None', 'Pending', 'Active', 'Jailed', 'Exiting', 'Rejected', 'Withdrawn'];

const VALIDATOR = {
  name: 'v', type: 'tuple', components: [
    { name: 'status', type: 'uint8' }, { name: 'signer', type: 'address' }, { name: 'registeredAt', type: 'uint64' },
    { name: 'activeSince', type: 'uint64' }, { name: 'lastAccrual', type: 'uint64' }, { name: 'unlockAt', type: 'uint64' },
    { name: 'lockUntil', type: 'uint64' }, { name: 'term', type: 'uint8' },
    { name: 'stake', type: 'uint256' }, { name: 'owed', type: 'uint256' }, { name: 'claimed', type: 'uint256' },
    { name: 'slashed', type: 'uint256' }, { name: 'name', type: 'string' },
  ],
};

export const STAKING_ABI = [
  fn('validator', [ad('operator')], [VALIDATOR, { name: 'pendingRewards', type: 'uint256' }]),
  fn('operators', [], [{ type: 'address[]' }]),
  fn('activeValidators', [], [{ type: 'address[]' }]),
  fn('obligations', [], [{ name: 'owedNow', type: 'uint256' }, { name: 'perYear', type: 'uint256' }]),
  fn('terms', [], [{ name: 'durations', type: 'uint256[]' }, { name: 'aprs', type: 'uint256[]' }]),
  fn('aprOf', [ad('operator')]),
  ...['rewardPool', 'termCount', 'rewardCap', 'maxYearlyRewards', 'minStake', 'maxValidators', 'unbondingPeriod', 'pendingCount', 'activeCount', 'totalLocked', 'totalRewardsPaid'].map((n) => fn(n)),
  fn('paused', [], [{ type: 'bool' }]),
  ...['admin', 'registrar', 'guardian', 'treasury'].map((n) => fn(n, [], [{ type: 'address' }])),
  fn('operatorOfSigner', [ad('signer')], [{ type: 'address' }]),
  fn('register', [ad('signer'), { name: 'name', type: 'string' }, { name: 'term', type: 'uint256' }], [], 'payable'),
  // 1.3.0 (OYS-857, OYS-891): the same with the least yearly rate the caller accepts, checked again at activate
  fn('register', [ad('signer'), { name: 'name', type: 'string' }, { name: 'term', type: 'uint256' }, { name: 'minAprBps', type: 'uint256' }], [], 'payable'),
  fn('relock', [{ name: 'term', type: 'uint256' }], [], 'nonpayable'),
  fn('addStake', [], [], 'payable'),
  fn('requestExit', [], [], 'nonpayable'),
  fn('withdraw', [], [], 'nonpayable'),
  fn('claim', [], [{ name: 'paid', type: 'uint256' }], 'nonpayable'),
  // 1.5.0: what is not paid yet, in its parts (the split itself: ghai-core.js)
  fn('rewardsOf', [ad('operator')], [{ name: 'reward', type: 'uint256' }, { name: 'toAccount', type: 'uint256' }, { name: 'toGhai', type: 'uint256' }]),
  err('ZeroAddress'), err('BadConfig', 'string'), err('NotAdmin', 'address'), err('NotRegistrar', 'address'), err('NotGuardian', 'address'),
  err('NotOperator', 'address'), err('EnforcedPause'), err('StakeTooLow', 'uint256', 'uint256'), err('BadName'), err('AlreadyRegistered', 'address'),
  err('SignerTaken', 'address', 'address'), err('QueueFull'), err('NoSlot', 'uint256'), err('WrongStatus', 'address', 'uint8'),
  err('StillLocked', 'uint256'), err('AprTooHigh', 'uint256'), err('AmountTooHigh', 'uint256', 'uint256'), err('PaymentFailed', 'address'), err('NothingToClaim'), err('BadTerm', 'uint256'), err('ShorterLock', 'uint256', 'uint256'), err('AprBelowMinimum', 'uint256', 'uint256'), err('SlashTooLarge', 'uint256', 'uint256'),
];
