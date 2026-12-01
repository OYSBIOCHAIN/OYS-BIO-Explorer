// explorer/lib/intents.js beyond Base: a private bridge transfer to a chain the OysBio bridge does not reach goes from
// the OysBio deposit address over the bridge to a remote deposit address on Base (OysBioRemoteDeposits) and on through
// Across. On one local chain standing in for both OysBio Chain and Base, with the real deposit contracts, stand-ins for
// the warp route, the Across SpokePool and the Across API (a local HTTP server), and the bridge delivery done by hand.
//   node --test explorer/test/intents-beyond.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { parseEther, maxUint256, getAddress, pad } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const { createIntents } = require('../lib/intents.js');
const { startChain } = await import(new URL(`file:///${path.join(REPO, 'contracts', 'test', 'devchain.mjs').replace(/\\/g, '/')}`).href);
const art = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'vendor', 'uniswap-v2', `${n}.json`), 'utf8'));

let C, W, U, F, X, K, I, reg, Router, across, acrossUrl;
const A = {};
const delivered = new Set();
const DOMAIN = 8453; // the Hyperlane domain of "Base"
const HOME = 69797;
const RH = 4663;
const RH_WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
const S = art('SimpleToken');
const RD = art('OysBioRemoteDeposits');
const SPOKE = art('MockSpokePool');
// what the stand-in Across API answers: its fee, and the state of each deposit by the transaction that made it
const ACX = { feeBps: 30n, tooLow: false, minDeposit: parseEther('0.0003'), status: new Map(), calls: [] };
const BTC_RE = '^(bc1[a-z0-9]{25,87}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$';
const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
// the stand-in NEAR Intents: per destination asset a rate (out = amount * num / den) and the share lost on the way
const NX = {
  assets: {
    'nep141:btc.omft.near': { re: BTC_RE, rateNum: 28n, rateDen: 10n ** 13n, lossBps: 80 },
    'nep141:hood.omft.near': { re: '^0x[0-9a-fA-F]{40}$', rateNum: 1n, rateDen: 1n, lossBps: 2000 },
  },
  quotes: new Map(), status: new Map(), submitted: [], calls: [], inactive: null,
};

