// explorer/lib/intents.js (the 1Click-style API and the OysBio solver) against the real contracts on a local OysBio
// chain: OysBio Intents, the deposit addresses, OysBio DeFi pools for prices, a stand-in warp route and privacy pool.
// Quotes, deposits, the solver's execution, bridging, shielding, partial deposits, expiry and refunds, inventory limits
// and input checks.
//   node --test explorer/test/intents.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { parseEther, maxUint256, zeroAddress } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);
const { createIntents } = require('../lib/intents.js');
const { startChain } = await import(new URL(`file:///${path.join(REPO, 'contracts', 'test', 'devchain.mjs').replace(/\\/g, '/')}`).href);
const art = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'vendor', 'uniswap-v2', `${n}.json`), 'utf8'));

let C, W, U, F, X, I, reg;
const A = {};
const delivered = new Set();
const DEST = 11155111;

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
const req = (body) => ({ body });
const quote = (b) => I.apiQuote(req(b));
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

before(async () => {
  C = await startChain({ port: 32940, accounts: 4 });
  [W, U, F, X] = C.wallets;
  const [WOYS, Factory, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02'].map(ven);
  const S = art('SimpleToken');
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.warp = await deploy(art('MockWarpRoute'), [DEST]);
  A.pool = await deploy(art('MockShieldPool'));
  A.entry = await deploy(art('MockShieldEntrypoint'), [A.pool, parseEther('0.01')]);
  A.v = await deploy(art('OysBioIntents'));
  A.dep = await deploy(art('OysBioIntentDeposits'), [A.v, A.entry, A.pool]);
  await write(A.warp, art('MockWarpRoute').abi, 'mint', [W.account.address, parseEther('100')]);
  for (const t of [A.usd, A.warp]) await write(t, S.abi, 'approve', [A.router, maxUint256]);
  const dl = (await C.pub.getBlock()).timestamp + 3600n;
  // 1 bridged ETH = 10,000 OYS; 1 OYS = 0.30 tUSD
  await write(A.router, Router.abi, 'addLiquidityETH', [A.warp, parseEther('10'), 0n, 0n, W.account.address, dl], { value: parseEther('100000') });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.usd, parseEther('30000'), 0n, 0n, W.account.address, dl], { value: parseEther('100000') });
  // solver inventory in the ledger
  for (const [t, amt] of [[A.usd, parseEther('50000')], [A.warp, parseEther('5')]]) {
    await write(t, S.abi, 'approve', [A.v, amt]);
    await write(A.v, art('OysBioIntents').abi, 'deposit', [t, amt, W.account.address]);
  }
  await write(A.v, art('OysBioIntents').abi, 'depositNative', [W.account.address], { value: parseEther('20000') });
  await write(A.usd, S.abi, 'transfer', [U.account.address, parseEther('10000')]);
  await write(A.warp, S.abi, 'transfer', [U.account.address, parseEther('5')]);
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
  const bridge = {
    apiMessage: async (id) => ({ delivered: delivered.has(id), deliveredTx: delivered.has(id) ? '0x' + 'dd'.repeat(32) : null }),
    // on the stand-in remote chain the ledger's address is a contract, every other address a plain account
    remoteCode: async (a) => (a.toLowerCase() === A.v ? '0x6080' : '0x'),
  };
  reg = {
    intents: {
      status: 'live', verifier: A.v, deposits: A.dep, solver: W.account.address, spreadBps: 50, quoteTtlSec: 1800,
      tokens: [{ address: 'native', symbol: 'OYS', decimals: 18 }, { address: A.usd, symbol: 'tUSD', decimals: 18 }, { address: A.warp, symbol: 'sepETH', decimals: 18, bridged: true }],
      bridge: { route: A.warp, destination: DEST, name: 'Sepolia' }, privacy: { entrypoint: A.entry, pool: A.pool, minimumDeposit: parseEther('0.01').toString() },
    },
  };
  const db = new DatabaseSync(':memory:');
  I = createIntents({
    NETWORK: 'testnet', network: { chainId: await C.pub.getChainId(), symbol: 'OYS', testnet: true, name: 'test' }, ROOT: REPO, db, rpc,
    systemContracts: () => reg, envFor: () => '', httpError, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {}, swap, bridge,
    solverKey: C.keys[0],
  });
});
after(async () => {
  if (C) await C.stop();
});

