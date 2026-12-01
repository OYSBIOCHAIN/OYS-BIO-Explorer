// explorer/lib/xchain.js (the private bridge between other chains, NEAR Intents 1Click) and the page's own check of a
// quote (web/src/lib/xchain-client.js verifyXQuote), against a stand-in 1Click API on a local HTTP server.
//   node --test explorer/test/xchain.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { createXchain } = require('../lib/xchain.js');
const { verifyXQuote, xchainPinMismatch, quoteHash } = await import('../web/src/lib/xchain-client.js');
const { PINS } = await import('../web/src/lib/pins.js');
const { ed25519 } = await import(new URL('../web/node_modules/@noble/curves/esm/ed25519.js', import.meta.url).href);
const { base58 } = await import(new URL('../web/node_modules/@scure/base/lib/esm/index.js', import.meta.url).href);
// the stand-in signs its quotes like 1Click, with a key of its own; the page is given that key as 1Click's
const SIGNER = ed25519.utils.randomPrivateKey();
const TEST_PINS = { 69797: { xchain: { ...PINS[69797].xchain, managerKey: 'ed25519:' + base58.encode(ed25519.getPublicKey(SIGNER)) } } };
const sign = (body) => ({ ...body, signature: 'ed25519:' + base58.encode(ed25519.sign(new TextEncoder().encode(quoteHash(body)), SIGNER)) });
const REG = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'chain', 'mainnet', 'contracts.json'), 'utf8'));

const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const EVM = '0x1111111111111111111111111111111111111111';
let server;
let api;
let X;
let reg;
// the stand-in: what it was asked, what it answers, and tampering switches
const S = { asked: [], quotes: new Map(), memo: false, lossBps: 225, tamper: null, after: null };
const httpError = (code, message) => Object.assign(new Error(message), { code });

before(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    let raw = '';
    for await (const c of req) raw += c;
    if (u.pathname === '/v0/quote') {
      const qr = JSON.parse(raw);
      S.asked.push({ body: qr, key: req.headers['x-api-key'] || null });
      const amount = BigInt(qr.amount);
      const quote = {
        amountIn: qr.amount, amountInUsd: '100.00', amountOut: (amount * 3n).toString(), amountOutUsd: (100 * (1 - S.lossBps / 10000)).toFixed(2), minAmountOut: ((amount * 3n * 99n) / 100n).toString(),
        timeEstimate: 30, deadline: new Date(Date.now() + 3 * 86400e3).toISOString(), timeWhenInactive: new Date(Date.now() + 3 * 86400e3).toISOString(),
      };
      if (!qr.dry) {
        quote.depositAddress = qr.originAsset === 'nep141:sol.omft.near' ? 'GU4x4jpH6z6YnYaksLRKrXxyrVYK2nY6H5DQtd3ihRZy' : '0x' + crypto.randomBytes(20).toString('hex');
        if (S.memo) quote.depositMemo = '12345';
        const stored = { ...qr, ...(S.tamper || {}) };
        S.quotes.set(quote.depositAddress.toLowerCase(), { quoteRequest: stored, quote });
      }
      const body = sign({ timestamp: new Date().toISOString(), quoteRequest: qr, quote });
      // a tampered field after signing (what a dishonest server would hand the page)
      if (S.after) Object.assign(qr.dry ? {} : (S.after.quote ? body.quote : body.quoteRequest), S.after.quote || S.after.request);
      return send(201, { correlationId: 'c', ...body });
    }
    if (u.pathname === '/v0/status') {
      const q = S.quotes.get(String(u.searchParams.get('depositAddress')).toLowerCase());
      if (!q) return send(404, { message: 'not found' });
      return send(200, { status: 'PENDING_DEPOSIT', updatedAt: new Date().toISOString(), swapDetails: { originChainTxHashes: [], destinationChainTxHashes: [] }, quoteResponse: q });
    }
    send(404, { message: 'no' });
  });
  await new Promise((r) => server.listen(32995, '127.0.0.1', r));
  api = 'http://127.0.0.1:32995';
  reg = { xchain: { ...REG.xchain, api: 'https://1click.chaindefuser.com' } };
  // the server talks to the stand-in; the registry's own api stays (the page pins it), so fetch is redirected here
  const fetchImpl = (url, opts) => fetch(String(url).replace('https://1click.chaindefuser.com', api), opts);
  X = createXchain({ NETWORK: 'mainnet', network: { chainId: 69797 }, systemContracts: () => reg, envFor: (n) => (n === 'INTENTS_NEAR_KEY' ? 'test-key' : ''), httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, fetchImpl });
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });

