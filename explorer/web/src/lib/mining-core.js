// OysBio mining core: Keccak-256 and the search loop for OysBioMining solutions. No dependencies,
// so the same file runs in the explorer's mining Web Worker, the command-line miner and the tests.
//
// A solution is a nonce such that
//   keccak256(challenge ‖ beneficiary ‖ feeRecipient ‖ uint16 feeBps ‖ uint256 nonce) <= target
// (abi.encodePacked, 106 bytes, one Keccak block). The nonce is a random 24-byte prefix followed by
// an 8-byte counter, so many devices and threads never search the same nonces.

const RATE = 136;
const MSG_LEN = 106;
const NONCE_AT = 74;

import { keccakF } from './keccak-f.js';

export { keccakF };

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function hexBytes(hex, len, what) {
  const h = String(hex).replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]*$/.test(h) || h.length !== len * 2) throw new Error(`${what} must be ${len} bytes of hex`);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}
const toHex = (u8) => '0x' + Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

/** Keccak-256 of any byte string (Uint8Array), as 0x-hex. */
export function keccak256(bytes) {
  const s = new Uint32Array(50);
  const blocks = Math.floor(bytes.length / RATE) + 1;
  const padded = new Uint8Array(blocks * RATE);
  padded.set(bytes);
  padded[bytes.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < RATE / 4; i++) {
      const o = b * RATE + 4 * i;
      s[i] ^= (padded[o] | (padded[o + 1] << 8) | (padded[o + 2] << 16) | (padded[o + 3] << 24)) >>> 0;
    }
    keccakF(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const w = s[i];
    out[4 * i] = w & 0xff;
    out[4 * i + 1] = (w >>> 8) & 0xff;
    out[4 * i + 2] = (w >>> 16) & 0xff;
    out[4 * i + 3] = w >>> 24;
  }
  return toHex(out);
}

/** The 106-byte message of a solution (abi.encodePacked), as 0x-hex. */
export function solutionMessage({ challenge, beneficiary, feeRecipient, feeBps, nonce }) {
  const m = new Uint8Array(MSG_LEN);
  m.set(hexBytes(challenge, 32, 'challenge'), 0);
  m.set(hexBytes(beneficiary, 20, 'beneficiary'), 32);
  m.set(hexBytes(feeRecipient || '0x' + '0'.repeat(40), 20, 'feeRecipient'), 52);
  const fee = Number(feeBps || 0);
  if (!Number.isInteger(fee) || fee < 0 || fee > 0xffff) throw new Error('feeBps must be a whole number 0..65535');
  m[72] = fee >> 8;
  m[73] = fee & 0xff;
  m.set(hexBytes(BigInt(nonce).toString(16).padStart(64, '0'), 32, 'nonce'), NONCE_AT);
  return m;
}

/** keccak256 of a solution, as 0x-hex (same as OysBioMining.hashOf). */
export function solutionDigest(sol) {
  return keccak256(solutionMessage(sol));
}

/** Expected number of hashes per solution at `target`. */
export function hashesPerSolution(target) {
  const t = BigInt(target);
  return Number((1n << 256n) / (t + 1n));
}

function bswap(w) {
  return (((w & 0xff) << 24) | ((w & 0xff00) << 8) | ((w >>> 8) & 0xff00) | (w >>> 24)) >>> 0;
}

/**
 * A search over nonces for one challenge. `prefix` is 24 random bytes (hex) chosen by the caller;
 * `run(n)` tries the next n counters and returns the solutions it found.
 */