async function deploy(a, args = []) {
  const hash = await W.deployContract({ abi: a.abi, bytecode: a.bytecode, args, gas: 8_000_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress.toLowerCase();
}
async function write(address, abi, functionName, args = [], { wallet = W, value = 0n } = {}) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, value, gas: 5_000_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', functionName);
  return r;
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const rpc = async (method, params = []) => {
  const r = await fetch(C.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
};
const httpError = (code, message) => Object.assign(new Error(message), { code });
const quote = (b) => I.apiQuote({ body: b });
const pay = async (wallet, to, value) => C.pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to, value }) });
const block = () => pay(X, X.account.address, 0n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function untilStatus(dep, want, tries = 30, between = null) {
  let s;
  for (let i = 0; i < tries; i++) {
    await I.tick();
    s = I.apiStatus(dep);
    if (want(s)) return s;
    if (between) await between(s);
    await block();
  }
  return s;
}
const bridgeOut = { tokenIn: null, tokenOut: null, action: 'bridge' };

before(async () => {
  C = await startChain({ port: 32980, accounts: 5 });
  [W, U, F, X, K] = C.wallets;
  const [WOYS, Factory] = ['WOYS', 'UniswapV2Factory'].map(ven);
  Router = ven('UniswapV2Router02');
  // OysBio side: the DeFi router (unused by a same-token transfer), the synthetic warp route, a privacy pool stand-in
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.warp = await deploy(art('MockWarpRoute'), [DOMAIN]);
  A.pool = await deploy(art('MockShieldPool'));
  A.entry = await deploy(art('MockShieldEntrypoint'), [A.pool, parseEther('0.001')]);
  A.rd = await deploy(art('OysBioRouterDeposits'), [A.router, A.entry, A.pool]);
  // "Base": WETH, the Across SpokePool, the native warp route, the remote deposit factory
  A.weth = await deploy(WOYS);
  A.spoke = await deploy(SPOKE, [A.weth]);
  A.nwarp = await deploy(art('MockNativeWarp'), [HOME]);
  A.remote = await deploy(RD, [A.spoke, A.nwarp, HOME]);
  A.contract = await deploy(S, ['Not a wallet', 'NW']);
  bridgeOut.tokenIn = A.warp;
  bridgeOut.tokenOut = A.warp;

  across = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    ACX.calls.push(u.pathname);
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)); };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    // the stand-in NEAR Intents 1Click API: quotes at a fixed rate less NX.lossBps, a deposit address per live quote
    if (u.pathname === '/v0/quote' && req.method === 'POST') {
      const qr = JSON.parse(raw);
      const amount = BigInt(qr.amount);
      const d = NX.assets[qr.destinationAsset];
      if (!d) return send(400, { message: 'destinationAsset is not supported' });
      if (!new RegExp(d.re).test(qr.recipient)) return send(400, { message: 'recipient is not valid' });
      const loss = BigInt(d.lossBps);
      const out = (((amount * d.rateNum) / d.rateDen) * (10000n - loss)) / 10000n;
      const inUsd = (Number(amount) / 1e18) * 1650;
      const quote = {
        amountIn: qr.amount, amountInUsd: inUsd.toFixed(6), minAmountIn: qr.amount, amountOut: out.toString(), amountOutUsd: (inUsd * (1 - Number(loss) / 10000)).toFixed(6),
        minAmountOut: ((out * 99n) / 100n).toString(), timeEstimate: 30, deadline: NX.inactive || new Date(Date.now() + 3 * 86400e3).toISOString(),
        timeWhenInactive: NX.inactive || new Date(Date.now() + 3 * 86400e3).toISOString(),
      };
      if (!qr.dry) {
        quote.depositAddress = '0x' + crypto.randomBytes(20).toString('hex');
        NX.quotes.set(quote.depositAddress.toLowerCase(), { quoteRequest: { ...qr, appFees: [], virtualChainRecipient: null, virtualChainRefundRecipient: null }, quote });
      }
      NX.calls.push(qr.dry ? 'dry' : 'live');
      return send(201, { correlationId: 'c-' + NX.calls.length, timestamp: new Date().toISOString(), signature: 'ed25519:x', quoteRequest: qr, quote });
    }
    if (u.pathname === '/v0/status') {
      const k = String(u.searchParams.get('depositAddress')).toLowerCase();
      const qd = NX.quotes.get(k);
      if (!qd) return send(404, { message: 'not found' });
      const st = NX.status.get(k) || { status: 'PENDING_DEPOSIT', swapDetails: { destinationChainTxHashes: [] } };
      return send(200, { status: st.status, correlationId: 'c', updatedAt: new Date().toISOString(), swapDetails: st.swapDetails, quoteResponse: qd });
    }
    if (u.pathname === '/v0/deposit/submit' && req.method === 'POST') {
      NX.submitted.push(JSON.parse(raw));
      return send(200, { ok: true });
    }
    if (u.pathname === '/suggested-fees') {
      const amount = BigInt(u.searchParams.get('amount'));
      const fee = (amount * ACX.feeBps) / 10000n;
      const t = Math.floor(Date.now() / 1000) - 5;
      return send(200, {
        outputAmount: (amount - fee).toString(), totalRelayFee: { total: fee.toString(), pct: '0' }, timestamp: String(t), fillDeadline: String(t + 7200),
        exclusiveRelayer: '0x0000000000000000000000000000000000000000', exclusivityDeadline: 0, isAmountTooLow: ACX.tooLow, estimatedFillTimeSec: 2,
        limits: { minDeposit: ACX.minDeposit.toString(), maxDepositInstant: parseEther('50').toString() }, spokePoolAddress: A.spoke,
      });
    }
    if (u.pathname === '/deposit/status') {
      const s = ACX.status.get(String(u.searchParams.get('depositTxHash')).toLowerCase());
      return s ? send(200, s) : send(404, { error: 'DepositNotFoundException', message: 'Deposit not found' });
    }
    send(404, { error: 'not found' });
  });
  await new Promise((r) => across.listen(32990, '127.0.0.1', r));
  acrossUrl = 'http://127.0.0.1:32990';

  const chainId = await C.pub.getChainId();
  const bridge = {
    apiMessage: async (id) => ({ delivered: delivered.has(id), deliveredTx: delivered.has(id) ? '0x' + 'dd'.repeat(32) : null }),
    remoteCode: async () => '0x',
    remoteRpc: rpc, // "Base" is the same local chain
  };
  reg = {
    intents: {
      status: 'live', mode: 'router', deposits: A.rd, router: A.router, wrappedNative: A.woys, solver: K.account.address, quoteTtlSec: 1800,
      tokens: [{ address: 'native', symbol: 'OYS', decimals: 18 }, { address: A.warp, symbol: 'ETH', decimals: 18, bridged: true, minAmount: parseEther('0.002').toString() }],
      bridge: { route: A.warp, destination: DOMAIN, name: 'Base' }, privacy: { entrypoint: A.entry, pool: A.pool, minimumDeposit: parseEther('0.001').toString() },
      remote: {
        chainId, domain: DOMAIN, name: 'Base', deposits: A.remote, spokePool: A.spoke, wrappedNative: A.weth, warp: A.nwarp, homeDomain: HOME, acrossApi: acrossUrl,
        chains: [{ chainId: RH, name: 'Robinhood Chain', spokePool: '0xD29C85F15DF544bA632C9E25829fd29d767d7978', wrappedNative: RH_WETH, explorer: 'https://explorer.example' }],
        near: {
          api: acrossUrl, originAsset: 'nep141:base.omft.near',
          destinations: [
            { id: 'btc', name: 'Bitcoin', asset: 'nep141:btc.omft.near', symbol: 'BTC', decimals: 8, txUrl: 'https://mempool.space/tx/', addressRe: BTC_RE, sample: BTC_ADDR, addressHint: 'bc1…, 1… or 3…' },
            { id: 'hood', chainId: RH, name: 'Robinhood Chain', asset: 'nep141:hood.omft.near', symbol: 'ETH', decimals: 18, addressRe: '^0x[0-9a-fA-F]{40}$' },
          ],
        },
      },
    },
  };
  I = createIntents({
    NETWORK: 'testnet', network: { chainId, symbol: 'OYS', testnet: true, name: 'test' }, ROOT: REPO, db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => reg, envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap: { apiInfo: async () => ({ enabled: false }) }, bridge,
    solverKey: C.keys[4],
  });
});
after(async () => {
  if (across) await new Promise((r) => across.close(r));
  if (C) await C.stop();
});

