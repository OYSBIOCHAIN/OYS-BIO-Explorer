// explorer/lib/intents.js in router mode against the real contracts on a local OysBio chain: OysBioRouterDeposits
// (deposit addresses that swap through the OysBio DeFi pools themselves), the vendored Uniswap V2 pools, a stand-in warp
// route and privacy pool. Nobody holds an inventory: the keeper (this server's key) only executes and pays the gas.
//   node --test explorer/test/intents-router.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { parseEther, maxUint256 } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const { createIntents } = require('../lib/intents.js');
const { startChain } = await import(new URL(`file:///${path.join(REPO, 'contracts', 'test', 'devchain.mjs').replace(/\\/g, '/')}`).href);
const art = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'vendor', 'uniswap-v2', `${n}.json`), 'utf8'));

let C, W, U, F, X, K, I, reg, Router;
const A = {};
const delivered = new Set();
const DEST = 11155111;
const S = art('SimpleToken');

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
const block = async () => C.pub.waitForTransactionReceipt({ hash: await X.sendTransaction({ to: X.account.address, value: 0n }) });
async function untilStatus(dep, want, tries = 30) {
  let s;
  for (let i = 0; i < tries; i++) {
    await I.tick();
    s = I.apiStatus(dep);
    if (want.includes(s.status)) return s;
    await block();
  }
  return s;
}
const bal = (t, who) => (t === 'native' ? C.pub.getBalance({ address: who }) : read(t, S.abi, 'balanceOf', [who]));
const amountsOut = async (amountIn, p) => (await read(A.router, Router.abi, 'getAmountsOut', [amountIn, p])).at(-1);

before(async () => {
  C = await startChain({ port: 32960, accounts: 5 });
  [W, U, F, X, K] = C.wallets;
  const [WOYS, Factory] = ['WOYS', 'UniswapV2Factory'].map(ven);
  Router = ven('UniswapV2Router02');
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.warp = await deploy(art('MockWarpRoute'), [DEST]);
  A.pool = await deploy(art('MockShieldPool'));
  A.entry = await deploy(art('MockShieldEntrypoint'), [A.pool, parseEther('0.01')]);
  A.rd = await deploy(art('OysBioRouterDeposits'), [A.router, A.entry, A.pool]);
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [W.account.address, parseEther('100')]);
  for (const t of [A.usd, A.warp]) await write(t, S.abi, 'approve', [A.router, maxUint256]);
  const dl = (await C.pub.getBlock()).timestamp + 3600n;
  await write(A.router, Router.abi, 'addLiquidityETH', [A.warp, parseEther('10'), 0n, 0n, W.account.address, dl], { value: parseEther('100000') });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.usd, parseEther('30000'), 0n, 0n, W.account.address, dl], { value: parseEther('100000') });
  await write(A.usd, S.abi, 'transfer', [U.account.address, parseEther('10000')]);
  const PAIR = ven('UniswapV2Pair').abi;
  const pairOf = async (t) => (await read(A.factory, Factory.abi, 'getPair', [t, A.woys])).toLowerCase();
  const pairs = [await pairOf(A.warp), await pairOf(A.usd)];
  const swap = {
    async apiInfo() {
      const out = [];
      for (const p of pairs) {
        const [t0, t1, r] = await Promise.all([read(p, PAIR, 'token0'), read(p, PAIR, 'token1'), read(p, PAIR, 'getReserves')]);
        out.push({ address: p, token0: t0.toLowerCase(), token1: t1.toLowerCase(), reserve0: r[0].toString(), reserve1: r[1].toString() });
      }
      return { enabled: true, woys: A.woys, pairs: out };
    },
  };
  A.swap = swap;
  const bridge = {
    apiMessage: async (id) => ({ delivered: delivered.has(id), deliveredTx: delivered.has(id) ? '0x' + 'dd'.repeat(32) : null }),
    remoteCode: async () => '0x',
  };
  // the keeper K holds the coin for gas and nothing else: no token, no ledger balance
  reg = {
    intents: {
      status: 'live', mode: 'router', deposits: A.rd, router: A.router, wrappedNative: A.woys, solver: K.account.address, quoteTtlSec: 1800,
      tokens: [{ address: 'native', symbol: 'OYS', decimals: 18 }, { address: A.usd, symbol: 'tUSD', decimals: 18 }, { address: A.warp, symbol: 'sepETH', decimals: 18, bridged: true }],
      bridge: { route: A.warp, destination: DEST, name: 'Sepolia' }, privacy: { entrypoint: A.entry, pool: A.pool, minimumDeposit: parseEther('0.01').toString() },
    },
  };
  I = createIntents({
    NETWORK: 'testnet', network: { chainId: await C.pub.getChainId(), symbol: 'OYS', testnet: true, name: 'test' }, ROOT: REPO, db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => reg, envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap, bridge,
    solverKey: C.keys[4],
  });
});
after(async () => {
  if (C) await C.stop();
});