export function createSearch({ challenge, beneficiary, feeRecipient, feeBps, target, prefix, start = 0 }) {
  const msg = solutionMessage({ challenge, beneficiary, feeRecipient, feeBps, nonce: 0n });
  msg.set(hexBytes(prefix, 24, 'prefix'), NONCE_AT);
  const block = new Uint8Array(RATE);
  block.set(msg);
  block[MSG_LEN] ^= 0x01;
  block[RATE - 1] ^= 0x80;
  const words = new Uint32Array(50);
  for (let i = 0; i < 34; i++) words[i] = (block[4 * i] | (block[4 * i + 1] << 8) | (block[4 * i + 2] << 16) | (block[4 * i + 3] << 24)) >>> 0;
  const t = BigInt(target);
  if (t <= 0n || t >= 1n << 256n) throw new Error('target out of range');
  const tw = new Uint32Array(8);
  for (let i = 0; i < 8; i++) tw[i] = Number((t >> BigInt(32 * (7 - i))) & 0xffffffffn);
  const t0 = tw[0];
  const s = new Uint32Array(50);
  const pfx = String(prefix).replace(/^0x/i, '');
  // The 8-byte counter is bytes 98..105 of the message, big-endian. In the little-endian state these
  // are: word 24 (bytes 96..99) upper half, word 25 (bytes 100..103) and word 26 (bytes 104..107)
  // lower half. The counter is kept as two 32-bit numbers so the loop needs no BigInt.
  const w24 = words[24] & 0x0000ffff;
  const w26 = words[26] & 0xffff0000;
  let hi = Math.floor(Number(BigInt(start) >> 32n));
  let lo = Number(BigInt(start) & 0xffffffffn);

  function check() {
    // digest word i (big-endian) = byte-swapped s[i]
    let w = s[0];
    w = (((w & 0xff) << 24) | ((w & 0xff00) << 8) | ((w >>> 8) & 0xff00) | (w >>> 24)) >>> 0;
    if (w > t0) return false;
    if (w < t0) return true;
    for (let i = 1; i < 8; i++) {
      w = bswap(s[i]);
      if (w !== tw[i]) return w < tw[i];
    }
    return true;
  }

  return {
    /** The 34 words of the message, for the graphics card (mining-gpu.js): at(counter) with the upper half of the counter in them. */
    block() {
      const base = words.slice(0, 34);
      return { at(c) { const h = Number(BigInt(c) >> 32n), w = base.slice(); w[24] = (w24 | ((h >>> 24) << 16) | (((h >>> 16) & 0xff) << 24)) >>> 0; w[25] = ((h >>> 8) & 0xff) | ((h & 0xff) << 8); w[26] = w26 >>> 0; return w; } };
    },
    get counter() {
      return (BigInt(hi) << 32n) | BigInt(lo);
    },
    run(n) {
      const found = [];
      let w24h = (w24 | ((hi >>> 24) << 16) | (((hi >>> 16) & 0xff) << 24)) >>> 0;
      let w25h = ((hi >>> 8) & 0xff) | ((hi & 0xff) << 8);
      for (let k = 0; k < n; k++) {
        words[24] = w24h;
        words[25] = (w25h | ((lo >>> 24) << 16) | (((lo >>> 16) & 0xff) << 24)) >>> 0;
        words[26] = (w26 | ((lo >>> 8) & 0xff) | ((lo & 0xff) << 8)) >>> 0;
        s.set(words);
        keccakF(s);
        if (check()) {
          const c = (BigInt(hi) << 32n) | BigInt(lo);
          const nonce = BigInt('0x' + pfx + c.toString(16).padStart(16, '0'));
          const d = new Uint8Array(32);
          for (let i = 0; i < 8; i++) {
            const w = s[i];
            d[4 * i] = w & 0xff;
            d[4 * i + 1] = (w >>> 8) & 0xff;
            d[4 * i + 2] = (w >>> 16) & 0xff;
            d[4 * i + 3] = w >>> 24;
          }
          found.push({ nonce: '0x' + nonce.toString(16), digest: toHex(d) });
        }
        lo = (lo + 1) >>> 0;
        if (lo === 0) {
          hi = (hi + 1) >>> 0;
          w24h = (w24 | ((hi >>> 24) << 16) | (((hi >>> 16) & 0xff) << 24)) >>> 0;
          w25h = ((hi >>> 8) & 0xff) | ((hi & 0xff) << 8);
        }
      }
      return found;
    },
  };
}

const fn = (name, inputs = [], outputs = [{ type: 'uint256' }], stateMutability = 'view') => ({ type: 'function', name, stateMutability, inputs, outputs });
const u = (name) => ({ name, type: 'uint256' });
const ad = (name) => ({ name, type: 'address' });
const err = (name, ...types) => ({ type: 'error', name, inputs: types.map((type) => ({ type })) });