const routeFee = (q) => I.apiRouteFee(new URLSearchParams(q));

test('info: the far chains and the router are named; the route fee comes from Across', async () => {
  const i = await I.apiInfo();
  assert.equal(i.enabled, true);
  assert.equal(i.remote.deposits, A.remote);
  assert.deepEqual(i.remote.chains.map((x) => x.id), [String(RH), 'btc']);
  assert.deepEqual(i.remote.chains.map((x) => x.routers.join('+')), ['Across+NEAR Intents', 'NEAR Intents']);
  assert.equal(i.remote.router, 'Across or NEAR Intents');
  const f = await routeFee({ chainId: String(RH), amount: parseEther('0.01').toString() });
  assert.equal(f.outputAmount, (parseEther('0.01') * 9970n / 10000n).toString());
  assert.equal(f.feeBps, 30);
  assert.equal(f.tooLow, false);
  await assert.rejects(routeFee({ chainId: '1', amount: '1000' }), /chainId must be one of/);
});

test('out to Robinhood Chain: OysBio deposit address -> bridge -> remote deposit address on Base -> Across, as the terms say', async () => {
  const amount = parseEther('0.01');
  const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: F.account.address, refundTo: F.account.address, chainId: RH });
  assert.ok(q.remote, 'the quote has a leg beyond Base');
  const rt = q.remote.terms;
  // the remote deposit address is the factory's for these terms, and the OysBio side bridges to it
  const terms = { ...rt, minAmountIn: BigInt(rt.minAmountIn), destinationChainId: BigInt(rt.destinationChainId), minAmountOut: BigInt(rt.minAmountOut), deadline: BigInt(rt.deadline) };
  assert.equal(q.remote.depositAddress, (await read(A.remote, RD.abi, 'addressOf', [terms])).toLowerCase());
  assert.equal(q.terms.remoteRecipient, pad(q.remote.depositAddress, { size: 32 }));
  assert.equal(Number(q.terms.destination), DOMAIN);
  assert.equal(rt.action, 0);
  assert.equal(BigInt(rt.destinationChainId), BigInt(RH));
  assert.equal(rt.recipient, getAddress(F.account.address));
  assert.equal(rt.outputToken, getAddress(RH_WETH));
  assert.equal(rt.refundTo, getAddress(F.account.address));
  assert.equal(BigInt(rt.minAmountIn), amount, 'all of it reaches Base');
  assert.equal(BigInt(q.remote.amountOut), amount * 9970n / 10000n);
  assert.equal(BigInt(rt.minAmountOut), (amount * 9970n / 10000n) * 9900n / 10000n, 'less the slippage');
  assert.ok(Number(rt.deadline) >= Number(q.deadline) + 3600, 'the Base side stays open an hour after the OysBio side');

  // the private withdrawal pays the bridged ETH to the OysBio deposit address
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [q.depositAddress, amount]);
  let s = await untilStatus(q.depositAddress, (x) => x.step === 'bridging');
  assert.equal(s.status, 'PROCESSING', s.reason);
  assert.ok(s.messageId);
  // nothing on Base yet: it waits for the delivery
  s = await untilStatus(q.depositAddress, () => false, 2);
  assert.equal(s.step, 'bridging');
  // the bridge delivers the ETH on Base
  delivered.add(s.messageId);
  await pay(W, q.remote.depositAddress, amount);
  const n0 = await read(A.spoke, SPOKE.abi, 'count');
  s = await untilStatus(q.depositAddress, (x) => x.step === 'relaying');
  assert.equal(s.step, 'relaying', s.reason);
  assert.ok(s.remote.tx);
  assert.equal(await read(A.spoke, SPOKE.abi, 'count'), n0 + 1n, 'one Across deposit');
  const d = await read(A.spoke, SPOKE.abi, 'last');
  assert.equal(d.depositor, getAddress(F.account.address), 'Across pays an unfilled deposit back to the refund address');
  assert.equal(d.recipient, getAddress(F.account.address));
  assert.equal(d.outputToken, getAddress(RH_WETH));
  assert.equal(d.destinationChainId, BigInt(RH));
  assert.equal(d.inputAmount, amount);
  assert.equal(d.outputAmount, amount * 9970n / 10000n);
  assert.ok(Number(d.fillDeadline) <= Math.floor(Date.now() / 1000) + 3600 + 30, 'a short fill window');
  assert.equal(await C.pub.getBalance({ address: q.remote.depositAddress }), 0n, 'nothing stays on Base');
  // Across fills it on Robinhood Chain
  ACX.status.set(s.remote.tx.toLowerCase(), { status: 'filled', fillTx: '0x' + 'ab'.repeat(32) });
  s = await untilStatus(q.depositAddress, (x) => x.status === 'SUCCESS');
  assert.equal(s.status, 'SUCCESS', s.reason);
  assert.equal(s.txs.delivered, '0x' + 'ab'.repeat(32));
  assert.equal(BigInt(s.received), amount * 9970n / 10000n);
});

