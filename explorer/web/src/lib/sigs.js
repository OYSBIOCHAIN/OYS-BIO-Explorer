import { isService } from './store.js';

export const SIGS = {
  '0xa9059cbb': ['transfer', ['address to', 'uint256 amount']],
  '0x095ea7b3': ['approve', ['address spender', 'uint256 amount']],
  '0x23b872dd': ['transferFrom', ['address from', 'address to', 'uint256 amount']],
  '0x40c10f19': ['mint', ['address to', 'uint256 amount']],
  '0x42966c68': ['burn', ['uint256 amount']],
  '0x79cc6790': ['burnFrom', ['address account', 'uint256 amount']],
  '0xd0e30db0': ['deposit', []],
  '0x2e1a7d4d': ['withdraw', ['uint256 amount']],
  '0x3ccfd60b': ['withdraw', []],
  '0x42842e0e': ['safeTransferFrom', ['address from', 'address to', 'uint256 tokenId']],
  '0xa22cb465': ['setApprovalForAll', ['address operator', 'bool approved']],
  '0xf2fde38b': ['transferOwnership', ['address newOwner']],
  '0x715018a6': ['renounceOwnership', []],
  '0x8456cb59': ['pause', []],
  '0x3f4ba83a': ['unpause', []],
  '0x86d1a69f': ['release', []],
  '0x19165587': ['release', ['address token']],
  '0xa694fc3a': ['stake', ['uint256 amount']],
  '0x2e17de78': ['unstake', ['uint256 amount']],
  '0x3d18b912': ['getReward', []],
  '0x4e71d92d': ['claim', []],
  '0xd09de08a': ['increment', []],
  '0xac9650d8': ['multicall', ['bytes[] data']],
  '0x6a761202': ['execTransaction', ['address to', 'uint256 value', 'bytes data', 'uint8 operation', 'uint256 safeTxGas', 'uint256 baseGas', 'uint256 gasPrice', 'address gasToken', 'address refundReceiver', 'bytes signatures']],
  // PV1 (22 Dec 2026): the private vault's own operations get no name here (shown as a plain contract call)
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// an operation of the service contract of this network, which the lists of the explorer leave out (decided 17 and 20 December 2026)
export const isVaultTx = (t) => [t.to, t.from, t.contract].some((a) => isService(a));
const VAULT_NAMES = { '0x4f565331': 'Contract call', '0x4f565031': 'Contract call' };

export function methodName(t) {
  if (!t.to) return 'Create';
  if (VAULT_NAMES[t.method]) return VAULT_NAMES[t.method];
  if (t.methodName) return cap(t.methodName);
  if (!t.method) return 'Transfer';
  const s = SIGS[t.method];
  return s ? cap(s[0]) : t.method;
}

export function decodeKnownInput(input) {
  if (!input || input.length < 10) return null;
  const sig = SIGS[input.slice(0, 10)];
  if (!sig) return null;
  const data = input.slice(10);
  const params = [];
  for (let i = 0; i < sig[1].length; i++) {
    const [type, name] = sig[1][i].split(' ');
    const w = data.slice(i * 64, (i + 1) * 64);
    if (w.length < 64) return { name: sig[0], params: [], signature: `${sig[0]}(${sig[1].join(', ')})` };
    let value;
    if (type === 'address') value = '0x' + w.slice(24);
    else if (type.startsWith('uint')) value = BigInt('0x' + w).toString();
    else if (type === 'bool') value = BigInt('0x' + w) !== 0n ? 'true' : 'false';
    else value = '(dynamic)';
    params.push({ name, type, value });
  }
  return { name: sig[0], params, signature: `${sig[0]}(${sig[1].join(', ')})` };
}
