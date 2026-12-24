// Round 5 tool review, NEW-toolreview-01 (regression): Across carries addresses in bytes32 words. The page compared
// only the last 20 bytes of the recipient (with instructions), the delivered asset, the token payer and the token paid,
// so a word with other bytes above the address passed. Each case below is accepted clean and must be refused dirty.
//   node --test explorer/test/r5-across-bytes32.test.mjs        (R5_SB=<path of smart-bridge.js to test>, for the old copy)
import { test } from 'node:test';
import assert from 'node:assert/strict';

const SB = process.env.R5_SB ? new URL(process.env.R5_SB, 'file:///').href : new URL('../web/src/lib/smart-bridge.js', import.meta.url).href;
const { standardPins, acrossQuote } = await import(SB);
const { encodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } = await import(new URL('../web/node_modules/viem/_esm/index.js', import.meta.url).href);

const sp = standardPins(69797);
const SENDER = '0x1234567890abcdef1234567890abcdef12345678';
const RCPT = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const Z = '0x0000000000000000000000000000000000000000';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const PERIPHERY = '0x97ccdbea4632140639ad5ea9b944aa034eb15fd4';
const BASE_SPOKE = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64';
const HANDLER = '0x0f7ae28de1c8532170ad4ee566b5801485c13a0e';
const ARB_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
const ETH_USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const LOGGER = '0xbf75133b48b0a42ab9374027902e83c5e2949034';
const FEE = sp.feeRecipient;
const OUT = 9_989_000_000_000_000n;
const PRICES = { usd: 1, eth: 2000, sol: 150 };
const json = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const ACROSS = parseAbi([
  'struct AcrossFees { uint256 amount; address recipient; }',
  'struct BaseDepositData { address inputToken; bytes32 outputToken; uint256 outputAmount; address depositor; bytes32 recipient; uint256 destinationChainId; bytes32 exclusiveRelayer; uint32 quoteTimestamp; uint32 fillDeadline; uint32 exclusivityParameter; bytes message; }',
  'struct SwapAndDepositData { AcrossFees submissionFees; BaseDepositData depositData; address swapToken; address exchange; uint8 transferType; uint256 swapTokenAmount; uint256 minExpectedInputTokenAmount; bytes routerCalldata; bool enableProportionalAdjustment; address spokePool; uint256 nonce; }',
  'function swapAndBridge(SwapAndDepositData swapAndDepositData)',
  'function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  'function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
]);
const HANDLER_ABI = parseAbi(['function drainLeftoverTokens(address token, address destination)', 'function makeCallWithBalance(address target, bytes callData, uint256 value, (address token, uint256 offset)[] replacement)', 'function transfer(address to, uint256 amount)', 'function withdraw(uint256 amount)']);
const b32 = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
// the same address with one byte above it that is not zero: Across reads such a word as another value
const dirty = (a) => '0xe2' + b32(a).slice(4);
const call = (target, functionName, args, value = 0n) => ({ target, callData: functionName ? encodeFunctionData({ abi: HANDLER_ABI, functionName, args }) : '0x', value });
const instructions = (calls) => encodeAbiParameters(parseAbiParameters('((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)'), [{ calls, fallbackRecipient: Z }]);
const coinCalls = () => [
  call(HANDLER, 'makeCallWithBalance', [ARB_WETH, encodeFunctionData({ abi: HANDLER_ABI, functionName: 'withdraw', args: [OUT] }), 0n, [{ token: ARB_WETH, offset: 4n }]]),
  call(FEE, null, [], (OUT * 2n) / 100n),
  call(HANDLER, 'drainLeftoverTokens', [Z, RCPT]),
  call(HANDLER, 'drainLeftoverTokens', [ARB_WETH, RCPT]),
  call(LOGGER, null, [], 0n),
];
const usdtCalls = () => [call(ETH_USDT, 'transfer', [FEE, 390_000n]), call(HANDLER, 'drainLeftoverTokens', [ETH_USDT, RCPT]), call(LOGGER, null, [], 0n)];
const w = (o, k, a) => (o[k] ? dirty : b32)(a);
const native = (o = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'depositNative', args: [BASE_SPOKE, SENDER, w(o, 'to', o.direct ? RCPT : HANDLER), '0x4200000000000000000000000000000000000006', 10000000000000000n, w(o, 'out', ARB_WETH), OUT, 42161n, b32(Z), 1, 2, 3, o.direct ? '0x' : instructions(coinCalls())] });
const token = (o = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'deposit', args: [w(o, 'payer', SENDER), w(o, 'to', HANDLER), w(o, 'in', USDC), w(o, 'out', ETH_USDT), 20000000n, 19_900_000n, 1n, b32(Z), 1, 2, 0, instructions(usdtCalls())] });
const swap = (o = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'swapAndBridge', args: [{
  submissionFees: { amount: 0n, recipient: Z },
  depositData: { inputToken: '0x4200000000000000000000000000000000000006', outputToken: w(o, 'out', ARB_WETH), outputAmount: OUT, depositor: SENDER, recipient: w(o, 'to', HANDLER), destinationChainId: 42161n, exclusiveRelayer: b32(Z), quoteTimestamp: 1, fillDeadline: 2, exclusivityParameter: 3, message: instructions(coinCalls()) },
  swapToken: USDC, exchange: '0x0000000000001ff3684f28c67538d4d072c22734', transferType: 0, swapTokenAmount: 20000000n, minExpectedInputTokenAmount: 10_000_000_000_000_000n, routerCalldata: '0x1234', enableProportionalAdjustment: true, spokePool: BASE_SPOKE, nonce: 0n,
}] });
function answer({ to = PERIPHERY, value = '10000000000000000', data, inAddr = Z, outAddr = Z, outChain = 42161, inputAmount, min = '9788000000000000' }) {
  return {
    inputToken: { chainId: 8453, address: inAddr }, outputToken: { chainId: outChain, address: outAddr }, inputAmount: inputAmount || '10000000000000000',
    expectedOutputAmount: min, minOutputAmount: min, expectedFillTime: 1, fees: { total: { amountUsd: '0.3436', pct: '21000000000000000' } }, approvalTxns: null,
    swapTx: { chainId: 8453, to, value, data },
  };
}
const ask = { sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: SENDER, recipient: RCPT };
const coin = (data) => acrossQuote({ ...ask, fetchImpl: json(answer({ data })) });
const tok = (data) => acrossQuote({ ...ask, from: 'base-usdc', to: 'eth-usdt', amount: '20000000', fetchImpl: json(answer({ to: BASE_SPOKE, value: '0', inAddr: USDC, outAddr: ETH_USDT, outChain: 1, inputAmount: '20000000', min: '19500000', data })) });
const swp = (data) => acrossQuote({ ...ask, from: 'base-usdc', amount: '20000000', usd: PRICES, fetchImpl: json(answer({ value: '0', inAddr: USDC, inputAmount: '20000000', data })) });
const REFUSED = /answered with .*Nothing was sent; choose another route/;