test('the page checks the leg beyond Base itself: the remote deposit address and every term, against its own pins', async () => {
  const { checkRemoteQuote, remotePinMismatch, remoteDepositAddressOf } = await import('../web/src/lib/intents-client.js');
  const info = await I.apiInfo();
  const chainId = info.chainId;
  const pins = {
    [chainId]: {
      privacy: { entrypoint: A.entry, pool: A.pool },
      intents: { mode: 'router', deposits: A.rd, router: A.router, wrappedNative: A.woys, route: A.warp, destination: DOMAIN },
      remote: {
        chainId: info.remote.chainId, deposits: A.remote, spokePool: A.spoke, wrappedNative: A.weth, warp: A.nwarp, homeDomain: HOME, near: { api: acrossUrl, originAsset: 'nep141:base.omft.near' },
        chains: { [RH]: { wrappedNative: RH_WETH.toLowerCase(), near: 'nep141:hood.omft.near' }, btc: { near: 'nep141:btc.omft.near', re: BTC_RE } },
      },
    },
  };
  assert.equal(remotePinMismatch(info, pins), null);
  const amount = parseEther('0.01');
  const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: F.account.address, refundTo: F.account.address, chainId: RH, dry: true });
  const want = { tokenIn: A.warp, tokenOut: A.warp, chainId: RH, recipient: F.account.address, refundTo: F.account.address, amountIn: amount.toString(), minOut: (amount * 9700n / 10000n).toString() };
  assert.equal(checkRemoteQuote(q, info, want, pins), true);
  const tamper = (patch, re) => {
    const t = { ...q.remote.terms, ...patch };
    const bad = { ...q, remote: { ...q.remote, terms: t, depositAddress: remoteDepositAddressOf(t, pins[chainId].remote) } };
    assert.throws(() => checkRemoteQuote(bad, info, want, pins), re);
  };
  tamper({ recipient: X.account.address }, /recipient/);
  tamper({ destinationChainId: '42161' }, /destination chain/);
  tamper({ outputToken: A.weth }, /token received/);
  tamper({ refundTo: X.account.address }, /refund address/);
  tamper({ minAmountOut: (amount * 9000n / 10000n).toString() }, /minimum received/);
  // an address that is not the terms', a factory the page does not know, the OysBio side bridging elsewhere
  assert.throws(() => checkRemoteQuote({ ...q, remote: { ...q.remote, depositAddress: X.account.address.toLowerCase() } }, info, want, pins), /does not belong to the quote/);
  assert.throws(() => checkRemoteQuote({ ...q, remote: { ...q.remote, deposits: A.rd } }, info, want, pins), /another deposit factory on Base/);
  assert.throws(() => checkRemoteQuote({ ...q, terms: { ...q.terms, remoteRecipient: pad(F.account.address.toLowerCase(), { size: 32 }) } }, info, want, pins), /deposit address does not belong|recipient/);
  assert.match(remotePinMismatch({ ...info, remote: { ...info.remote, spokePool: A.rd } }, pins), /spokePool/);
  assert.match(remotePinMismatch(info, {}), /no route beyond the bridge/);
});

