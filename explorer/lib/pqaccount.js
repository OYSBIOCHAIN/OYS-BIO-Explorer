'use strict';
// Hybrid accounts (docs/hybrid-pq-accounts.md, section 8.10): GET /api/pq-account/<address> answers the badge on the
// address page from the explorer's own node, so the page needs no RPC origin in its connect-src. Read-only:
//   - the address is checked before the node is asked;
//   - the answer is kept a short while per address (bounded), so a busy page does not reach the node each time;
//   - a node without the method (-32601) answers { available: false }, kept like any answer;
//   - any other failure is a 502 and is not kept;
//   - the 1,312-byte public key is not passed on (the badge needs only enrolled / since block / key hash).
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const QTY = /^0x(0|[1-9a-f][0-9a-f]{0,13})$/i; // block numbers: at most 14 hex digits, safe as a JS number
const HASH = /^0x[0-9a-f]{64}$/i;

function createPQAccountProxy({ rpc, httpError, ttlMs = 15000, max = 5000, timeoutMs = 3000, now = Date.now }) {
  const cache = new Map();
  const qty = (v) => (typeof v === 'string' && QTY.test(v) ? parseInt(v, 16) : null);
  async function read(address) {
    const a0 = String(address || '');
    if (!ADDR.test(a0)) throw httpError(400, 'Not an address.');
    const k = a0.toLowerCase();
    const hit = cache.get(k);
    if (hit && now() - hit.at < ttlMs) return hit.body;
    let body;
    try {
      const a = await rpc('oys_pqAccount', [a0, 'latest'], { timeoutMs });
      if (!a || typeof a !== 'object' || String(a.address || '').toLowerCase() !== k) throw new Error('the node answered for another address');
      body = {
        available: true,
        address: a.address,
        active: a.active === true,
        enrolled: a.enrolled === true,
        enrolOpen: a.enrolOpen === true,
        enrolCloseBlock: qty(a.enrolCloseBlock),
        forkBlock: qty(a.forkBlock),
        sinceBlock: qty(a.sinceBlock),
        keyHash: typeof a.keyHash === 'string' && HASH.test(a.keyHash) ? a.keyHash.toLowerCase() : null,
        blockNumber: qty(a.blockNumber),
      };
    } catch (e) {
      if (e && e.code === -32601) body = { available: false };
      else throw httpError(502, 'The node did not answer.');
    }
    cache.delete(k);
    if (cache.size >= max) cache.delete(cache.keys().next().value);
    cache.set(k, { at: now(), body });
    return body;
  }
  return { read, size: () => cache.size };
}

// S-3 (continuous audit 25 Dec 2026): the hybrid part of a transaction for /api/tx, read from the node's transaction JSON
// (eth_getTransactionByHash: pqPublicKey only on the enrolment, pqNewPublicKey + pqNewSignature only on a key change,
// pqSignature on every type 0x50 transaction). Only what it did and the sizes, never the bytes. null for any other type.
const HEX_BYTES = /^0x(?:[0-9a-f]{2})+$/i;
const bytesOf = (v) => (typeof v === 'string' && HEX_BYTES.test(v) ? (v.length - 2) / 2 : null);
function pqTxDetails(tx) {
  if (!tx || typeof tx !== 'object') return null;
  const t = typeof tx.type === 'string' && /^0x[0-9a-f]{1,4}$/i.test(tx.type) ? parseInt(tx.type, 16) : tx.type;
  if (t !== 0x50) return null;
  const publicKeyBytes = bytesOf(tx.pqPublicKey), newPublicKeyBytes = bytesOf(tx.pqNewPublicKey);
  return {
    scheme: 'ML-DSA-44',
    enrolment: publicKeyBytes != null,
    rotation: newPublicKeyBytes != null,
    signatureBytes: bytesOf(tx.pqSignature),
    publicKeyBytes,
    newPublicKeyBytes,
    newSignatureBytes: bytesOf(tx.pqNewSignature),
  };
}

module.exports = { createPQAccountProxy, pqTxDetails };