test('R5 bytes32: the clean answers are accepted (the cases below only add one dirty byte)', async () => {
  assert.equal((await coin(native())).plan.tx.to, PERIPHERY);
  assert.equal((await coin(native({ direct: true }))).plan.tx.to, PERIPHERY);
  assert.equal((await tok(token())).plan.tx.to, BASE_SPOKE);
  assert.equal((await swp(swap())).plan.tx.to, PERIPHERY);
});

test('R5 bytes32: the coin deposit is refused with a dirty recipient (handler or direct) or a dirty delivered asset', async () => {
  await assert.rejects(coin(native({ to: true })), REFUSED, 'recipient = handler with a dirty upper byte');
  await assert.rejects(coin(native({ to: true, direct: true })), REFUSED, 'recipient = the user with a dirty upper byte');
  await assert.rejects(coin(native({ out: true })), REFUSED, 'delivered asset with a dirty upper byte');
});

test('R5 bytes32: the token deposit is refused with a dirty payer, asset paid, recipient or delivered asset', async () => {
  await assert.rejects(tok(token({ payer: true })), REFUSED, 'payer (refund address) with a dirty upper byte');
  await assert.rejects(tok(token({ in: true })), REFUSED, 'asset paid with a dirty upper byte');
  await assert.rejects(tok(token({ to: true })), REFUSED, 'recipient with a dirty upper byte');
  await assert.rejects(tok(token({ out: true })), REFUSED, 'delivered asset with a dirty upper byte');
});

test('R5 bytes32: the swap before the bridge is refused with a dirty delivered asset or recipient', async () => {
  await assert.rejects(swp(swap({ out: true })), REFUSED, 'delivered asset with a dirty upper byte');
  await assert.rejects(swp(swap({ to: true })), REFUSED, 'recipient with a dirty upper byte');
});