test('out: refused for an unknown chain, a swap on the way, a refund address that is a contract on Base, a fee above the limit, too small an amount', async () => {
  const base = { ...bridgeOut, amountIn: parseEther('0.01').toString(), recipient: F.account.address, refundTo: F.account.address };
  await assert.rejects(quote({ ...base, chainId: 1 }), /chainId must be one of/);
  await assert.rejects(quote({ ...base, tokenIn: 'native', amountIn: parseEther('100').toString(), chainId: RH }), /no swap on the way/);
  await assert.rejects(quote({ ...base, chainId: RH, remoteRefundTo: A.contract }), /is a contract on Base/);
  await assert.rejects(quote({ ...base, recipient: A.contract, refundTo: F.account.address, chainId: RH }), /is a contract on Base/);
  ACX.feeBps = 150n;
  await assert.rejects(quote({ ...base, chainId: RH }), /would take 1\.50% of this amount/);
  ACX.feeBps = 30n;
  ACX.tooLow = true;
  await assert.rejects(quote({ ...base, chainId: RH }), /Too small for the router/);
  ACX.tooLow = false;
  // without chainId (or with Base's) it is the plain bridge transfer to Base
  const q = await quote({ ...base, chainId: DOMAIN });
  assert.equal(q.remote, undefined);
  assert.equal(q.terms.remoteRecipient, pad(F.account.address.toLowerCase(), { size: 32 }));
});