const pageFetch = (url, opts) => fetch(String(url).replace('https://1click.chaindefuser.com', api), opts);
const quote = (b) => X.apiQuote({ body: b });

test('info: the assets of the registry, the fee to the vault, a confidential swap; the page pins match', () => {
  const i = X.apiInfo();
  assert.equal(i.enabled, true);
  assert.equal(i.chainId, 69797);
  assert.equal(i.confidentiality, 'advanced');
  assert.equal(i.feeBps, 200);
  assert.equal(i.feeRecipient, '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c');
  assert.ok(i.assets.length >= 10);
  assert.equal(xchainPinMismatch(i, 69797), null);
  assert.match(xchainPinMismatch({ ...i, feeBps: 100 }, 69797), /service or fee/);
  assert.match(xchainPinMismatch({ ...i, assets: [{ ...i.assets[0], asset: 'nep141:evil.near' }] }, 69797), /not an asset this page knows/);
  assert.match(xchainPinMismatch(i, 1), /no private bridge between chains/);
});

test('estimate: a dry, confidential quote with OysBio\'s fee and the partner key; never a deposit address', async () => {
  const e = await X.apiEstimate({}, new URLSearchParams({ from: 'base-eth', to: 'sol', amount: '50000000000000000' }));
  const a = S.asked.at(-1);
  assert.equal(a.body.dry, true);
  assert.equal(a.body.confidentiality, 'advanced');
  assert.deepEqual(a.body.appFees, [{ recipient: '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c', fee: 200 }]);
  assert.equal(a.key, 'test-key');
  assert.equal(e.lossBps, 225);
  assert.equal(e.tooLow, false);
  assert.equal(e.depositAddress, undefined);
});