test('info: open, the three tokens with the solver inventory in the ledger', async () => {
  const i = await I.apiInfo();
  assert.equal(i.enabled, true);
  assert.equal(i.tokens.length, 3);
  assert.equal(i.tokens.find((t) => t.symbol === 'sepETH').inventoryFormatted, '5');
  assert.deepEqual(i.actions, ['pay', 'bridge', 'shield']);
});

test('pay: tUSD in at the deposit address, the coin out to the recipient at or above the minimum; status SUCCESS', async () => {
  const q = await quote({ tokenIn: A.usd, amountIn: parseEther('30').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address, slippageBps: 100 });
  assert.equal(q.depositAddress, (await read(A.dep, art('OysBioIntentDeposits').abi, 'addressOf', [{ ...q.terms, minAmountIn: BigInt(q.terms.minAmountIn), minAmountOut: BigInt(q.terms.minAmountOut), precommitment: BigInt(q.terms.precommitment), deadline: BigInt(q.terms.deadline) }])).toLowerCase());
  assert.ok(BigInt(q.amountOut) > parseEther('99') && BigInt(q.amountOut) < parseEther('100'), q.amountOutFormatted);
  assert.equal(I.apiStatus(q.depositAddress).status, 'PENDING_DEPOSIT');
  const f0 = await C.pub.getBalance({ address: F.account.address });
  await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('30')], { wallet: U });
  const s = await untilStatus(q.depositAddress, ['SUCCESS']);
  assert.equal(s.status, 'SUCCESS', s.reason);
  const got = (await C.pub.getBalance({ address: F.account.address })) - f0;
  assert.ok(got >= BigInt(q.minAmountOut), `${got} >= ${q.minAmountOut}`);
  assert.equal(BigInt(s.received), got);
  assert.ok(s.txs.execute);
});

test('bridge: the coin in, sepETH bridged to the Sepolia recipient; PROCESSING (bridging) until delivered, then SUCCESS', async () => {
  const q = await quote({ tokenIn: 'native', amountIn: parseEther('20').toString(), tokenOut: A.warp, action: 'bridge', recipient: X.account.address, refundTo: U.account.address });
  await C.pub.waitForTransactionReceipt({ hash: await U.sendTransaction({ to: q.depositAddress, value: parseEther('20') }) });
  let s = await untilStatus(q.depositAddress, ['PROCESSING', 'SUCCESS']);
  for (let i = 0; i < 10 && s.step !== 'bridging'; i++) s = await untilStatus(q.depositAddress, ['PROCESSING']);
  assert.equal(s.step, 'bridging');
  assert.ok(s.messageId);
  delivered.add(s.messageId);
  s = await untilStatus(q.depositAddress, ['SUCCESS']);
  assert.equal(s.status, 'SUCCESS');
  assert.equal(s.txs.delivered, '0x' + 'dd'.repeat(32));
});

test('shield: tUSD in, the coin shielded into the privacy pool with the precommitment; the deposit address is the depositor', async () => {
  const pre = 987654321n;
  const q = await quote({ tokenIn: A.usd, amountIn: parseEther('3').toString(), tokenOut: 'native', action: 'shield', precommitment: pre.toString(), refundTo: U.account.address });
  await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('3')], { wallet: U });
  const s = await untilStatus(q.depositAddress, ['SUCCESS']);
  assert.equal(s.status, 'SUCCESS', s.reason);
  const label = await read(A.pool, art('MockShieldPool').abi, 'nonce');
  assert.equal((await read(A.pool, art('MockShieldPool').abi, 'depositors', [label])).toLowerCase(), q.depositAddress);
  assert.equal(await read(A.pool, art('MockShieldPool').abi, 'precommitments', [label]), pre);
});