test('out: while Across offers less than the minimum it waits; past the Base deadline the ETH goes to the refund address there', async () => {
  reg.intents.remote.extraSec = 4;
  reg.intents.quoteTtlSec = 6;
  try {
    const amount = parseEther('0.005');
    const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: F.account.address, refundTo: F.account.address, remoteRefundTo: U.account.address, chainId: RH });
    assert.equal(q.remote.terms.refundTo, getAddress(U.account.address));
    await write(A.warp, art('MockWarpRoute').abi, 'mint', [q.depositAddress, amount]);
    let s = await untilStatus(q.depositAddress, (x) => x.step === 'bridging');
    delivered.add(s.messageId);
    await pay(W, q.remote.depositAddress, amount);
    ACX.feeBps = 200n; // now Across wants 2%: below the quote's minimum
    s = await untilStatus(q.depositAddress, (x) => x.step === 'forwarding' && /less than the quoted minimum/.test(x.reason || ''));
    assert.match(s.reason, /less than the quoted minimum/);
    const u0 = await C.pub.getBalance({ address: U.account.address });
    s = await untilStatus(q.depositAddress, (x) => x.status === 'REFUNDED', 40, () => sleep(1000));
    assert.equal(s.status, 'REFUNDED', s.reason);
    assert.match(s.reason, /went to .* on Base/);
    assert.equal((await C.pub.getBalance({ address: U.account.address })) - u0, amount, 'all of it to the refund address on Base');
  } finally {
    ACX.feeBps = 30n;
    delete reg.intents.remote.extraSec;
    reg.intents.quoteTtlSec = 1800;
  }
});

test('out: an Across deposit that expires unfilled ends as refunded (Across pays the refund address on Base)', async () => {
  const amount = parseEther('0.004');
  const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: F.account.address, refundTo: F.account.address, chainId: RH });
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [q.depositAddress, amount]);
  let s = await untilStatus(q.depositAddress, (x) => x.step === 'bridging');
  delivered.add(s.messageId);
  await pay(W, q.remote.depositAddress, amount);
  s = await untilStatus(q.depositAddress, (x) => x.step === 'relaying');
  ACX.status.set(s.remote.tx.toLowerCase(), { status: 'expired', fillTx: null, depositRefundTxHash: '0x' + 'cd'.repeat(32) });
  s = await untilStatus(q.depositAddress, (x) => x.status === 'REFUNDED');
  assert.equal(s.status, 'REFUNDED');
  assert.equal(s.txs.refund, '0x' + 'cd'.repeat(32));
  assert.match(s.reason, /Across did not fill it in time/);
  const m = await I.metrics();
  assert.ok(m.remoteGas == null || m.remoteGas > 0);
});

// ---- the second router: NEAR Intents ----
const pinsFor = (info) => ({
  [info.chainId]: {
    privacy: { entrypoint: A.entry, pool: A.pool },
    intents: { mode: 'router', deposits: A.rd, router: A.router, wrappedNative: A.woys, route: A.warp, destination: DOMAIN },
    remote: {
      chainId: info.remote.chainId, deposits: A.remote, spokePool: A.spoke, wrappedNative: A.weth, warp: A.nwarp, homeDomain: HOME, near: { api: acrossUrl, originAsset: 'nep141:base.omft.near' },
      chains: { [RH]: { wrappedNative: RH_WETH.toLowerCase(), near: 'nep141:hood.omft.near' }, btc: { near: 'nep141:btc.omft.near', re: BTC_RE } },
    },
  },
});