test('info: router mode, the router and its wrapped coin named, no inventory anywhere', async () => {
  const i = await I.apiInfo();
  assert.equal(i.enabled, true);
  assert.equal(i.mode, 'router');
  assert.equal(i.router, A.router);
  assert.equal(i.wrappedNative, A.woys);
  assert.equal(i.verifier, null);
  assert.equal(i.spreadBps, 0, 'the pools\' price, no spread');
  assert.ok(i.tokens.every((t) => t.inventory === null));
  for (const t of [A.usd, A.warp]) assert.equal(await bal(t, K.account.address), 0n, 'the keeper holds no token');
});

test('pay: tUSD in, the coin out to the recipient at the pools\' price; the keeper pays gas only', async () => {
  const amountIn = parseEther('30');
  const expected = await amountsOut(amountIn, [A.usd, A.woys]);
  const q = await quote({ tokenIn: A.usd, amountIn: amountIn.toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address, slippageBps: 100 });
  assert.equal(BigInt(q.amountOut), expected, 'the quote is the pools\' amount');
  assert.equal(BigInt(q.minAmountOut), (expected * 9900n) / 10000n);
  assert.equal(q.depositAddress, (await read(A.rd, art('OysBioRouterDeposits').abi, 'addressOf', [{ ...q.terms, minAmountIn: BigInt(q.terms.minAmountIn), minAmountOut: BigInt(q.terms.minAmountOut), precommitment: BigInt(q.terms.precommitment), deadline: BigInt(q.terms.deadline) }])).toLowerCase());
  const f0 = await bal('native', F.account.address);
  await write(A.usd, S.abi, 'transfer', [q.depositAddress, amountIn], { wallet: U });
  const s = await untilStatus(q.depositAddress, ['SUCCESS', 'FAILED', 'EXPIRED']);
  assert.equal(s.status, 'SUCCESS', s.reason);
  const got = (await bal('native', F.account.address)) - f0;
  assert.ok(got >= BigInt(q.minAmountOut), 'at least the minimum');
  assert.equal(BigInt(s.received), got);
  assert.equal(await bal(A.usd, q.depositAddress), 0n);
});

test('bridge: the coin in, the bridged token through its route with the fee the route quotes; BRIDGING until delivered', async () => {
  await write(A.warp, art('MockWarpRoute').abi, 'setFees', [parseEther('0.02'), 0n, 0n, '0x0000000000000000000000000000000000000000']);
  const q = await quote({ tokenIn: 'native', amountIn: parseEther('500').toString(), tokenOut: A.warp, action: 'bridge', recipient: F.account.address, refundTo: U.account.address });
  await C.pub.waitForTransactionReceipt({ hash: await U.sendTransaction({ to: q.depositAddress, value: parseEther('500') }) });
  const s = await untilStatus(q.depositAddress, ['PROCESSING', 'SUCCESS', 'FAILED']);
  assert.equal(s.status, 'PROCESSING', s.reason);
  assert.equal(s.step, 'bridging');
  assert.ok(s.messageId && /^0x[0-9a-f]{64}$/.test(s.messageId));
  assert.equal(await read(A.warp, art('MockWarpRoute').abi, 'lastValue'), parseEther('0.02'), 'the route got its fee from the keeper');
  delivered.add(s.messageId);
  const s2 = await untilStatus(q.depositAddress, ['SUCCESS']);
  assert.equal(s2.status, 'SUCCESS');
  assert.equal(await C.pub.getBalance({ address: q.depositAddress }), 0n);
  await write(A.warp, art('MockWarpRoute').abi, 'setFees', [0n, 0n, 0n, '0x0000000000000000000000000000000000000000']);
});

