// Across pays through a public contract (its MulticallHandler). What the instructions leave there can be taken by anybody, so the
// delivered asset, and the coin after an unwrap, must be handed to the recipient after the last call that touches it.
// The wallet's copy of the module is checked with the same cases.
//   node --test explorer/test/fv3-across-drain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { encodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } = await import(new URL('../web/node_modules/viem/_esm/index.js', import.meta.url).href);
const A = '0x1234567890abcdef1234567890abcdef12345678', RCPT = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd', Z = '0x' + '0'.repeat(40);
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7', WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
const HANDLER = '0x0f7ae28de1c8532170ad4ee566b5801485c13a0e', SPOKE = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64', PERIPHERY = '0x97ccdbea4632140639ad5ea9b944aa034eb15fd4';
const OTHER = '0x' + '44'.repeat(20);
const ABI = parseAbi([
  'function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  'function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  'function drainLeftoverTokens(address token, address destination)', 'function withdraw(uint256 amount)', 'function transfer(address to, uint256 amount)',
  'function makeCallWithBalance(address target, bytes callData, uint256 value, (address token, uint256 offset)[] replacement)',
]);
const enc = (functionName, args) => encodeFunctionData({ abi: ABI, functionName, args });
const b32 = (a) => '0x' + a.slice(2).padStart(64, '0');
const OUT = 9_989_000_000_000_000n;
const drain = (token) => ({ target: HANDLER, callData: enc('drainLeftoverTokens', [token, RCPT]), value: 0n });
const unwrap = (replacement = [{ token: WETH, offset: 4n }]) => ({ target: HANDLER, callData: enc('makeCallWithBalance', [WETH, enc('withdraw', [OUT]), 0n, replacement]), value: 0n });
const message = (calls) => encodeAbiParameters(parseAbiParameters('((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)'), [{ calls, fallbackRecipient: Z }]);

for (const [name, file] of [['explorer', '../web/src/lib/smart-bridge.js'], ['wallet', '../../wallet/src/core/smart-bridge.js']]) {
  if (!fs.existsSync(new URL(file, import.meta.url))) { test(name, { skip: 'this module is not in this copy' }, () => {}); continue; }
  const { standardPins, acrossQuote } = await import(file);
  const sp = standardPins(69797);
  const fee = (value) => ({ target: sp.feeRecipient, callData: '0x', value });
  const ask = (over, answer) => acrossQuote({ sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: A, recipient: RCPT, ...over, fetchImpl: async () => ({ ok: true, status: 200, json: async () => answer }) });
  const answer = (o) => ({ expectedOutputAmount: o.min, minOutputAmount: o.min, expectedFillTime: 1, fees: { total: { amountUsd: '0.3', pct: '21000000000000000' } }, approvalTxns: null, ...o });
  const coin = (calls) => ask({}, answer({
    min: '9788000000000000', inputToken: { chainId: 8453, address: Z }, outputToken: { chainId: 42161, address: Z }, inputAmount: '10000000000000000',
    swapTx: { chainId: 8453, to: PERIPHERY, value: '10000000000000000', data: enc('depositNative', [SPOKE, A, b32(HANDLER), '0x4200000000000000000000000000000000000006', 10000000000000000n, b32(WETH), OUT, 42161n, b32(Z), 1, 2, 0, message(calls)]) },
  }));
  const token = (calls) => ask({ from: 'base-usdc', to: 'eth-usdt', amount: '20000000' }, answer({
    min: '19500000', inputToken: { chainId: 8453, address: USDC }, outputToken: { chainId: 1, address: USDT }, inputAmount: '20000000',
    swapTx: { chainId: 8453, to: SPOKE, value: '0', data: enc('deposit', [b32(A), b32(HANDLER), b32(USDC), b32(USDT), 20000000n, 19_900_000n, 1n, b32(Z), 1, 2, 0, message(calls)]) },
  }));
  const left = /never hand the asset to the recipient/;

  test(`${name}: honest instructions are accepted`, async () => {
    assert.ok((await coin([unwrap(), fee(OUT / 50n), drain(Z), drain(WETH)])).plan);
    assert.ok((await coin([unwrap([]), drain(WETH), drain(Z)])).plan, 'an amount written in the call: what is left of the wrapped coin is handed over too');
    assert.ok((await token([{ target: USDT, callData: enc('transfer', [sp.feeRecipient, 390_000n]), value: 0n }, drain(USDT)])).plan);
  });
  test(`${name}: a drain of another token does not count as handing the asset over`, async () => {
    await assert.rejects(coin([unwrap(), drain(OTHER)]), left);
    await assert.rejects(token([drain(OTHER)]), left);
    await assert.rejects(token([drain(Z)]), left);
  });
  test(`${name}: the coin handed over before it is unwrapped stays in the handler: refused`, async () => {
    await assert.rejects(coin([drain(Z), drain(WETH), unwrap()]), left);
    await assert.rejects(coin([unwrap(), drain(WETH)]), left);
    await assert.rejects(coin([unwrap([]), drain(Z)]), left, 'a small amount unwrapped, the rest left as the wrapped coin');
  });
  test(`${name}: the amount to unwrap is replaced by the balance of the delivered asset only`, async () => {
    for (const r of [[{ token: OTHER, offset: 4n }], [{ token: WETH, offset: 0n }], [{ token: WETH, offset: 4n }, { token: OTHER, offset: 4n }]]) await assert.rejects(coin([unwrap(r), drain(Z), drain(WETH)]), /call this page does not accept/);
  });
}
