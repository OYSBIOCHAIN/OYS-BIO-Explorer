// Audit lane AK (26 December 2026), the OysBio DEX pages:
//   AK-1  a token pasted by address keeps no hidden (control, bidirectional, zero-width) characters and no odd decimals;
//   AK-2  the price impact is said in words from 3%, not only by the colour of the number;
//   AK-3  a token that keeps part of every transfer: an exact-input swap stops instead of paying less than "Minimum
//         received", an exact output is only built for trusted routes, and the pool tokens of such a pool can be taken out.
// The AK-3 part runs the vendored Uniswap V2 contracts on a local OysBio chain with a 1% fee-on-transfer token.
//   node --test explorer/test/continuous-20261226-ak.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, decodeFunctionData, toFunctionSelector, parseEther } from 'viem';
import { cleanTokenText, importedTokenFacts, exactOutAllowed, MAX_TOKEN_DECIMALS } from '../web/src/lib/dex-guard.js';
import { ROUTER_ABI, NATIVE, swapCall, withSlippage } from '../web/src/lib/swap-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const ven = (n) => JSON.parse(read(`contracts/vendor/uniswap-v2/${n}.json`));
const art = (n) => JSON.parse(read(`contracts/artifacts/${n}.json`));

// ---- AK-1 ----
test('AK-1: hidden characters leave the symbol and name of a pasted token, as on the server', () => {
  assert.equal(cleanTokenText('US\u200bDC', 16), 'USDC');
  assert.equal(cleanTokenText('\u202eCDSU', 16), 'CDSU', 'a right-to-left override cannot reorder the text after it');
  assert.equal(cleanTokenText(' \u2066OYS\u2069\u0000\u00ad ', 16), 'OYS');
  assert.equal(cleanTokenText('A'.repeat(40), 16), 'A'.repeat(16));
  assert.equal(cleanTokenText('😀'.repeat(20), 16), '😀'.repeat(16), 'counted in characters, never cut inside one');
  assert.equal(cleanTokenText('\u200b\u200e', 16), '');
  assert.equal(cleanTokenText(null, 16), '');
  // the same set as explorer/lib/tokenmeta.js
  const server = read('explorer/lib/tokenmeta.js').match(/const HIDDEN = (\/.*\/g);/)[1];
  assert.equal(read('explorer/web/src/lib/dex-guard.js').match(/export const HIDDEN_CHARS = (\/.*\/g);/)[1], server);
});

test('AK-1: a pasted token with more than 36 decimals is refused; empty text gets the server fallbacks', () => {
  assert.deepEqual(importedTokenFacts({ symbol: 'T\u200bKN', name: 'Token\u202e', decimals: 6 }), { symbol: 'TKN', name: 'Token', decimals: 6 });
  assert.deepEqual(importedTokenFacts({ symbol: '\u200b', name: '', decimals: 18 }), { symbol: '???', name: 'Unknown token', decimals: 18 });
  assert.equal(importedTokenFacts({ symbol: 'X', name: 'X', decimals: MAX_TOKEN_DECIMALS }).decimals, 36);
  for (const d of [37, 77, 255, -1, 1.5, NaN, 'x']) assert.throws(() => importedTokenFacts({ symbol: 'X', name: 'X', decimals: d }), /decimals/);
  const dex = read('explorer/web/src/lib/dex.js');
  assert.match(dex, /\.\.\.importedTokenFacts\(\{ symbol, decimals, name \}\)/, 'importToken keeps only the cleaned facts');
  assert.doesNotMatch(dex, /symbol: String\(symbol\)\.slice/);
});

// ---- AK-2 ----
test('AK-2: the ticket says the price impact in words from 3%, strongly from 10%', () => {
  const v = read('explorer/web/src/components/SwapTicket.vue');
  assert.match(v, /const impactWarn = computed\(\(\) => !!route\.value && !route\.value\.wrap && impact\.value > 0\.03\);/);
  assert.match(v, /<p v-if="impactWarn" class="st-warn" :class="\{ bad: impact > 0\.1 \}" role="status" data-test="impact-warn">/);
  assert.match(v, /High price impact/);
  assert.match(v, /if \(impact\.value > 0\.15\) return \{ label: 'Price impact above 15%', ok: false \};/, 'above 15% still not sent');
});