test('shield: tUSD in, the coin into the privacy pool with the precommitment; the deposit address is the depositor', async () => {
  const q = await quote({ tokenIn: A.usd, amountIn: parseEther('20').toString(), tokenOut: 'native', action: 'shield', precommitment: '424242', refundTo: U.account.address });
  await write(A.usd, S.abi, 'transfer', [q.depositAddress, parseEther('20')], { wallet: U });
  const s = await untilStatus(q.depositAddress, ['SUCCESS', 'FAILED']);
  assert.equal(s.status, 'SUCCESS', s.reason);
  const label = await read(A.pool, art('MockShieldPool').abi, 'nonce');
  assert.equal((await read(A.pool, art('MockShieldPool').abi, 'depositors', [label])).toLowerCase(), q.depositAddress);
  assert.equal(await read(A.pool, art('MockShieldPool').abi, 'precommitments', [label]), 424242n);
});

test('a pool that moved below the minimum: the deposit waits, and after the deadline goes back to the refund address', async () => {
  reg.intents.quoteTtlSec = 6;
  try {
    const amountIn = parseEther('60');
    const q = await quote({ tokenIn: A.usd, amountIn: amountIn.toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address, slippageBps: 0 });
    // someone sells tUSD into the pool: the same deposit now buys less than the quote's minimum
    await write(A.router, Router.abi, 'swapExactTokensForETH', [parseEther('5000'), 0n, [A.usd, A.woys], W.account.address, (await C.pub.getBlock()).timestamp + 600n]);
    await write(A.usd, S.abi, 'transfer', [q.depositAddress, amountIn], { wallet: U });
    await I.tick();
    const s = I.apiStatus(q.depositAddress);
    assert.equal(s.status, 'PROCESSING');
    assert.match(s.reason, /less than the quoted minimum/);
    assert.equal(await bal(A.usd, q.depositAddress), amountIn, 'nothing moved');
    await new Promise((r) => setTimeout(r, 7000));
    const u0 = await bal(A.usd, U.account.address);
    const s2 = await untilStatus(q.depositAddress, ['REFUNDED', 'FAILED', 'EXPIRED']);
    assert.equal(s2.status, 'REFUNDED', s2.reason);
    assert.equal((await bal(A.usd, U.account.address)) - u0, amountIn);
  } finally {
    reg.intents.quoteTtlSec = 1800;
  }
});

test('a quote of the earlier (solver-mode) factory, open at the switch: never sent to the new factory, refunded through its own after the deadline', async () => {
  // the earlier contracts, as on the testnet before 30 November: a ledger and its deposit factory
  const L = await deploy(art('OysBioIntents'));
  const LD = await deploy(art('OysBioIntentDeposits'), [L, A.entry, A.pool]);
  const now = Number((await C.pub.getBlock()).timestamp);
  const amountIn = parseEther('15');
  const terms = {
    tokenIn: A.usd, minAmountIn: amountIn, tokenOut: '0x0000000000000000000000000000000000000000', minAmountOut: 1n, action: 0, to: F.account.address,
    destination: 0, remoteRecipient: '0x' + '00'.repeat(32), precommitment: 0n, refundTo: U.account.address, deadline: BigInt(now + 8), quoteId: '0x' + 'ab'.repeat(32),
  };
  const dep = (await read(LD, art('OysBioIntentDeposits').abi, 'addressOf', [terms])).toLowerCase();
  assert.notEqual(dep, (await read(A.rd, art('OysBioRouterDeposits').abi, 'addressOf', [terms])).toLowerCase());
  const row = JSON.stringify(Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])));
  I.db.prepare(`INSERT INTO intents_quotes (id, deposit, terms, created, deadline, token_in, token_out, amount_in, amount_out, min_out, action, status, updated)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING_DEPOSIT', ?)`).run(terms.quoteId, dep, row, now, now + 8, A.usd, 'native', amountIn.toString(), '1', '1', now);
  await write(A.usd, S.abi, 'transfer', [dep, amountIn], { wallet: U });
  // without the earlier factory in the registry the server does not know the address and sends nothing
  await I.tick();
  assert.match(I.apiStatus(dep).reason, /no OysBio Intents contract this server knows/);
  reg.intents.legacy = [{ mode: 'solver', verifier: L, deposits: LD }];
  try {
    await I.tick();
    let s = I.apiStatus(dep);
    assert.equal(s.status, 'PROCESSING');
    assert.match(s.reason, /earlier OysBio Intents contracts/);
    assert.equal(await bal(A.usd, dep), amountIn, 'nothing moved before the deadline');
    await new Promise((r) => setTimeout(r, 9000));
    const u0 = await bal(A.usd, U.account.address);
    s = await untilStatus(dep, ['REFUNDED', 'FAILED', 'EXPIRED']);
    assert.equal(s.status, 'REFUNDED', s.reason);
    assert.equal((await bal(A.usd, U.account.address)) - u0, amountIn, 'back to the refund address through the earlier factory');
    assert.equal(await bal(A.usd, dep), 0n);
    assert.equal((await C.pub.getTransactionReceipt({ hash: s.txs.refund })).to.toLowerCase(), LD, 'the refund went to the earlier factory');
  } finally {
    delete reg.intents.legacy;
  }
});