test('a partial deposit waits as INCOMPLETE_DEPOSIT, then everything goes back to the refund address after the deadline; nothing sent: EXPIRED', async () => {
  reg.intents.quoteTtlSec = 4;
  try {
    const q = await quote({ tokenIn: A.usd, amountIn: parseEther('10').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
    const empty = await quote({ tokenIn: A.usd, amountIn: parseEther('10').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
    await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('4')], { wallet: U });
    let s = await untilStatus(q.depositAddress, ['INCOMPLETE_DEPOSIT']);
    assert.equal(s.status, 'INCOMPLETE_DEPOSIT');
    const u0 = await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address]);
    await new Promise((r) => setTimeout(r, 5000));
    s = await untilStatus(q.depositAddress, ['REFUNDED']);
    assert.equal(s.status, 'REFUNDED', s.reason);
    assert.equal((await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address])) - u0, parseEther('4'));
    assert.equal((await untilStatus(empty.depositAddress, ['EXPIRED'])).status, 'EXPIRED');
  } finally {
    reg.intents.quoteTtlSec = 1800;
  }
});

test('limits and input checks: the solver inventory, the pool minimum, the smallest trade, bad input, dry quotes kept nowhere', async () => {
  // 5 sepETH in inventory: 900,000 OYS would buy about 9 from the pool, more than the solver holds
  await assert.rejects(quote({ tokenIn: 'native', amountIn: parseEther('900000').toString(), tokenOut: A.warp, action: 'bridge', recipient: X.account.address, refundTo: U.account.address }), (e) => e.code === 409 && /solver can deliver at most/.test(e.message));
  await assert.rejects(quote({ tokenIn: A.usd, amountIn: '1000', tokenOut: 'native', action: 'shield', precommitment: '5', refundTo: U.account.address }), (e) => e.code === 409 && /privacy pool takes at least/.test(e.message));
  const bad = [
    [{ tokenIn: '0x' + '1'.repeat(40) }, /Unknown token/],
    [{ amountIn: '1.5' }, /whole number/],
    [{ amountIn: '0' }, /out of range/],
    [{ action: 'teleport' }, /action must be/],
    [{ refundTo: 'nope' }, /refundTo/],
    [{ slippageBps: 900 }, /slippageBps/],
    [{ slippageBps: 'abc' }, /slippageBps/],
    [{ slippageBps: 1.5 }, /slippageBps/],
    [{ refundTo: zeroAddress }, /refundTo/],
    [{ tokenOut: A.usd }, /same token/],
    [{ recipient: zeroAddress }, /recipient/],
    [{ action: 'bridge', tokenIn: 'native', tokenOut: A.usd }, /bridged token/],
    [{ action: 'shield', tokenOut: A.warp }, /Shielding delivers [^ ]+ into the privacy pool/],
    [{ action: 'shield', tokenOut: 'native', precommitment: '0' }, /out of range/],
  ];
  const base = { tokenIn: A.usd, amountIn: parseEther('1').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address };
  for (const [over, re] of bad) await assert.rejects(quote({ ...base, ...over }), (e) => e.code === 400 && re.test(e.message), JSON.stringify(over));
  const dry = await quote({ ...base, dry: true });
  assert.equal(dry.dry, true);
  assert.throws(() => I.apiStatus(dry.depositAddress), (e) => e.code === 404);
  assert.throws(() => I.apiStatus('0x12'), (e) => e.code === 400);
});

test('the deposit transaction hash a client reports shows as KNOWN_DEPOSIT_TX until the funds arrive', async () => {
  const q = await quote({ tokenIn: A.usd, amountIn: parseEther('2').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
  const s = await I.apiDepositTx(req({ depositAddress: q.depositAddress, txHash: '0x' + 'ab'.repeat(32), chain: 'remote' }));
  assert.equal(s.status, 'KNOWN_DEPOSIT_TX');
  assert.equal(s.txs.depositChain, 'remote');
  await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('2')], { wallet: U });
  assert.equal((await untilStatus(q.depositAddress, ['SUCCESS'])).status, 'SUCCESS');
});