// ---- AK-3, the page side ----
const W = '0x' + 'a'.repeat(40);
const USDC = '0x' + 'b'.repeat(40);
const ODD = '0x' + 'c'.repeat(40);
const tokens = { [USDC]: { address: USDC, listed: true }, [ODD]: { address: ODD, listed: false } };
const tokenOf = (a) => tokens[String(a).toLowerCase()] || null;

test('AK-3: an exact output is only allowed when every token of the path is trusted', () => {
  assert.equal(exactOutAllowed([W, USDC], tokenOf, W), true);
  assert.equal(exactOutAllowed([USDC, W], tokenOf, W), true);
  assert.equal(exactOutAllowed([W, ODD], tokenOf, W), false);
  assert.equal(exactOutAllowed([USDC, ODD, W], tokenOf, W), false, 'an untrusted middle hop counts too');
  assert.equal(exactOutAllowed([], tokenOf, W), false);
  assert.equal(exactOutAllowed(null, tokenOf, W), false);
});

test('AK-3: an exact input uses the router functions that check what really arrives', () => {
  const base = { amountIn: 1000n, amountOut: 990n, minOut: 985n, maxIn: 1005n, path: [W, USDC], recipient: '0x' + '1'.repeat(40), deadline: 99n };
  let c = swapCall({ ...base, from: NATIVE, to: USDC, exactOut: false });
  assert.deepEqual(c, { functionName: 'swapExactETHForTokensSupportingFeeOnTransferTokens', args: [985n, base.path, base.recipient, 99n], value: 1000n });
  c = swapCall({ ...base, from: USDC, to: NATIVE, exactOut: false, path: [USDC, W] });
  assert.deepEqual(c, { functionName: 'swapExactTokensForETHSupportingFeeOnTransferTokens', args: [1000n, 985n, [USDC, W], base.recipient, 99n], value: 0n });
  c = swapCall({ ...base, from: USDC, to: ODD, exactOut: false, path: [USDC, W, ODD] });
  assert.equal(c.functionName, 'swapExactTokensForTokensSupportingFeeOnTransferTokens');
  assert.deepEqual(c.args, [1000n, 985n, [USDC, W, ODD], base.recipient, 99n]);
  // exact output: the usual functions, the coin sent is the "Maximum paid" (the router refunds the rest)
  assert.deepEqual(swapCall({ ...base, from: NATIVE, to: USDC, exactOut: true }), { functionName: 'swapETHForExactTokens', args: [990n, base.path, base.recipient, 99n], value: 1005n });
  assert.equal(swapCall({ ...base, from: USDC, to: NATIVE, exactOut: true }).functionName, 'swapTokensForExactETH');
  assert.equal(swapCall({ ...base, from: USDC, to: ODD, exactOut: true }).functionName, 'swapTokensForExactTokens');
});