test('a token privacy pool (bridged ETH, as on the mainnet): the same token shielded and bridged on without a swap, with the beta limits', async () => {
  const TP = art('MockTokenShieldPool');
  const pool = (await deploy(TP, [A.warp])).toLowerCase();
  const entry = (await deploy(art('MockTokenShieldEntrypoint'), [pool, parseEther('0.001')])).toLowerCase();
  const rd = await deploy(art('OysBioRouterDeposits'), [A.router, entry, pool]);
  const reg2 = {
    intents: {
      status: 'live', mode: 'router', deposits: rd, router: A.router, wrappedNative: A.woys, solver: K.account.address, quoteTtlSec: 1800,
      tokens: [{ address: A.warp, symbol: 'ETH', decimals: 18, bridged: true, minAmount: parseEther('0.002').toString(), maxAmount: parseEther('1').toString() }],
      bridge: { route: A.warp, destination: DEST, name: 'Base' }, privacy: { entrypoint: entry, pool, minimumDeposit: parseEther('0.001').toString(), asset: A.warp },
    },
  };
  const I2 = createIntents({
    NETWORK: 'mainnet', network: { chainId: await C.pub.getChainId(), symbol: 'OYS', testnet: false, name: 'test' }, ROOT: REPO, db: new DatabaseSync(':memory:'), rpc,
    systemContracts: () => reg2, envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap: A.swap, bridge: { apiMessage: async (id) => ({ delivered: delivered.has(id) }), remoteCode: async () => '0x' },
    solverKey: C.keys[4],
  });
  const info = await I2.apiInfo();
  assert.equal(info.privacy.asset, A.warp);
  assert.equal(info.tokens[0].maxAmount, parseEther('1').toString());
  const q2 = (b) => I2.apiQuote({ body: b });
  // limits: a payment of the same token, the coin into a token pool, too little, too much
  await assert.rejects(q2({ tokenIn: A.warp, tokenOut: A.warp, action: 'pay', amountIn: parseEther('0.1').toString(), recipient: F.account.address, refundTo: U.account.address }), /Send it directly/);
  await assert.rejects(q2({ tokenIn: A.warp, tokenOut: A.warp, action: 'shield', amountIn: parseEther('0.001').toString(), precommitment: '5', refundTo: U.account.address }), /smallest transfer is 0.002 ETH/);
  await assert.rejects(q2({ tokenIn: A.warp, tokenOut: A.warp, action: 'shield', amountIn: parseEther('1.5').toString(), precommitment: '5', refundTo: U.account.address }), /at most 1 ETH/);
  // shield: bridged ETH arrives at the deposit address (as from the bridge) and goes into the ETH pool unchanged
  const amount = parseEther('0.25');
  const qs = await q2({ tokenIn: A.warp, tokenOut: A.warp, action: 'shield', amountIn: amount.toString(), precommitment: '515151', refundTo: U.account.address });
  assert.equal(qs.minAmountOut, amount.toString(), 'no swap, no slippage');
  assert.deepEqual(qs.path, [A.warp]);
  await write(A.warp, S.abi, 'transfer', [qs.depositAddress, amount]);
  let s;
  for (let i = 0; i < 20; i++) { await I2.tick(); s = I2.apiStatus(qs.depositAddress); if (['SUCCESS', 'FAILED'].includes(s.status)) break; await block(); }
  assert.equal(s.status, 'SUCCESS', s.reason);
  const label = await read(pool, TP.abi, 'nonce');
  assert.equal((await read(pool, TP.abi, 'depositors', [label])).toLowerCase(), qs.depositAddress);
  assert.equal(await read(pool, TP.abi, 'values', [label]), amount);
  // bridge: what a private withdrawal sends to a deposit address goes on to the other chain as it is
  const qb = await q2({ tokenIn: A.warp, tokenOut: A.warp, action: 'bridge', amountIn: parseEther('0.2').toString(), recipient: F.account.address, refundTo: F.account.address });
  await write(A.warp, S.abi, 'transfer', [qb.depositAddress, parseEther('0.196')]);
  await I2.tick();
  assert.equal(I2.apiStatus(qb.depositAddress).status, 'INCOMPLETE_DEPOSIT', 'less than quoted waits for the rest');
  await write(A.warp, S.abi, 'transfer', [qb.depositAddress, parseEther('0.004')]);
  for (let i = 0; i < 20; i++) { await I2.tick(); s = I2.apiStatus(qb.depositAddress); if (s.step === 'bridging' || ['SUCCESS', 'FAILED'].includes(s.status)) break; await block(); }
  assert.equal(s.step, 'bridging', s.reason);
  assert.equal(await read(A.warp, S.abi, 'balanceOf', [qb.depositAddress]), 0n);
  I2.stop();
});

