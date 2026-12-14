// The private balance without its page: what the wallet signs, and the check of the proof of reserves. The service has the
// same definitions in private-balance/typed.js and proof.js; private-balance/test/server.test.mjs compares the two.
import { concat, getAddress, isAddress, numberToHex, sha256 } from 'viem';

const D = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];
export const TYPES = {
  SignIn: [['account', 'address'], ['purpose', 'string'], ['nonce', 'bytes32'], ['expiresAt', 'uint256']],
  PrivateTransfer: [['from', 'address'], ['to', 'address'], ['amount', 'uint256'], ['nonce', 'bytes32'], ['deadline', 'uint256']],
  Withdrawal: [['account', 'address'], ['to', 'address'], ['amount', 'uint256'], ['fee', 'uint256'], ['notBefore', 'uint256'], ['nonce', 'bytes32'], ['deadline', 'uint256']],
};
export const PURPOSE = 'Show my private balance. This is not a transaction and moves nothing.';

// the JSON for eth_signTypedData_v4; numbers as decimal strings
export const typedData = (type, { chainId, house }, message) => JSON.stringify({
  types: { EIP712Domain: D, [type]: TYPES[type].map(([name, t]) => ({ name, type: t })) },
  primaryType: type,
  domain: { name: 'OysBio Private Balance', version: '1', chainId, verifyingContract: house },
  message,
});
export const newNonce = () => {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};
export const transferMessage = ({ from, to, amount, now, valid = 600 }) => ({ from: getAddress(from), to: getAddress(to), amount: String(amount), nonce: newNonce(), deadline: String(now + valid) });
export const withdrawalMessage = ({ account, to, amount, fee, notBefore = 0, now, valid = 600 }) => ({ account: getAddress(account), to: getAddress(to), amount: String(amount), fee: String(fee), notBefore: String(notBefore), nonce: newNonce(), deadline: String(now + valid) });

const GWEI = 10n ** 9n;
// "12.5" -> wei, or null: digits with at most 9 decimals. A comma is never read: "1,5" is one and a half to some people
// and fifteen to others, and a transfer cannot be taken back.
export function parseAmount(text) {
  const s = String(text || '').trim();
  const m = /^(\d{1,12})(?:\.(\d{0,9}))?$/.exec(s) || (/^\.\d{1,9}$/.test(s) ? [s, '0', s.slice(1)] : null);
  if (!m) return null;
  return (BigInt(m[1]) * GWEI + BigInt((m[2] || '').padEnd(9, '0'))) * GWEI;
}

// Why this recipient cannot be used, or ''. A wrong checksum is refused: it usually is a typing mistake.
export function recipientProblem(to, { self, house, allowSelf = false } = {}) {
  const v = String(to || '').trim();
  if (!v) return 'Enter the address of the recipient.';
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return 'An address is 0x followed by 40 characters.';
  if (!isAddress(v)) return 'This address has a typing mistake: its capital letters do not match.';
  const a = v.toLowerCase();
  if (BigInt(a) <= 0xffffn) return 'Nobody can use that address.';
  if (house && a === house.toLowerCase()) return 'That is the deposit address itself.';
  if (!allowSelf && self && a === self.toLowerCase()) return 'That is your own address.';
  return '';
}

export const leafHash = (account, salt, amount) => sha256(concat(['0x00', account, salt, numberToHex(amount, { size: 32 })]));
// Checks the proof of one account: its leaf climbs to the published root. Returns what the published book says the account
// is owed (0 when the book has no leaf of it); throws when anything does not fit.
export function checkProof({ snapshot, leaf }, account) {
  if (!leaf) return 0n;
  const amount = BigInt(leaf.amount);
  if (amount <= 0n || amount > BigInt(snapshot.owed) || !/^0x[0-9a-f]{64}$/.test(leaf.salt) || leaf.path.length < 1) throw new Error('A part of the proof is not valid.');
  let at = leafHash(account.toLowerCase(), leaf.salt, amount);
  for (const s of leaf.path) {
    if (!/^0x[0-9a-f]{64}$/.test(s.hash)) throw new Error('A part of the proof is not valid.');
    at = sha256(concat(s.right ? ['0x01', at, s.hash] : ['0x01', s.hash, at]));
  }
  if (at !== snapshot.root) throw new Error('The proof does not lead to the published root.');
  return amount;
}
