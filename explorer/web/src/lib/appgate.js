// The connect-to-enter gate of the app host (app.oys.bio): the apps open only with a connected wallet.
// It is a front door, not access control: the chain, the contracts and the API stay public.
import { wallet, restoreAccount, connect, pickWallet, rpcCall, hasWallet } from './wallet.js';
import { needsWallet } from './net.js';

const OFF = 'oys_app_off';
const readOff = () => {
  try {
    return localStorage.getItem(OFF) === '1';
  } catch {
    return false;
  }
};

let ready = null;
// Restores an earlier connection without a popup (eth_accounts), once, waiting at most 1.5 s for the wallet.
// After "Disconnect" the page does not reconnect by itself until the visitor connects again.
export function gateReady() {
  if (!ready) {
    ready = Promise.race([
      (async () => {
        if (!readOff() && hasWallet()) await restoreAccount();
        return wallet.account;
      })(),
      new Promise((r) => setTimeout(() => r(wallet.account), 1500)),
    ]);
  }
  return ready;
}

export async function enter(uuid) {
  if (uuid) pickWallet(uuid);
  try {
    localStorage.removeItem(OFF);
  } catch {
  }
  return connect();
}

// Connect, then continue to the app the visitor was heading for (?next=), if any.
export async function connectAndGo(router, uuid) {
  await enter(uuid);
  const next = safeNext(router.currentRoute.value.query.next);
  if (next) await router.push(next);
  return next;
}

export async function leave() {
  try {
    localStorage.setItem(OFF, '1');
  } catch {
  }
  wallet.account = null;
  // Wallets cannot be disconnected by a page; MetaMask and some others let it drop its permission.
  try {
    await rpcCall('wallet_revokePermissions', [{ eth_accounts: {} }]);
  } catch {
  }
}

// Only the app's own pages are accepted as a destination after connecting (no open redirect).
export function safeNext(q) {
  if (typeof q !== 'string' || !q.startsWith('/') || q.startsWith('//')) return '';
  const m = q.match(/^\/([a-z]+)(?:[/?#]|$)/);
  return m && needsWallet(m[1]) && !/[\s\\]/.test(q) ? q : '';
}