test('the page recomputes each deposit address from its terms, and refuses a quote that differs from what it asked for', async () => {
  const { depositAddressOf, checkQuote: check } = await import('../web/src/lib/intents-client.js');
  const { PINS } = await import('../web/src/lib/pins.js');
  const info = await I.apiInfo();
  // the contract addresses the page knows for this local chain (the built-in pins name the live Testnet)
  const pins = { [info.chainId]: {
    intents: { verifier: info.verifier, deposits: info.deposits, route: info.bridge && info.bridge.route, destination: info.bridge && info.bridge.destination },
    privacy: { entrypoint: info.privacy.entrypoint, pool: info.privacy.pool, scope: '0x01' },
  } };
  const checkQuote = (q, i, w) => check(q, i, w, pins);
  const want = { tokenIn: A.usd, tokenOut: 'native', action: 'pay', amountIn: parseEther('5').toString(), recipient: F.account.address, refundTo: U.account.address };
  const q = await quote({ ...want, slippageBps: 100 });
  assert.equal(depositAddressOf(q.terms, info), q.depositAddress, 'same address as the factory computes');
  assert.equal(checkQuote(q, info, { ...want, minOut: q.minAmountOut }), true);
  // a server that names other contracts (ledger, factory, privacy pool, bridge route) is refused, even when the deposit
  // address it gives matches them; so is a chain the page has no contracts for
  const other = '0x' + '11'.repeat(20);
  for (const bad of [{ ...info, verifier: other }, { ...info, deposits: other }, { ...info, privacy: { ...info.privacy, pool: other } }, { ...info, privacy: { ...info.privacy, entrypoint: other } }]) {
    assert.throws(() => checkQuote({ ...q, depositAddress: depositAddressOf(q.terms, bad) }, bad, want), /is not the one this page knows/);
  }
  if (info.bridge) assert.throws(() => checkQuote(q, { ...info, bridge: { ...info.bridge, route: other } }, want), /route the server named/);
  assert.throws(() => checkQuote(q, { ...info, chainId: 1 }, want), /no OysBio Intents contracts for chain 1/);
  assert.throws(() => check(q, info, want), /no OysBio Intents contracts for chain/, 'the built-in pins are for the live Testnet only');
  assert.throws(() => checkQuote({ ...q, deposits: other }, info, want), /another deposit factory/);
  assert.ok(PINS[69798] && PINS[69798].intents && PINS[69798].privacy);
  // a server that changes the recipient, or hands out an address bound to other terms, is caught
  assert.throws(() => checkQuote({ ...q, terms: { ...q.terms, to: X.account.address } }, info, want), /does not belong to the quote/);
  assert.throws(() => checkQuote(q, info, { ...want, recipient: X.account.address }), /recipient/);
  assert.throws(() => checkQuote(q, info, { ...want, refundTo: X.account.address }), /refund address/);
  assert.throws(() => checkQuote(q, info, { ...want, minOut: (BigInt(q.minAmountOut) + 1n).toString() }), /minimum received/);
  const sq = await quote({ tokenIn: A.usd, amountIn: parseEther('3').toString(), tokenOut: 'native', action: 'shield', precommitment: '42', refundTo: U.account.address });
  assert.equal(checkQuote(sq, info, { tokenIn: A.usd, tokenOut: 'native', action: 'shield', amountIn: parseEther('3').toString(), precommitment: '42', refundTo: U.account.address }), true);
  assert.throws(() => checkQuote(sq, info, { tokenIn: A.usd, tokenOut: 'native', action: 'shield', amountIn: parseEther('3').toString(), precommitment: '43', refundTo: U.account.address }), /private balance key/);
  // a quote whose deadline lies far beyond the time a quote holds would keep an unsettled deposit locked that long
  reg.intents.quoteTtlSec = 3 * 86400;
  try {
    const far = await quote({ ...want, slippageBps: 100, dry: true });
    assert.equal(depositAddressOf(far.terms, info), far.depositAddress);
    assert.throws(() => checkQuote(far, info, want), /deadline too far/);
  } finally {
    reg.intents.quoteTtlSec = 1800;
  }
});

