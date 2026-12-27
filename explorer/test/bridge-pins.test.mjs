// Audit continuous-20261222 BR1 and BR7: the Hyperlane bridge page builds its chain and contracts from pins
// (web/src/lib/pins.js HYPERLANE) and refuses when /api/bridge names anything else or a fee above the cap; the private
// bridge refuses a quote asked with a wide slippage or a minimum far below the amount shown.
//   node --test explorer/test/bridge-pins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HYPERLANE, bridgeMismatch, pinnedBridge, PINS } from '../web/src/lib/pins.js';

const { verifyXQuote, quoteHash, MAX_SLIPPAGE_BPS } = await import('../web/src/lib/xchain-client.js');
const { ed25519 } = await import(new URL('../web/node_modules/@noble/curves/esm/ed25519.js', import.meta.url).href);
const { base58 } = await import(new URL('../web/node_modules/@scure/base/lib/esm/index.js', import.meta.url).href);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const reg = (net) => JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', net, 'contracts.json'), 'utf8'));
const lc = (s) => String(s).toLowerCase();

// what explorer/lib/bridge.js answers on GET /api/bridge, built from the testnet registry
function apiInfo(over = {}) {
  const b = reg('testnet').bridge;
  return {
    enabled: true, chainId: 69798,
    local: { chainId: 69798, mailbox: lc(b.local.mailbox) },
    remote: { chainId: b.remote.chainId, name: b.remote.name, symbol: b.remote.symbol, explorer: b.remote.explorer, mailbox: lc(b.remote.mailbox), walletRpc: b.remote.walletRpc },
    routes: b.routes.map((r) => ({ symbol: r.symbol, kind: r.kind, local: lc(r.local), remote: lc(r.remote), swapBridge: r.swapBridge ? lc(r.swapBridge.address) : null, fee: { in: '0', out: '0' } })),
    ...over,
  };
}

test('BR1 pins: the Hyperlane pins equal each network\'s registry (no bridge on mainnet = no pins)', () => {
  for (const [net, id] of [['mainnet', 69797], ['testnet', 69798]]) {
    const b = reg(net).bridge;
    const live = b && b.status === 'live';
    if (!live) { assert.equal(HYPERLANE[id], null, `${net}: the registry has no live bridge, so the page must not either`); continue; }
    const p = HYPERLANE[id];
    assert.ok(p, `${net}: live bridge without pins`);
    assert.equal(p.localMailbox, lc(b.local.mailbox));
    assert.equal(p.remote.chainId, b.remote.chainId);
    assert.equal(p.remote.mailbox, lc(b.remote.mailbox));
    assert.equal(p.remote.explorer, b.remote.explorer);
    assert.equal(p.remote.walletRpc, b.remote.walletRpc);
    assert.equal(p.routes.length, b.routes.length);
    for (const r of b.routes) {
      const q = p.routes.find((x) => x.local === lc(r.local));
      assert.ok(q, `${net}: route ${r.symbol} not pinned`);
      assert.equal(q.remote, lc(r.remote));
      assert.equal(q.swapBridge, r.swapBridge ? lc(r.swapBridge.address) : null);
    }
  }
  assert.equal(HYPERLANE[69798].remote.chainId, 11155111);
});

test('BR1 bridgeMismatch: the registry answer passes; every changed address, chain or fee is refused', () => {
  assert.equal(bridgeMismatch(69798, apiInfo()), null);
  assert.equal(bridgeMismatch(69797, { enabled: false }), null, 'a closed bridge needs no pins');
  const bad = (info, re, chainId = 69798) => assert.match(String(bridgeMismatch(chainId, info)), re);
  const E = '0x' + 'ee'.repeat(20);
  bad(apiInfo(), /knows no bridge/, 69797);
  bad(apiInfo({ chainId: 69797 }), /names chain/);
  bad(apiInfo({ remote: { ...apiInfo().remote, chainId: 1 } }), /another chain/);
  bad(apiInfo({ remote: { ...apiInfo().remote, mailbox: E } }), /another mailbox/);
  bad(apiInfo({ local: { chainId: 69798, mailbox: E } }), /another mailbox/);
  bad(apiInfo({ routes: [] }), /no route/);
  const route = (o) => apiInfo({ routes: [{ ...apiInfo().routes[0], ...o }] });
  bad(route({ local: E }), /does not know/);
  bad(route({ remote: E }), /does not know/);
  bad(route({ swapBridge: E }), /does not know/);
  bad(route({ fee: { in: 'x', out: '0' } }), /unreadable fee/);
  bad(route({ fee: { in: '0', out: '-1' } }), /above what this page accepts/);
  bad(route({ fee: { in: (BigInt(HYPERLANE[69798].maxFee.in) + 1n).toString(), out: '0' } }), /above what this page accepts/);
  bad(route({ fee: { in: '0', out: (BigInt(HYPERLANE[69798].maxFee.out) + 1n).toString() } }), /above what this page accepts/);
  assert.equal(bridgeMismatch(69798, route({ fee: { in: HYPERLANE[69798].maxFee.in, out: null } })), null, 'exactly the cap, or no fee, is accepted');
});