test('quote: checked addresses of each side, a live quote, refused when it needs a memo or loses too much', async () => {
  await assert.rejects(quote({ from: 'base-eth', to: 'doge', amount: '1000', recipient: EVM, refundTo: EVM }), /recipient must be an address on Dogecoin/);
  await assert.rejects(quote({ from: 'doge', to: 'base-eth', amount: '1000', recipient: EVM, refundTo: EVM }), /refundTo must be an address on Dogecoin/);
  await assert.rejects(quote({ from: 'sol', to: 'sol', amount: '1000', recipient: SOL, refundTo: SOL }), /same asset/);
  await assert.rejects(quote({ from: 'nope', to: 'sol', amount: '1000', recipient: SOL, refundTo: SOL }), /from and to must be among/);
  const q = await quote({ from: 'base-eth', to: 'sol', amount: '50000000000000000', recipient: SOL, refundTo: EVM });
  assert.match(q.depositAddress, /^0x[0-9a-f]{40}$/);
  assert.equal(q.recipient, SOL);
  assert.equal(S.asked.at(-1).body.dry, false);
  S.memo = true;
  try { await assert.rejects(quote({ from: 'base-eth', to: 'sol', amount: '5', recipient: SOL, refundTo: EVM }), /memo/); } finally { S.memo = false; }
  S.lossBps = 800;
  try { await assert.rejects(quote({ from: 'base-eth', to: 'doge', amount: '5', recipient: 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L', refundTo: EVM }), /would lose 8\.00%/); } finally { S.lossBps = 225; }
});

test('the page checks the 1Click signature and every signed field: accepted as asked, refused when anything differs', async () => {
  const want = { from: 'sol', to: 'base-eth', amount: '1000000000', recipient: EVM, refundTo: SOL };
  const q = await quote(want);
  assert.equal(q.depositAddress, 'GU4x4jpH6z6YnYaksLRKrXxyrVYK2nY6H5DQtd3ihRZy');
  const v = verifyXQuote(q.signed, 69797, want, { pins: TEST_PINS });
  assert.equal(v.depositAddress, q.depositAddress);
  assert.equal(v.amountOut, '3000000000');
  assert.equal(v.lossBps, 225);
  // 1Click's real key does not accept the stand-in's signature
  assert.throws(() => verifyXQuote(q.signed, 69797, want), /signature/);
  assert.throws(() => verifyXQuote(q.signed, 69797, { ...want, recipient: '0x2222222222222222222222222222222222222222' }, { pins: TEST_PINS }), /recipient/);
  assert.throws(() => verifyXQuote(q.signed, 69797, { ...want, amount: '999' }, { pins: TEST_PINS }), /amount/);
  assert.throws(() => verifyXQuote(q.signed, 69797, { ...want, refundTo: 'GU4x4jpH6z6YnYaksLRKrXxyrVYK2nY6H5DQtd3ihRZz' }, { pins: TEST_PINS }), /refund address/);
  // a server that changes a signed field after 1Click signed it: the signature no longer holds
  for (const after of [{ quote: { depositAddress: '0x' + '4'.repeat(40) } }, { request: { recipient: '0x' + '5'.repeat(40) } }, { quote: { amountOut: '9999999999' } }]) {
    S.after = after;
    try {
      const w = { from: 'base-eth', to: 'sol', amount: '7000', recipient: SOL, refundTo: EVM };
      const t = await quote(w).catch((e) => ({ error: e }));
      if (t.error) { assert.match(t.error.message, /answered for another/); continue; }
      assert.throws(() => verifyXQuote(t.signed, 69797, w, { pins: TEST_PINS }), /signature/);
    } finally {
      S.after = null;
    }
  }
  // an honest signature for another asset is still refused
  const t2 = await quote({ from: 'base-eth', to: 'arb-eth', amount: '7000', recipient: EVM, refundTo: EVM });
  assert.throws(() => verifyXQuote(t2.signed, 69797, { from: 'base-eth', to: 'sol', amount: '7000', recipient: EVM, refundTo: EVM }, { pins: TEST_PINS }), /assets/);
});

test('standard bridge: NEAR Intents without the confidential setting (same fee and key); off when the registry leaves it out', async () => {
  assert.deepEqual(X.apiInfo().standard, { routers: ['relay', 'across', 'debridge', 'near'] });
  const e = await X.apiEstimate({}, new URLSearchParams({ from: 'base-eth', to: 'arb-eth', amount: '50000000000000000', private: '0' }));
  const a = S.asked.at(-1);
  assert.equal(a.body.confidentiality, undefined);
  assert.deepEqual(a.body.appFees, [{ recipient: '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c', fee: 200 }]);
  assert.equal(a.key, 'test-key');
  assert.equal(e.private, false);
  const want = { from: 'base-eth', to: 'sol', amount: '6000', recipient: SOL, refundTo: EVM, private: false };
  const q = await quote(want);
  assert.equal(S.asked.at(-1).body.confidentiality, undefined);
  assert.equal(verifyXQuote(q.signed, 69797, want, { pins: TEST_PINS }).depositAddress, q.depositAddress, 'the page checks it as for the private bridge');
  // private stays the default
  await quote({ ...want, private: undefined });
  assert.equal(S.asked.at(-1).body.confidentiality, 'advanced');
  const keep = reg.xchain;
  reg.xchain = { ...keep, standard: { status: 'live', routers: ['relay'] } };
  try {
    await assert.rejects(quote(want), /standard bridge through NEAR Intents is not open/);
    assert.deepEqual(X.apiInfo().standard, { routers: ['relay'] });
    reg.xchain = { ...keep, standard: undefined };
    assert.deepEqual(X.apiInfo().standard, { routers: [] });
  } finally {
    reg.xchain = keep;
  }
});

test('status: passed on from 1Click; nothing when the section is switched off', async () => {
  const q = await quote({ from: 'base-eth', to: 'sol', amount: '4000', recipient: SOL, refundTo: EVM });
  const s = await X.apiStatus({}, new URLSearchParams({ depositAddress: q.depositAddress }));
  assert.equal(s.status, 'PENDING_DEPOSIT');
  const keep = reg.xchain;
  reg.xchain = { ...keep, status: 'off' };
  try {
    assert.equal(X.apiInfo().enabled, false);
    await assert.rejects(quote({ from: 'base-eth', to: 'sol', amount: '4000', recipient: SOL, refundTo: EVM }), /not open/);
  } finally {
    reg.xchain = keep;
  }
});