test('a new "add" takes the first deposit index no open quote holds; a quote that ended without depositing gives its index back', async () => {
  const { firstFreeIndex } = await import('../web/src/lib/intents-client.js');
  const add = (index, extra) => ({ kind: 'add', index, dep: '0x' + 'a'.repeat(40), txs: {}, final: null, ...extra });
  assert.equal(firstFreeIndex(0, []), 0);
  assert.equal(firstFreeIndex(3, []), 3, 'past the deposits found on the chain');
  assert.equal(firstFreeIndex(1, [add(1), add(2)]), 3, 'open quotes hold their indexes');
  assert.equal(firstFreeIndex(1, [add(1, { final: 'EXPIRED' }), add(2, { final: 'REFUNDED' })]), 1, 'quotes that ended without depositing give them back');
  assert.equal(firstFreeIndex(1, [add(4, { final: 'SUCCESS' })]), 5, 'a finished deposit the scan has not seen yet still counts');
  assert.equal(firstFreeIndex(0, [add(2, { dep: null, txs: { deposit: '0x' + '1'.repeat(64) } })]), 3, 'a direct deposit in flight holds its index');
  assert.equal(firstFreeIndex(0, [add(2, { dep: null })]), 0, 'a request that never reached the chain holds nothing');
  assert.equal(firstFreeIndex(0, [{ kind: 'send', index: 9 }, null]), 0, 'other payments do not count');
  // twenty unpaid quotes in a row: the next deposit still lands right after the last real one
  const unpaid = Array.from({ length: 20 }, (_, i) => add(5 + i, { final: 'EXPIRED' }));
  assert.equal(firstFreeIndex(5, unpaid), 5);
});

test('quotes nobody has paid reserve nothing: they cannot be used to lock the solver inventory', async () => {
  // 5 sepETH in inventory; each of these quotes is for about 3 sepETH, so two together would exceed it
  const big = { tokenIn: 'native', amountIn: parseEther('45000').toString(), tokenOut: A.warp, action: 'bridge', recipient: X.account.address, refundTo: U.account.address };
  const a = await quote(big);
  const b = await quote(big);
  assert.ok(BigInt(a.amountOut) > parseEther('3') && BigInt(a.amountOut) + BigInt(b.amountOut) > parseEther('5'));
  assert.equal(I.apiStatus(b.depositAddress).status, 'PENDING_DEPOSIT');
});

test('the smallest trade, and addresses that cannot receive the coin, are refused before a quote exists', async () => {
  const base = { tokenIn: A.usd, tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address };
  // 0.001 tUSD is worth about 0.003 OYS, under the 0.05 OYS floor
  await assert.rejects(quote({ ...base, amountIn: parseEther('0.001').toString() }), (e) => e.code === 409 && /smallest trade/.test(e.message));
  // the ledger contract refuses plain payments of the coin: a refund or a payout there would be stuck
  await assert.rejects(quote({ tokenIn: 'native', amountIn: parseEther('5').toString(), tokenOut: A.usd, action: 'pay', recipient: F.account.address, refundTo: A.v }), (e) => e.code === 400 && /refundTo cannot receive/.test(e.message));
  await assert.rejects(quote({ ...base, amountIn: parseEther('5').toString(), recipient: A.v }), (e) => e.code === 400 && /recipient cannot receive/.test(e.message));
  // a bridge transfer to a contract on the other chain could never be delivered if the contract refuses the coin
  await assert.rejects(quote({ tokenIn: 'native', amountIn: parseEther('20').toString(), tokenOut: A.warp, action: 'bridge', recipient: A.v, refundTo: U.account.address }), (e) => e.code === 400 && /recipient is a contract on Sepolia/.test(e.message));
  // a refund address that refuses the coin is refused for a token deposit too: refund() also returns any coin sent to
  // the deposit address and reverts as a whole when that payment fails, so one wei sent there would block the token
  await assert.rejects(quote({ ...base, amountIn: parseEther('5').toString(), refundTo: A.v, dry: true }), (e) => e.code === 400 && /refundTo cannot receive/.test(e.message));
  const ok = await quote({ ...base, amountIn: parseEther('5').toString(), dry: true });
  assert.equal(ok.dry, true);
});

