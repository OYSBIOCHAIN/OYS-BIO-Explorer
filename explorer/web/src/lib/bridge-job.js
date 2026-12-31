// Hyperlane bridge page (Testnet <-> Sepolia): what a transfer kept in this browser shows, and the fee sent with it.
// A transfer whose origin receipt is not seen in the waiting time stays "not confirmed yet", so nobody sends the same amount
// twice; it is settled from the explorer's own index of the account's transfers, or from a receipt read later. Only a receipt
// with status 0x0 says "failed".
// The fee is read from the bridge contract just before signing and sent exactly (the Merkle tree hook refuses any extra coin),
// never more than shown or pinned.
// Pure functions only: explorer/test/continuous-20261226-ag.test.mjs tests them without a browser.

const HASH = /^0x[0-9a-f]{64}$/i;
export const UNCONFIRMED_GIVE_UP_MS = 30 * 60 * 1000;

/**
 * The list of transfers to store. Every tab holds its own list, so what another tab stored meanwhile is kept: open transfers this
 * tab does not know, and the fields named in `keep` where this tab has none. Finished ones go first when it is longer than max.
 */
export function mergeJobs(stored, mine, { id, open, max, keep = [] }) {
  let list = null;
  try { list = JSON.parse(stored || '[]'); } catch {}
  list = (Array.isArray(list) ? list : []).filter((j) => j && typeof j === 'object');
  const other = new Map(list.map((j) => [j[id], j]));
  const out = mine.map((j) => {
    const o = other.get(j[id]) || {};
    return { ...j, ...Object.fromEntries(keep.filter((k) => j[k] == null && o[k] != null).map((k) => [k, o[k]])) };
  });
  const known = new Set(mine.map((j) => j[id]));
  out.push(...list.filter((j) => !known.has(j[id]) && open(j)));
  out.sort((a, b) => (b.created || 0) - (a.created || 0));
  for (let i = out.length - 1; out.length > max && i >= 0; i--) if (!open(out[i])) out.splice(i, 1);
  return out.slice(0, max * 2);
}

// The state after the origin transaction was signed. rc: the receipt, or null when none was seen in the waiting time.
export function afterReceipt(rc, dispatchTopic) {
  if (!rc) return { unconfirmed: true };
  if (rc.status !== '0x1') return { failed: true, reverted: true };
  const log = (Array.isArray(rc.logs) ? rc.logs : []).find((l) => l && Array.isArray(l.topics) && l.topics[0] === dispatchTopic);
  if (!log || !HASH.test(String(log.topics[1] || ''))) return { failed: true, noMessage: true };
  return { id: log.topics[1], step: 2 };
}

// A stored transfer with failed: true and no reason may well have gone through: it is checked again.
export function reviveLegacy(j) {
  if (j && j.failed && !j.reverted && !j.noMessage && !j.id && HASH.test(String(j.hash || ''))) return { ...j, failed: false, unconfirmed: true };
  return j;
}

// Unconfirmed transfers matched by origin transaction hash against GET /bridge/account/<account> transfers
// (explorer/lib/bridge.js apiAccount: id, direction, tx, amountWei, delivered, deliveredTx). Returns [{ key, patch }].
export function resolveFromIndex(jobs, transfers) {
  const byTx = new Map();
  for (const t of Array.isArray(transfers) ? transfers : []) {
    if (t && HASH.test(String(t.tx || '')) && HASH.test(String(t.id || ''))) byTx.set(String(t.tx).toLowerCase(), t);
  }
  const out = [];
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || !j.unconfirmed || !HASH.test(String(j.hash || ''))) continue;
    const t = byTx.get(String(j.hash).toLowerCase());
    if (!t || (t.direction && t.direction !== j.dir)) continue;
    const patch = { unconfirmed: false, id: String(t.id).toLowerCase(), step: t.delivered ? 3 : 2, delivered: !!t.delivered, deliveredTx: t.deliveredTx || null };
    if (/^\d+$/.test(String(t.amountWei || ''))) patch.arrived = String(t.amountWei);
    out.push({ key: j.key, patch });
  }
  return out;
}

// The first line of a transfer on screen.
export function firstStepText(j) {
  if (j.failed && j.reverted) return 'Failed on chain: nothing was bridged';
  if (j.failed && j.noMessage) return 'Went through, but sent no bridge message: nothing was locked or burned';
  if (j.failed) return 'Not sent';
  if (j.unconfirmed) return 'Sent, not confirmed yet';
  return j.kind === 'swap-bridge' && j.atomic ? 'Swapped and sent, one transaction' : 'Sent';
}

// The note under an unconfirmed transfer ('' for any other).
export function unconfirmedNote(j, now = Date.now()) {
  if (!j || !j.unconfirmed || j.failed) return '';
  if (now - Number(j.created || 0) > UNCONFIRMED_GIVE_UP_MS) {
    return 'The bridge has not seen this transaction after 30 minutes. Open the transaction: if it failed or is not there, nothing was bridged and you can send again.';
  }
  return 'Your wallet sent the transaction, but its confirmation has not been seen yet. Do not send again: this page keeps checking and updates on its own.';
}

// The coin part of a quoteTransferRemote answer (token 0x0); on a route that locks the coin itself (kind native) the
// answer includes the amount, which is not a fee. Same as explorer/lib/bridge.js nativeFee.
export function nativeFeeOf(quotes, amount, nativeRoute) {
  let sum = 0n;
  for (const q of Array.isArray(quotes) ? quotes : []) if (q && /^0x0{40}$/i.test(String(q.token))) sum += BigInt(q.amount);
  const fee = nativeRoute ? sum - BigInt(amount) : sum;
  if (fee < 0n) throw new Error('The bridge contract answered a fee below zero. Nothing was sent.');
  return fee;
}

// The fee to send: the contract's fee now, if it is not above the fee the page showed nor the pinned cap.
export function feeToSend({ fresh, shown, max }) {
  const f = BigInt(fresh);
  if (max != null && f > BigInt(max)) return { error: 'The bridge contract asks a fee above what this page accepts. Nothing was sent.' };
  if (f > BigInt(shown)) return { error: 'The bridge fee went up since the page showed it. Nothing was sent; press again to accept the new fee.', fee: f };
  return { fee: f };
}