test('NEAR Intents to Bitcoin: a live 1Click quote, the remote deposit address pays its deposit address on Base, SUCCESS from 1Click', async () => {
  const amount = parseEther('0.01');
  const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: BTC_ADDR, refundTo: F.account.address, remoteRefundTo: U.account.address, chainId: 'btc' });
  assert.equal(q.remote.router, 'NEAR Intents');
  assert.equal(q.remote.symbol, 'BTC');
  assert.equal(q.remote.decimals, 8);
  const rt = q.remote.terms;
  assert.equal(rt.action, 2, 'PAY');
  assert.equal(rt.recipient.toLowerCase(), q.remote.near.depositAddress);
  assert.equal(rt.refundTo, getAddress(U.account.address));
  assert.equal(BigInt(rt.minAmountIn), amount);
  assert.equal(q.remote.amountOut, (((amount * 28n) / 10n ** 13n) * 9920n / 10000n).toString(), 'what 1Click quoted, in satoshi');
  // the page: the terms against its pins, then the quote with NEAR Intents itself
  const { checkRemoteQuote, verifyNearQuote } = await import('../web/src/lib/intents-client.js');
  const info = await I.apiInfo();
  const pins = pinsFor(info);
  const want = { tokenIn: A.warp, tokenOut: A.warp, id: 'btc', recipient: BTC_ADDR, refundTo: F.account.address, remoteRefundTo: U.account.address, amountIn: amount.toString(), minOut: '1' };
  assert.equal(checkRemoteQuote(q, info, want, pins), true);
  const v = await verifyNearQuote(q, info, want, { pins });
  assert.equal(v.amountOut, q.remote.amountOut);
  assert.equal(v.lossBps, 80);
  await assert.rejects(verifyNearQuote(q, info, { ...want, recipient: 'bc1qnotthesameaddressxxxxxxxxxxxxxxxxxxxxxx' }, { pins }), /recipient/);
  await assert.rejects(verifyNearQuote(q, info, { ...want, remoteRefundTo: X.account.address }, { pins }), /refund address/);
  await assert.rejects(verifyNearQuote(q, info, want, { pins, maxLossBps: 50 }), /lost on the way/);
  // the flow
  const nearDep = q.remote.near.depositAddress;
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [q.depositAddress, amount]);
  let s = await untilStatus(q.depositAddress, (x) => x.step === 'bridging');
  delivered.add(s.messageId);
  await pay(W, q.remote.depositAddress, amount);
  s = await untilStatus(q.depositAddress, (x) => x.step === 'relaying');
  assert.equal(s.step, 'relaying', s.reason);
  assert.equal(await C.pub.getBalance({ address: nearDep }), amount, 'all of it at the NEAR Intents deposit address');
  assert.equal(await C.pub.getBalance({ address: q.remote.depositAddress }), 0n);
  assert.ok(NX.submitted.some((x) => x.depositAddress === nearDep && x.txHash === s.remote.tx), 'the deposit transaction was told to 1Click');
  assert.equal(s.remote.router, 'NEAR Intents');
  NX.status.set(nearDep, { status: 'SUCCESS', swapDetails: { amountOut: '2770000', destinationChainTxHashes: [{ hash: 'f'.repeat(64) }] } });
  s = await untilStatus(q.depositAddress, (x) => x.status === 'SUCCESS');
  assert.equal(s.status, 'SUCCESS', s.reason);
  assert.equal(s.txs.delivered, 'f'.repeat(64));
  assert.equal(s.received, '2770000');
});

test('Robinhood Chain: both routers quote; the one that delivers more wins', async () => {
  const amount = parseEther('0.01');
  const base = { ...bridgeOut, amountIn: amount.toString(), recipient: F.account.address, refundTo: F.account.address, chainId: RH };
  NX.assets['nep141:hood.omft.near'].lossBps = 10; // NEAR: 0.10% lost; Across: 0.30%
  try {
    const q1 = await quote(base);
    assert.equal(q1.remote.router, 'NEAR Intents');
    assert.equal(q1.remote.terms.action, 2);
    NX.assets['nep141:hood.omft.near'].lossBps = 50; // now Across delivers more
    const q2 = await quote(base);
    assert.equal(q2.remote.router, 'Across');
    assert.equal(q2.remote.terms.action, 0);
    const f = await routeFee({ chainId: String(RH), amount: amount.toString() });
    assert.equal(f.router, 'Across');
    NX.assets['nep141:hood.omft.near'].lossBps = 10;
    assert.equal((await routeFee({ chainId: String(RH), amount: (amount + 1n).toString() })).router, 'NEAR Intents');
  } finally {
    NX.assets['nep141:hood.omft.near'].lossBps = 2000;
  }
});