test('the first report of a deposit transaction stays; a later one cannot replace it', async () => {
  const q = await quote({ tokenIn: A.usd, amountIn: parseEther('2').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
  const first = '0x' + 'a1'.repeat(32);
  await I.apiDepositTx(req({ depositAddress: q.depositAddress, txHash: first, chain: 'oysbio' }));
  const s = await I.apiDepositTx(req({ depositAddress: q.depositAddress, txHash: '0x' + 'b2'.repeat(32), chain: 'remote' }));
  assert.equal(s.txs.deposit, first);
  assert.equal(s.txs.depositChain, 'oysbio');
});

test('dust left at a deposit address after the deadline is not refunded at the solver\'s cost, and anyone can still refund it', async () => {
  reg.intents.quoteTtlSec = 4;
  try {
    const q = await quote({ tokenIn: A.usd, amountIn: parseEther('10').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
    // 0.05 of 10 tUSD: half a percent of the quoted amount
    await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('0.05')], { wallet: U });
    const solverNonce = await C.pub.getTransactionCount({ address: W.account.address });
    await new Promise((r) => setTimeout(r, 5000));
    const s = await untilStatus(q.depositAddress, ['EXPIRED', 'REFUNDED']);
    assert.equal(s.status, 'EXPIRED', s.reason);
    assert.match(s.reason, /too little for an automatic refund/);
    assert.equal(await C.pub.getTransactionCount({ address: W.account.address }), solverNonce, 'the solver sent no transaction for it');
    assert.equal(await read(A.usd, art('SimpleToken').abi, 'balanceOf', [q.depositAddress]), parseEther('0.05'));
    // the terms from the status are enough for anyone to send it to the refund address
    const t = s.terms;
    const terms = { ...t, minAmountIn: BigInt(t.minAmountIn), minAmountOut: BigInt(t.minAmountOut), precommitment: BigInt(t.precommitment), deadline: BigInt(t.deadline) };
    const u0 = await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address]);
    await write(A.dep, art('OysBioIntentDeposits').abi, 'refund', [terms], { wallet: X });
    assert.equal((await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address])) - u0, parseEther('0.05'));
  } finally {
    reg.intents.quoteTtlSec = 1800;
  }
});

test('dust of the token in, together with the coin sent there by mistake, is refunded: only dust alone is left to the user', async () => {
  reg.intents.quoteTtlSec = 4;
  try {
    const q = await quote({ tokenIn: A.usd, amountIn: parseEther('10').toString(), tokenOut: 'native', action: 'pay', recipient: F.account.address, refundTo: U.account.address });
    await write(A.usd, art('SimpleToken').abi, 'transfer', [q.depositAddress, parseEther('0.05')], { wallet: U });
    // the coin, sent to a deposit address that takes a token
    await C.pub.waitForTransactionReceipt({ hash: await X.sendTransaction({ to: q.depositAddress, value: parseEther('1') }) });
    const u0 = await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address]);
    const c0 = await C.pub.getBalance({ address: U.account.address });
    await new Promise((r) => setTimeout(r, 5000));
    const s = await untilStatus(q.depositAddress, ['EXPIRED', 'REFUNDED']);
    assert.equal(s.status, 'REFUNDED', s.reason);
    assert.equal((await read(A.usd, art('SimpleToken').abi, 'balanceOf', [U.account.address])) - u0, parseEther('0.05'));
    assert.equal((await C.pub.getBalance({ address: U.account.address })) - c0, parseEther('1'));
    assert.equal(await C.pub.getBalance({ address: q.depositAddress }), 0n);
  } finally {
    reg.intents.quoteTtlSec = 1800;
  }
});
