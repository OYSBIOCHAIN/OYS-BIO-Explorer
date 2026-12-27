// Hybrid accounts (transaction type 0x50, ECDSA + ML-DSA-44; docs/hybrid-pq-accounts.md): the transaction type label
// and the address badge. Pure helpers, no Vue: the pages call them and explorer/test/pq-core.test.mjs tests them.
//   txTypeName(type)            the label of a transaction type as the API gives it (a number, a hex string or null)
//   pqFromApi(answer, address)  the explorer's own /api/pq-account/<address> answer (lib/pqaccount.js on the server,
//                               which reads oys_pqAccount from its node, so the page needs no RPC origin in connect-src);
//                               null for a node without the method, a failed request or anything unexpected
//   pqBadge(account)            { text, title } for an address with hybrid signatures in force, otherwise null
//   pqTxNote(type, hybrid)      { text, title } for a type 0x50 transaction that enrolled or changed the ML-DSA-44 key
// The badge is extra information: it never blocks or breaks the address page. Both networks: the node's answer
// (fork active, address enrolled) decides, so a network before its fork shows nothing.

export const PQ_TX_TYPE = 0x50;
export const PQ_LABEL = 'Hybrid signatures (ECDSA + ML-DSA-44)';

const typeNumber = (type) => {
  if (type == null || type === '') return 0;
  if (typeof type === 'number') return type;
  if (typeof type === 'bigint') return Number(type);
  const s = String(type).trim();
  const n = /^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^\d+$/.test(s) ? Number(s) : NaN;
  return Number.isFinite(n) ? n : NaN;
};

export function txTypeName(type) {
  const n = typeNumber(type);
  if (n === PQ_TX_TYPE) return `${PQ_LABEL} (type 0x50)`;
  if (n === 3) return 'Blob (type 3)';
  if (n === 2) return 'EIP-1559 (type 2)';
  if (n === 1) return 'EIP-2930 (type 1)';
  if (n === 0) return 'Legacy (type 0)';
  return Number.isSafeInteger(n) && n >= 0 ? `Type 0x${n.toString(16)}` : 'Unknown type';
}

export const isPQType = (type) => typeNumber(type) === PQ_TX_TYPE;

// S-3 (continuous audit 25 Dec 2026): what a type 0x50 transaction did besides its call, from the `hybrid` field of
// /api/tx (lib/pqaccount.js pqTxDetails on the server): { text, title } for the enrolment of the ML-DSA-44 key or a
// key change, otherwise null (an ordinary hybrid transaction: the type label already says it).
const size = (n) => (Number.isSafeInteger(n) && n > 0 ? `${n.toLocaleString('en-US')}-byte ` : '');
export function pqTxNote(type, hybrid) {
  if (!isPQType(type) || !hybrid || typeof hybrid !== 'object') return null;
  if (hybrid.rotation === true) {
    return {
      text: 'ML-DSA-44 key change',
      title: `This transaction moved the sender to a new ${size(hybrid.newPublicKeyBytes)}ML-DSA-44 public key, signed by the current and the new key. Later transactions from the sender must be signed with the new key.`,
    };
  }
  if (hybrid.enrolment === true) {
    return {
      text: 'ML-DSA-44 key enrolment',
      title: `This transaction registered the sender's ${size(hybrid.publicKeyBytes)}ML-DSA-44 public key. From this block on, every transaction from the sender must carry an ECDSA and an ML-DSA-44 signature.`,
    };
  }
  return null;
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const num = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

export function pqFromApi(j, address) {
  if (!j || typeof j !== 'object' || j.available !== true || !ADDR.test(String(address || ''))) return null;
  if (String(j.address || '').toLowerCase() !== String(address).toLowerCase()) return null;
  return {
    address: j.address,
    active: j.active === true,
    enrolled: j.enrolled === true,
    forkBlock: num(j.forkBlock),
    sinceBlock: num(j.sinceBlock),
    keyHash: typeof j.keyHash === 'string' ? j.keyHash : null,
    blockNumber: num(j.blockNumber),
  };
}

export function pqBadge(a) {
  if (!a || a.active !== true || a.enrolled !== true) return null;
  const since = a.sinceBlock != null ? ` since block ${a.sinceBlock.toLocaleString('en-US')}` : '';
  return {
    text: PQ_LABEL,
    title: `Every transaction from this address must carry an ECDSA and an ML-DSA-44 signature${since}. Plain transactions and permit signatures from it are refused.`,
  };
}
