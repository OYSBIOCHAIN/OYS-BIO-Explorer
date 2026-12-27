'use strict';
// Audit continuous-20261225 AG-5: the pages read receipts from the network's own public RPC (web/src/lib/wallet.js
// waitForReceipt, OYS-255), so a transfer whose receipt the wallet does not show is still seen. The Content-Security-Policy
// must name those RPC origins in connect-src, or the browser blocks the read and the page silently falls back to the wallet.
// Only the origins this host is configured to publish are named (PUBLIC_RPC_URL[S][_<NETWORK>]), https only: never a
// third-party RPC, never a local or plain-http one.

const KEY = /^PUBLIC_RPC_URLS?(_[A-Z0-9_]+)?$/;

function rpcOrigins(env) {
  const out = new Set();
  for (const [k, v] of Object.entries(env || {})) {
    if (!KEY.test(k)) continue;
    for (const part of String(v || '').split(',')) {
      const s = part.trim();
      if (!s) continue;
      let u;
      try { u = new URL(s); } catch { continue; }
      if (u.protocol !== 'https:' || u.username || u.password) continue;
      out.add(u.origin);
    }
  }
  return [...out].sort();
}

module.exports = { rpcOrigins };
