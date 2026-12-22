'use strict';
// Which browser origins may POST to this explorer's API from another site (CORS), and to what.
//   - the app host and the DEX host (APP_URL, DEX_URL): every POST except sign-in;
//   - the testnet faucet site (FAUCET_ORIGIN, e.g. https://faucet.oys.bio; 2 December 2026): POST /faucet only.
// A request from the explorer's own host is same-site and needs no CORS answer.

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

function parseFaucetOrigin(value) {
  const v = String(value || '').trim().replace(/\/+$/, '');
  if (!v) return '';
  if (!ORIGIN.test(v)) throw new Error(`FAUCET_ORIGIN must be an https origin without a path, for example https://faucet.oys.bio (got "${value}")`);
  return new URL(v).origin;
}

// origins: the app and DEX origins (any POST); faucetOrigin: '' or the faucet site's origin.
// Returns (req, p) => the origin to answer with, or '' (p is the API path without /api, e.g. '/faucet').
function crossOriginFor({ origins = [], faucetOrigin = '' } = {}) {
  const all = new Set(origins.filter(Boolean));
  return function crossOrigin(req, p) {
    const origin = String(req.headers.origin || '');
    const path = String(p);
    if (!origin || path.startsWith('/auth')) return '';
    const allowed = all.has(origin) || (faucetOrigin && origin === faucetOrigin && path === '/faucet');
    if (!allowed) return '';
    const host = String(req.headers.host || '').toLowerCase();
    return host === new URL(origin).host.toLowerCase() ? '' : origin;
  };
}

// A POST from a page of a host this process also serves (the DEX and NFT hosts, DEX_URL and NFT_URL) to that same host. Such a
// request is same-site, but the sign-in check knows only the explorer and app hosts, so these pages were refused with 403 on the
// Mainnet (internal review of 22 December 2026, EB4). Sign-in stays refused here: it is bound to the explorer and app hosts.
function ownHostFor(origins = []) {
  const all = new Set(origins.filter(Boolean));
  return function ownHost(req, p) {
    const origin = String(req.headers.origin || '');
    if (!all.has(origin) || String(p).startsWith('/auth')) return false;
    return String(req.headers.host || '').toLowerCase() === new URL(origin).host.toLowerCase();
  };
}

// OysBio Wallet's own pages (chrome-extension://<store item>, wallet 0.10.0, Chat inside the wallet window): the chat relay only.
// The relay takes no cookie and carries locked messages that anyone may hand it; the extension reads the answer through its host
// permission, so no CORS answer is given. Every other POST from the wallet stays refused here (its private orders have their own
// route, /api/shielded).
// 23 Dec 2026 (wallet 0.10.8): also /chat/relay-many (group keys and member lists), and the Firefox build of the wallet. Firefox gives
// every install its own random moz-extension://<uuid> origin, so no single origin can be named: any such origin counts, but only
// while a Chrome wallet origin is configured (a server without WALLET_ORIGIN still opens nothing). An extension can only send these
// requests with host permission for this site, which already lets it make them, so this opens nothing a web page could use.
const WALLET_POSTS = new Set(['/chat/relay', '/chat/relay-many']);
const FIREFOX_WALLET = /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// a request from the wallet's own pages; a configured origin that is not an extension's (null, empty, a web site) matches nothing
function fromWalletFor(walletOrigin) {
  const w = String(walletOrigin || '');
  const ok = /^chrome-extension:\/\/[a-p]{32}$/.test(w);
  return (req) => { const o = String(req.headers.origin || ''); return ok && (o === w || FIREFOX_WALLET.test(o)); };
}
function walletPostFor(walletOrigin) {
  const from = fromWalletFor(walletOrigin);
  return (req, p) => from(req) && WALLET_POSTS.has(String(p));
}

module.exports = { crossOriginFor, ownHostFor, parseFaucetOrigin, walletPostFor, fromWalletFor };