test('NEAR Intents: refused for an address of the wrong form, without a refund address on Base, or when too much is lost', async () => {
  const base = { ...bridgeOut, amountIn: parseEther('0.01').toString(), refundTo: F.account.address, remoteRefundTo: U.account.address, chainId: 'btc' };
  await assert.rejects(quote({ ...base, recipient: F.account.address }), /recipient must be an address on Bitcoin/);
  await assert.rejects(quote({ ...base, recipient: BTC_ADDR, remoteRefundTo: undefined }), /remoteRefundTo must be an address on Base/);
  NX.assets['nep141:btc.omft.near'].lossBps = 700;
  try {
    await assert.rejects(quote({ ...base, recipient: BTC_ADDR }), /would take 7\.00% of this amount/);
  } finally {
    NX.assets['nep141:btc.omft.near'].lossBps = 80;
  }
});

test('NEAR Intents: a refund by 1Click ends as refunded; an ended quote is never paid and goes back on Base', async () => {
  const amount = parseEther('0.005');
  const q = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: BTC_ADDR, refundTo: F.account.address, remoteRefundTo: U.account.address, chainId: 'btc' });
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [q.depositAddress, amount]);
  let s = await untilStatus(q.depositAddress, (x) => x.step === 'bridging');
  delivered.add(s.messageId);
  await pay(W, q.remote.depositAddress, amount);
  s = await untilStatus(q.depositAddress, (x) => x.step === 'relaying');
  NX.status.set(q.remote.near.depositAddress, { status: 'REFUNDED', swapDetails: { refundReason: 'price moved', destinationChainTxHashes: [] } });
  s = await untilStatus(q.depositAddress, (x) => x.status === 'REFUNDED');
  assert.equal(s.status, 'REFUNDED');
  assert.match(s.reason, /NEAR Intents could not complete it and paid it back to .* on Base \(price moved\)/);

  // a quote whose deposit address goes inactive before the transfer reaches Base: nothing is paid there
  reg.intents.remote.extraSec = 4;
  reg.intents.quoteTtlSec = 6;
  try {
    const q2 = await quote({ ...bridgeOut, amountIn: amount.toString(), recipient: BTC_ADDR, refundTo: F.account.address, remoteRefundTo: U.account.address, chainId: 'btc' });
    // as if 1Click had said the address goes inactive already
    const row = I.db.prepare('SELECT remote_info FROM intents_quotes WHERE deposit = ?').get(q2.depositAddress);
    const info2 = JSON.parse(row.remote_info);
    info2.near.inactiveAt = 1;
    I.db.prepare('UPDATE intents_quotes SET remote_info = ? WHERE deposit = ?').run(JSON.stringify(info2), q2.depositAddress);
    await write(A.warp, art('MockWarpRoute').abi, 'mint', [q2.depositAddress, amount]);
    let s2 = await untilStatus(q2.depositAddress, (x) => x.step === 'bridging');
    delivered.add(s2.messageId);
    await pay(W, q2.remote.depositAddress, amount);
    s2 = await untilStatus(q2.depositAddress, (x) => /quote has ended/.test(x.reason || ''));
    assert.match(s2.reason, /The NEAR Intents quote has ended/);
    assert.equal(await C.pub.getBalance({ address: q2.remote.near.depositAddress }), 0n, 'nothing paid to the ended quote');
    const u0 = await C.pub.getBalance({ address: U.account.address });
    s2 = await untilStatus(q2.depositAddress, (x) => x.status === 'REFUNDED', 40, () => sleep(1000));
    assert.equal(s2.status, 'REFUNDED', s2.reason);
    assert.equal((await C.pub.getBalance({ address: U.account.address })) - u0, amount);
  } finally {
    delete reg.intents.remote.extraSec;
    reg.intents.quoteTtlSec = 1800;
  }
});
