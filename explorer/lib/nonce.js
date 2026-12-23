'use strict';
// A local nonce per sending account (OYS-1006, 23 Dec 2026), as the mining relayer keeps one (lib/mining.js pickNonce).
// The chain's `pending` count is taken when it is ahead of ours; when it stays behind (a node behind a gateway that has
// not seen our last transaction yet), our own next nonce is used, so two quick sends never get the same nonce. When the
// chain stays behind for longer than gapMs (a transaction was dropped), we go back to the chain's count.
function createNonceKeeper({ gapMs = 30_000, log = () => {} } = {}) {
  const state = new Map(); // address (lower case) -> { next, gapSince }
  const keyOf = (a) => String(a).toLowerCase();
  function pick(address, pending, now = Date.now()) {
    const k = keyOf(address);
    const s = state.get(k);
    if (!s || pending >= s.next) {
      if (s) s.gapSince = 0;
      return Math.max(pending, s ? s.next : 0);
    }
    if (!s.gapSince) s.gapSince = now;
    if (now - s.gapSince > gapMs) {
      log(`nonce: ${k} went back from ${s.next} to the chain's pending ${pending} (a transaction was dropped)`);
      state.delete(k);
      return pending;
    }
    return s.next;
  }
  // after a send the node took
  function sent(address, n) {
    const k = keyOf(address);
    const s = state.get(k);
    state.set(k, { next: n + 1, gapSince: s ? s.gapSince : 0 });
  }
  // after a send the node refused: ask the chain again next time
  function reset(address) { state.delete(keyOf(address)); }
  return { pick, sent, reset, get: (address) => (state.get(keyOf(address)) || {}).next ?? null };
}

module.exports = { createNonceKeeper };