test('the page recomputes router deposit addresses and refuses another router, wrapped coin, factory or mode', async () => {
  const { depositAddressOf, checkQuote } = await import('../web/src/lib/intents-client.js');
  const info = await I.apiInfo();
  const pins = { [info.chainId]: {
    intents: { mode: 'router', deposits: info.deposits, router: info.router, wrappedNative: info.wrappedNative, route: info.bridge.route, destination: info.bridge.destination },
    privacy: { entrypoint: info.privacy.entrypoint, pool: info.privacy.pool, scope: '0x01' },
  } };
  const want = { tokenIn: A.usd, tokenOut: 'native', action: 'pay', amountIn: parseEther('5').toString(), recipient: F.account.address, refundTo: U.account.address };
  const q = await quote({ ...want, dry: true });
  assert.equal(depositAddressOf(q.terms, info), q.depositAddress, 'same address as the factory computes');
  assert.equal(checkQuote(q, info, want, pins), true);
  const other = '0x' + '22'.repeat(20);
  for (const bad of [{ ...info, router: other }, { ...info, wrappedNative: other }, { ...info, deposits: other }, { ...info, mode: 'solver', verifier: other }]) {
    assert.throws(() => checkQuote({ ...q, depositAddress: depositAddressOf(q.terms, bad), deposits: bad.deposits }, bad, want, pins), /is not the one this page knows/);
  }
  // a deposit address of an earlier (solver-mode) deployment is still recognised, so its deposit can be taken back
  const { isDepositAddressOf } = await import('../web/src/lib/intents-client.js');
  const L = { verifier: '0x' + '33'.repeat(20), deposits: '0x' + '44'.repeat(20) };
  const old = depositAddressOf(q.terms, { ...info, mode: 'solver', verifier: L.verifier, deposits: L.deposits });
  assert.notEqual(old, q.depositAddress);
  assert.equal(isDepositAddressOf(q.terms, info, q.depositAddress, pins), true);
  assert.equal(isDepositAddressOf(q.terms, info, old, pins), false, 'unknown without the earlier deployment pinned');
  assert.equal(isDepositAddressOf(q.terms, info, old, { [info.chainId]: { ...pins[info.chainId], intentsLegacy: [L] } }), true);
  assert.equal(isDepositAddressOf(q.terms, info, other, { [info.chainId]: { ...pins[info.chainId], intentsLegacy: [L] } }), false);
});