export const MINING_ABI = [
  fn('work', [], [u('e'), { name: 'challenge', type: 'bytes32' }, u('currentTarget'), u('weight'), u('reward'), u('lastBlock')]),
  fn('submit', [u('e'), ad('beneficiary'), ad('feeRecipient'), { name: 'feeBps', type: 'uint16' }, u('nonce')], [u('paid')], 'nonpayable'),
  fn('hashOf', [{ name: 'challenge', type: 'bytes32' }, ad('beneficiary'), ad('feeRecipient'), { name: 'feeBps', type: 'uint16' }, u('nonce')], [{ type: 'bytes32' }], 'pure'),
  fn('challengeOf', [u('e')], [{ type: 'bytes32' }]),
  fn('rewardOf', [u('e')]),
  fn('boostOf', [ad('account')]),
  fn('boosts', [ad('account')], [{ name: 'bps', type: 'uint32' }, { name: 'until', type: 'uint64' }]),
  fn('minedBy', [ad('account')]),
  fn('solutionsBy', [ad('account')]),
  ...['totalSolutions', 'totalPaid', 'epochBlocks', 'targetPerEpoch', 'maxPerEpoch', 'maxRelayFeeBps', 'durationEpochs', 'endBlock', 'baseReward', 'startBlock', 'scheduledTotal', 'maxBoostBps'].map((n) => fn(n)),
  fn('paused', [], [{ type: 'bool' }]),
  fn('booster', [], [{ type: 'address' }]),
  fn('freeDailyCap'),
  fn('freeLeftToday', [ad('account')]),
  // 1.3.0: a part of every reward goes to the GHAI pool (the split itself: ghai-core.js)
  fn('rewardFor', [ad('account')], [u('reward'), u('toAccount'), u('toGhai')]),
  fn('rewardPool'),
  { type: 'event', name: 'Mined', inputs: [
    { name: 'epoch', type: 'uint256', indexed: true }, { name: 'beneficiary', type: 'address', indexed: true },
    { name: 'feeRecipient', type: 'address', indexed: true }, { name: 'reward', type: 'uint256', indexed: false },
    { name: 'fee', type: 'uint256', indexed: false }, { name: 'digest', type: 'bytes32', indexed: false }, { name: 'target', type: 'uint256', indexed: false },
    { name: 'boostBps', type: 'uint256', indexed: false }] },
  err('StaleEpoch', 'uint256', 'uint256'), err('AboveTarget', 'bytes32', 'uint256'), err('AlreadySubmitted', 'bytes32'), err('EpochFull', 'uint256'),
  err('MiningEnded', 'uint256'), err('PoolEmpty'), err('FeeTooHigh', 'uint256', 'uint256'), err('FeeWithoutRecipient'), err('PaymentFailed', 'address'),
  err('EnforcedPause'), err('ChallengeUnavailable', 'uint256'), err('NotStarted', 'uint256'), err('ZeroAddress'), err('NotBooster', 'address'), err('BadBoost', 'uint256', 'uint256'), err('DailyLimit', 'address', 'uint256'),
];

const TIER = { type: 'tuple', components: [{ name: 'price', type: 'uint256' }, { name: 'boostBps', type: 'uint32' }, { name: 'durationBlocks', type: 'uint64' }, { name: 'active', type: 'bool' }] };
export const SHOP_ABI = [
  fn('tiers', [], [{ ...TIER, type: 'tuple[]' }]),
  fn('quote', [ad('account'), u('id')], [u('bps'), u('until')]),
  fn('buy', [u('id'), ad('account')], [u('until')], 'nonpayable'),
  fn('paymentToken', [], [{ type: 'address' }]),
  fn('treasury', [], [{ type: 'address' }]),
  fn('paused', [], [{ type: 'bool' }]),
  err('ZeroAddress'), err('EnforcedPause'), err('UnknownTier', 'uint256'), err('TierInactive', 'uint256'), err('WeakerThanActive', 'uint256', 'uint256'),
  err('NotOperator', 'address'), err('NotOwner', 'address'), err('BadTier'),
];

export const ERC20_ABI = [
  fn('balanceOf', [ad('account')]),
  fn('allowance', [ad('owner'), ad('spender')]),
  fn('approve', [ad('spender'), u('amount')], [{ type: 'bool' }], 'nonpayable'),
  fn('decimals', [], [{ type: 'uint8' }]),
  fn('symbol', [], [{ type: 'string' }]),
];

export const LE = LITTLE_ENDIAN;