test('BR1 pinnedBridge: the page uses pinned addresses and chain values, never the server\'s', () => {
  const info = apiInfo();
  // display fields from the server are kept, but chain values come from the pins even if the server's differ in case
  info.remote = { ...info.remote, walletRpc: 'https://evil.example', explorer: 'https://evil.example' };
  const p = pinnedBridge(69798, info);
  assert.equal(p.remote.walletRpc, HYPERLANE[69798].remote.walletRpc);
  assert.equal(p.remote.explorer, HYPERLANE[69798].remote.explorer);
  assert.equal(p.remote.chainId, 11155111);
  assert.equal(p.route.local, HYPERLANE[69798].routes[0].local);
  assert.equal(p.route.swapBridge, HYPERLANE[69798].routes[0].swapBridge);
  assert.equal(pinnedBridge(69797, info), null);
  assert.equal(pinnedBridge(69798, { ...info, routes: [{ ...info.routes[0], local: '0x' + '11'.repeat(20) }] }), null);
});

// ---- BR7: the private bridge's quote ----
const SIGNER = ed25519.utils.randomPrivateKey();
const XPINS = { 69797: { xchain: { ...PINS[69797].xchain, managerKey: Buffer.from(ed25519.getPublicKey(SIGNER)).toString('hex') } } };
const sign = (body) => ({ ...body, signature: 'ed25519:' + base58.encode(ed25519.sign(new TextEncoder().encode(quoteHash(body)), SIGNER)) });
const EVM = '0x1111111111111111111111111111111111111111';
const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const want = { from: 'base-eth', to: 'sol', amount: '50000000000000000', recipient: SOL, refundTo: EVM };
function signedQuote({ slippage = 100, amountOut = '1000000000', minAmountOut = '990000000' } = {}) {
  const a = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../../chain/mainnet/contracts.json', import.meta.url), 'utf8')).xchain.assets.map((x) => [x.id, x.asset]));
  const deadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  return sign({
    timestamp: new Date().toISOString(),
    quoteRequest: { dry: false, swapType: 'EXACT_INPUT', slippageTolerance: slippage, originAsset: a[want.from], depositType: 'ORIGIN_CHAIN', destinationAsset: a[want.to], amount: want.amount, refundTo: EVM, refundType: 'ORIGIN_CHAIN', recipient: SOL, recipientType: 'DESTINATION_CHAIN', deadline },
    quote: { depositAddress: '0x' + '42'.repeat(20), amountIn: want.amount, amountInUsd: '100', amountOut, amountOutUsd: '98', minAmountOut, deadline, timeWhenInactive: deadline, timeEstimate: 30 },
  });
}

test('BR7 private bridge: slippage and minimum received are bounded by the page, not by the server', () => {
  assert.equal(MAX_SLIPPAGE_BPS, 300);
  assert.equal(verifyXQuote(signedQuote(), 69797, want, { pins: XPINS }).minAmountOut, '990000000');
  assert.ok(verifyXQuote(signedQuote({ slippage: 300, minAmountOut: '970000000' }), 69797, want, { pins: XPINS }), 'exactly 3% is accepted');
  assert.throws(() => verifyXQuote(signedQuote({ slippage: 301 }), 69797, want, { pins: XPINS }), /slippage above 3%/);
  assert.throws(() => verifyXQuote(signedQuote({ slippage: 2000 }), 69797, want, { pins: XPINS }), /slippage above 3%/);
  assert.throws(() => verifyXQuote(signedQuote({ slippage: null }), 69797, want, { pins: XPINS }), /slippage/);
  assert.throws(() => verifyXQuote(signedQuote({ minAmountOut: '1000000001' }), 69797, want, { pins: XPINS }), /amount received/);
  assert.throws(() => verifyXQuote(signedQuote({ amountOut: 'lots' }), 69797, want, { pins: XPINS }), /amount received/);
  assert.throws(() => verifyXQuote(signedQuote({ slippage: 100, minAmountOut: '969999999' }), 69797, want, { pins: XPINS }), /minimum more than 3% below/);
});