test('AK-3: the page ABI of the new router functions has the selectors of the deployed Router02 build', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'contracts/vendor/uniswap-v2/UniswapV2Router02.json')) && 'needs the full repository' }, () => {
  const vendored = ven('UniswapV2Router02').abi.filter((x) => x.type === 'function');
  for (const name of ['swapExactTokensForTokensSupportingFeeOnTransferTokens', 'swapExactETHForTokensSupportingFeeOnTransferTokens', 'swapExactTokensForETHSupportingFeeOnTransferTokens', 'removeLiquidityETHSupportingFeeOnTransferTokens']) {
    const mine = ROUTER_ABI.find((x) => x.name === name);
    const theirs = vendored.find((x) => x.name === name);
    assert.ok(mine && theirs, name);
    assert.equal(toFunctionSelector(mine), toFunctionSelector(theirs), name);
    assert.equal(mine.stateMutability, theirs.stateMutability, name);
  }
  const dex = read('explorer/web/src/lib/dex.js');
  assert.match(dex, /if \(exactOut && !exactOutAllowed\(route\.path, tokenOf, dex\.info\.woys\)\) throw new Error\(EXACT_OUT_REFUSED\);/);
  assert.match(dex, /const c = swapCall\(\{ from, to, exactOut,/);
  assert.match(dex, /functionName: 'removeLiquidityETHSupportingFeeOnTransferTokens'/);
  assert.doesNotMatch(dex, /functionName: 'removeLiquidityETH',/);
  assert.doesNotMatch(dex, /fnName = 'swapExact/);
  const v = read('explorer/web/src/components/SwapTicket.vue');
  assert.match(v, /if \(exactOutBlocked\.value\) return \{ label: 'Type the amount you pay', ok: false \};/);
  assert.match(v, /data-test="exact-out-blocked"/);
});

// ---- AK-3 on a chain: the vendored contracts and a token that keeps 1% of every transfer ----
let C, A0, B0, startChain;
const R = {};
const node = process.env.OYSBIO_BIN || path.join(REPO, 'bin', process.platform === 'win32' ? 'oysbio.exe' : 'oysbio-linux-amd64');
const chainOk = fs.existsSync(node);
async function deploy(a, args = []) {
  const hash = await A0.deployContract({ abi: a.abi, bytecode: a.bytecode, args, gas: 8_000_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress;
}
// sends and returns the receipt status ('success' or 'reverted'); a gas limit is given, so a revert is mined, not estimated away
async function sendAs(w, to, abi, functionName, args, value = 0n, gas = 1_000_000n) {
  const hash = await w.sendTransaction({ to, data: encodeFunctionData({ abi, functionName, args }), value, gas });
  return (await C.pub.waitForTransactionReceipt({ hash })).status;
}
const rd = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const deadline = async () => (await C.pub.getBlock()).timestamp + 600n;

describe('AK-3 on a local chain (vendored Uniswap V2 and a token that keeps 1%)', { skip: !chainOk && 'no node program' }, () => {
  before(async () => {
    ({ startChain } = await import(new URL(`file:///${path.join(REPO, 'contracts', 'test', 'devchain.mjs').replace(/\\/g, '/')}`).href));
    C = await startChain({ port: 33140, accounts: 3 });
    [A0, B0] = C.wallets;
    const [WOYS, Factory, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02'].map(ven);
    R.Pair = ven('UniswapV2Pair').abi;
    R.Factory = Factory.abi;
    R.Router = Router.abi;
    R.woys = await deploy(WOYS);
    R.factory = await deploy(Factory, [A0.account.address]);
    R.router = await deploy(Router, [R.factory, R.woys]);
    const FOT = art('FeeOnTransferToken');
    R.Fee = FOT.abi;
    R.fee = await deploy(FOT);
    // a pool of 100,000 FEE and 1,000 coins; the deployer approves the router for its tokens
    assert.equal(await sendAs(A0, R.fee, R.Fee, 'approve', [R.router, 2n ** 255n]), 'success');
    assert.equal(await sendAs(A0, R.router, R.Router, 'addLiquidityETH', [R.fee, parseEther('100000'), 0n, 0n, A0.account.address, await deadline()], parseEther('1000'), 6_000_000n), 'success', 'the first deposit also creates the pool');
    R.pair = await rd(R.factory, R.Factory, 'getPair', [R.fee, R.woys]);
  });
  after(async () => {
    if (C) await C.stop();
  });

  test('AK-3 on a chain: the old exact-input swap paid less than "Minimum received"; the one the page now sends stops', async () => {
    const me = B0.account.address;
    const amountIn = parseEther('1');
    const path = [R.woys, R.fee];
    const quoted = (await rd(R.router, R.Router, 'getAmountsOut', [amountIn, path]))[1];
    const minOut = withSlippage(quoted, 50); // the page's default tolerance, 0.5%
    // before (swapExactETHForTokens): mined, and the wallet got 1% less than the minimum it was shown
    let b = await rd(R.fee, R.Fee, 'balanceOf', [me]);
    assert.equal(await sendAs(B0, R.router, R.Router, 'swapExactETHForTokens', [minOut, path, me, await deadline()], amountIn), 'success');
    const got = (await rd(R.fee, R.Fee, 'balanceOf', [me])) - b;
    assert.ok(got < minOut, `the old function delivered ${got} under the minimum ${minOut}`);
    // after: the call the page builds (swapCall) stops when less than the minimum would arrive
    const q2 = (await rd(R.router, R.Router, 'getAmountsOut', [amountIn, path]))[1];
    let c = swapCall({ from: NATIVE, to: R.fee, exactOut: false, amountIn, minOut: withSlippage(q2, 50), path, recipient: me, deadline: await deadline() });
    b = await rd(R.fee, R.Fee, 'balanceOf', [me]);
    assert.equal(await sendAs(B0, R.router, ROUTER_ABI, c.functionName, c.args, c.value), 'reverted');
    assert.equal(await rd(R.fee, R.Fee, 'balanceOf', [me]), b, 'nothing arrived and nothing was spent but gas');
    // with a tolerance above the token's own 1%, it goes through and at least the minimum arrives
    const q3 = (await rd(R.router, R.Router, 'getAmountsOut', [amountIn, path]))[1];
    const min3 = withSlippage(q3, 200);
    c = swapCall({ from: NATIVE, to: R.fee, exactOut: false, amountIn, minOut: min3, path, recipient: me, deadline: await deadline() });
    assert.equal(await sendAs(B0, R.router, ROUTER_ABI, c.functionName, c.args, c.value), 'success');
    assert.ok((await rd(R.fee, R.Fee, 'balanceOf', [me])) - b >= min3);
  });

  test('AK-3 on a chain: selling the fee token for the coin works only with the new function, with its minimum kept', async () => {
    const me = B0.account.address;
    const amountIn = parseEther('50');
    const path = [R.fee, R.woys];
    assert.equal(await sendAs(B0, R.fee, R.Fee, 'approve', [R.router, amountIn * 2n]), 'success');
    const quoted = (await rd(R.router, R.Router, 'getAmountsOut', [amountIn, path]))[1];
    // before: swapExactTokensForETH stops (the pool receives 1% less than the router computed: UniswapV2: K)
    assert.equal(await sendAs(B0, R.router, R.Router, 'swapExactTokensForETH', [amountIn, withSlippage(quoted, 50), path, me, await deadline()]), 'reverted');
    // after: the supporting form goes through and checks the coin that really comes out
    const c = swapCall({ from: R.fee, to: NATIVE, exactOut: false, amountIn, minOut: withSlippage(quoted, 200), path, recipient: me, deadline: await deadline() });
    const b = await C.pub.getBalance({ address: me });
    const hash = await B0.sendTransaction({ to: R.router, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: c.functionName, args: c.args }), value: c.value, gas: 1_000_000n });
    const r = await C.pub.waitForTransactionReceipt({ hash });
    assert.equal(r.status, 'success');
    const cost = r.gasUsed * r.effectiveGasPrice;
    assert.ok((await C.pub.getBalance({ address: me })) + cost - b >= withSlippage(quoted, 200));
  });

  test('AK-3 on a chain: pool tokens of the fee token come out only with removeLiquidityETHSupportingFeeOnTransferTokens', async () => {
    const me = A0.account.address;
    const lp = (await rd(R.pair, R.Pair, 'balanceOf', [me])) / 10n;
    assert.equal(await sendAs(A0, R.pair, R.Pair, 'approve', [R.router, lp * 3n]), 'success');
    // before: removeLiquidityETH stops (the router got 1% fewer tokens than it tries to pass on), the pool tokens are stuck
    assert.equal(await sendAs(A0, R.router, R.Router, 'removeLiquidityETH', [R.fee, lp, 0n, 0n, me, await deadline()]), 'reverted');
    // after: the form dex.js now sends
    const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'removeLiquidityETHSupportingFeeOnTransferTokens', args: [R.fee, lp, 0n, 0n, me, await deadline()] });
    assert.equal(decodeFunctionData({ abi: R.Router, data }).functionName, 'removeLiquidityETHSupportingFeeOnTransferTokens', 'the deployed build knows this call');
    const before = await rd(R.pair, R.Pair, 'balanceOf', [me]);
    const hash = await A0.sendTransaction({ to: R.router, data, gas: 1_000_000n });
    assert.equal((await C.pub.waitForTransactionReceipt({ hash })).status, 'success');
    assert.equal(await rd(R.pair, R.Pair, 'balanceOf', [me]), before - lp);
  });
});
