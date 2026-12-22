'use strict';
// The execute() calls sent to one OysBio quantum vault, for the wallet's check that a one-time key has not signed
// elsewhere (wallet 0.10.8, review QR5). The address list (/api/address) holds every transaction to the vault: anybody
// could fill it with cheap deposits until the wallet's lookup gave up, and the vault could not sign again. This list
// holds only the vault's execute() calls (selector 0x20f6c4a0, reverted ones included), so deposits do not count.
//
// GET /api/vault-calls/<address>?from=<block>&before=<block>-<index>
//   from    the oldest block of the window (default 0)
//   before  the cursor of the next page ("next" of the answer before)
// Answer: { address, method, from, indexed, calls: [{ hash, block, index, status }], next, max }; newest first,
// at most `max` calls; next is null when the window is complete.

const EXECUTE = '0x20f6c4a0'; // execute(address,uint256,bytes,uint256,bytes32,bytes32[67]) of OysBioQuantumVault
const MAX = 500;
const BIG = Number.MAX_SAFE_INTEGER;
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;

function createVaultCalls({ db, httpError, indexed }) {
  // only the rows of this one selector: a small index, built once
  db.exec(`CREATE INDEX IF NOT EXISTS txs_vault_calls ON txs (recipient, block DESC, idx DESC) WHERE method = '${EXECUTE}'`);
  const q = db.prepare(`SELECT hash, block, idx, status FROM txs
    WHERE recipient = ? AND method = '${EXECUTE}' AND block >= ? AND (block < ? OR (block = ? AND idx < ?))
    ORDER BY block DESC, idx DESC LIMIT ?`);
  const int = (v, dflt) => {
    if (v == null || v === '') return dflt;
    if (!/^\d{1,15}$/.test(String(v))) throw httpError(400, 'Not a block number.');
    return Number(v);
  };
  function list(addr, params) {
    if (!RE_ADDR.test(String(addr))) throw httpError(400, 'That is not an address (0x followed by 40 hex characters).');
    const a = String(addr).toLowerCase();
    const from = int(params.get('from'), 0);
    let bBlock = BIG, bIdx = BIG;
    const before = params.get('before');
    if (before != null && before !== '') {
      const m = /^(\d{1,15})-(\d{1,9})$/.exec(String(before));
      if (!m) throw httpError(400, 'Not a cursor.');
      bBlock = Number(m[1]); bIdx = Number(m[2]);
    }
    const rows = q.all(a, from, bBlock, bBlock, bIdx, MAX + 1);
    const calls = rows.slice(0, MAX).map((r) => ({ hash: r.hash, block: r.block, index: r.idx, status: r.status }));
    const last = calls[calls.length - 1];
    return { address: a, method: EXECUTE, from, indexed: indexed(), calls, next: rows.length > MAX ? `${last.block}-${last.index}` : null, max: MAX };
  }
  return { list, db }; // db stays reachable while the list is (node:sqlite closes a collected database)
}

module.exports = { createVaultCalls, VAULT_EXECUTE: EXECUTE };
