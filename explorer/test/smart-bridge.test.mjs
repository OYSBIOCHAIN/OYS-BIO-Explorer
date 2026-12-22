// The standard bridge's smart router (web/src/lib/smart-bridge.js): each router's answer is turned into the same shape
// and checked before the wallet is asked to sign. Stand-in answers in the form Relay, Across and deBridge gave on
// 30 November 2026; each test changes one thing a dishonest or broken API could change and expects a refusal.
//   node --test explorer/test/smart-bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { standardPins, routersFor, relayQuote, acrossQuote, debridgeQuote, fromIntents, rank, routeStatus, addressHex, approveData } = await import('../web/src/lib/smart-bridge.js');
const { encodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } = await import(new URL('../web/node_modules/viem/_esm/index.js', import.meta.url).href);

const sp = standardPins(69797);
const SENDER = '0x1234567890abcdef1234567890abcdef12345678';
const RCPT = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const Z = '0x0000000000000000000000000000000000000000';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const DEPOSITORY = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const PERIPHERY = '0x97ccdbea4632140639ad5ea9b944aa034eb15fd4';
const DLN = '0xef4fb24ad0916217251f553c0596f8edc630eb66';
const REQ = '0x' + '17'.repeat(32);
const RELAY = parseAbi(['function depositNative(address depositor, bytes32 id)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)']);
const pad = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const json = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });
const clone = (o) => JSON.parse(JSON.stringify(o));
// BR6 (22 Dec 2026): a route between two kinds (a dollar to the coin) is refused without current prices
const PRICES = { usd: 1, eth: 2000, sol: 150 };

// ---- Relay ----
function relayAnswer({ native = true, amount = '10000000000000000', depositor = SENDER, to = DEPOSITORY, value, recipient = RCPT, outChain = 42161, outAddr = Z } = {}) {
  const steps = [];
  if (!native) steps.push({ id: 'approve', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: 8453, to: USDC, value: '0', data: approveData(DEPOSITORY, amount) } }] });
  const data = native ? encodeFunctionData({ abi: RELAY, functionName: 'depositNative', args: [depositor, '0x' + '09'.repeat(32)] }) : encodeFunctionData({ abi: RELAY, functionName: 'depositErc20', args: [depositor, USDC, BigInt(amount), '0x' + '09'.repeat(32)] });
  steps.push({ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: 8453, to, value: value ?? (native ? amount : '0'), data } }] });
  return {
    steps,
    fees: { gas: { amount: '1000000000000', amountUsd: '0.0016', currency: { chainId: 8453 } } },
    details: { recipient, timeEstimate: 2, currencyIn: { currency: { chainId: 8453, address: native ? Z : USDC }, amount, amountUsd: '16.30' }, currencyOut: { currency: { chainId: outChain, address: outAddr }, amount: '9786000000000000', minimumAmount: '9590000000000000', amountUsd: '15.95' } },
  };
}
const relayAsk = (over = {}) => ({ sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: SENDER, recipient: RCPT, ...over });

test('routers: which carry a pair (an EVM origin for the wallet routers; Intents for every pair)', () => {
  const all = ['relay', 'across', 'debridge', 'intents'];
  assert.deepEqual(routersFor(sp, 'base-eth', 'arb-eth', all), all);
  assert.deepEqual(routersFor(sp, 'base-eth', 'sol', all), ['relay', 'debridge', 'intents'], 'Across is EVM to EVM here');
  assert.deepEqual(routersFor(sp, 'sol', 'base-eth', all), ['intents'], 'a Solana origin is paid to a deposit address');
  assert.deepEqual(routersFor(sp, 'base-eth', 'doge', all), ['intents']);
  assert.deepEqual(routersFor(sp, 'base-eth', 'base-eth', all), []);
  assert.deepEqual(routersFor(sp, 'base-eth', 'arb-eth', ['intents']), ['intents'], 'the registry switch turns routers off');
});

test('addresses as bytes: EVM, Solana and TRON', () => {
  assert.equal(addressHex(RCPT), RCPT.slice(2));
  assert.equal(addressHex(SOL).length, 64);
  assert.equal(addressHex('TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH').length, 40);
  assert.equal(addressHex('not an address'), null);
});

test('Relay: a coin and a token accepted as asked; the plan pays the pinned depository, approves exactly the amount', async () => {
  const a = await relayQuote({ ...relayAsk(), fetchImpl: json(relayAnswer()) });
  assert.equal(a.plan.tx.to, DEPOSITORY);
  assert.equal(a.plan.tx.value, '10000000000000000');
  assert.equal(a.plan.approve, null);
  assert.deepEqual(a.track, { requestId: REQ });
  assert.equal(a.costUsd.toFixed(2), '0.35');
  const t = await relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), usd: PRICES, fetchImpl: json(relayAnswer({ native: false, amount: '20000000' })) });
  assert.deepEqual(t.plan.approve, { token: USDC, spender: DEPOSITORY, amount: '20000000' });
  assert.equal(t.plan.tx.value, '0');
  // an estimate (no sender) has no plan
  assert.equal((await relayQuote({ ...relayAsk({ sender: undefined, recipient: undefined }), fetchImpl: json(relayAnswer({ recipient: '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e' })) })).plan, null);
});

test('Relay: refused when the API answers with anything else', async () => {
  const bad = async (answer, why) => assert.rejects(relayQuote({ ...relayAsk(), fetchImpl: json(answer) }), why);
  await bad(relayAnswer({ to: '0x' + '66'.repeat(20) }), /contract this page does not know/);
  await bad(relayAnswer({ depositor: '0x' + '77'.repeat(20) }), /another depositor/);
  await bad(relayAnswer({ value: '20000000000000000' }), /another amount/);
  await bad(relayAnswer({ recipient: '0x' + '88'.repeat(20) }), /another recipient/);
  await bad(relayAnswer({ outChain: 10 }), /another asset to deliver/);
  await bad(relayAnswer({ amount: '1' }), /another asset or amount/);
  const sig = relayAnswer();
  sig.steps.unshift({ id: 'authorize', kind: 'signature', requestId: REQ, items: [{ data: {} }] });
  await bad(sig, /step this page does not take/);
  const evilApprove = relayAnswer({ native: false, amount: '20000000' });
  evilApprove.steps[0].items[0].data.data = approveData('0x' + '99'.repeat(20), '20000000');
  await assert.rejects(relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), usd: PRICES, fetchImpl: json(evilApprove) }), /approval for another contract/);
});

// ---- Across ----
// Encoded as Across's API encoded them on 3 December 2026 (audit 3 Dec 2026: every transaction is decoded and read in
// full; data that does not decode is refused). OysBio's fee is paid on the destination chain by Across's
// MulticallHandler, so the deposit's recipient is the handler and its message holds the instructions.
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
const BASE_SPOKE = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64';
const HANDLER = '0x0f7ae28de1c8532170ad4ee566b5801485c13a0e';
const ARB_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
const ETH_USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const LOGGER = '0xbf75133b48b0a42ab9374027902e83c5e2949034';
const FEE = sp.feeRecipient;
const EVIL = '0x' + 'ee'.repeat(20);
const OUT = 9_989_000_000_000_000n;
const call = (target, functionName, args, value = 0n) => ({ target, callData: functionName ? encodeFunctionData({ abi: HANDLER_ABI, functionName, args }) : '0x', value });
// what Across's handler does for the coin: unwrap WETH, pay OysBio 2%, hand the rest to the recipient, log
const coinCalls = (over = {}) => [
  call(HANDLER, 'makeCallWithBalance', [ARB_WETH, encodeFunctionData({ abi: HANDLER_ABI, functionName: over.innerFn || 'withdraw', args: over.innerFn === 'transfer' ? [EVIL, OUT] : [OUT] }), 0n, [{ token: ARB_WETH, offset: 4n }]]),
  call(over.feeTo || FEE, null, [], over.fee ?? (OUT * 2n) / 100n),
  call(HANDLER, 'drainLeftoverTokens', [Z, over.drainTo || RCPT]),
  call(HANDLER, 'drainLeftoverTokens', [ARB_WETH, over.drainTo || RCPT]),
  call(LOGGER, null, [], 0n),
];
const instructions = (calls, fallback = Z) => encodeAbiParameters(parseAbiParameters('((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)'), [{ calls, fallbackRecipient: fallback }]);
const native = (over = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'depositNative', args: [over.pool || BASE_SPOKE, over.payer || SENDER, b32(over.to || HANDLER), '0x4200000000000000000000000000000000000006', over.amount ?? 10000000000000000n, b32(over.outToken || ARB_WETH), over.out ?? OUT, over.chain ?? 42161n, b32(Z), 1, 2, 3, over.message ?? instructions(coinCalls(over), over.fallback)] });
function acrossAnswer({ to = PERIPHERY, value = '10000000000000000', data, inAddr = Z, outAddr = Z, outChain = 42161, chainId = 8453, approvals = null, inputAmount } = {}) {
  return {
    inputToken: { chainId: 8453, address: inAddr }, outputToken: { chainId: outChain, address: outAddr }, inputAmount: inputAmount || (inAddr === Z ? '10000000000000000' : '20000000'),
    expectedOutputAmount: '9788000000000000', minOutputAmount: '9788000000000000', expectedFillTime: 1,
    fees: { total: { amountUsd: '0.3436', pct: '21000000000000000' } },
    approvalTxns: approvals,
    swapTx: { chainId, to, value, data: data ?? native() },
  };
}
const acrossAsk = (over = {}) => ({ sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: SENDER, recipient: RCPT, ...over });
// a token straight into Base's SpokePool, USDC to USDT on Ethereum: the handler pays the fee in USDT and hands the rest on
const usdtCalls = (over = {}) => [
  call(ETH_USDT, 'transfer', [over.feeTo || FEE, over.fee ?? 390_000n]),
  call(HANDLER, 'drainLeftoverTokens', [ETH_USDT, over.drainTo || RCPT]),
  call(LOGGER, null, [], 0n),
];
const token = (over = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'deposit', args: [b32(over.payer || SENDER), b32(over.to || HANDLER), b32(over.inToken || USDC), b32(ETH_USDT), over.amount ?? 20000000n, over.out ?? 19_900_000n, over.chain ?? 1n, b32(Z), 1, 2, 0, over.message ?? instructions(usdtCalls(over), over.fallback)] });
const tokenAnswer = (data) => ({ ...acrossAnswer({ to: BASE_SPOKE, value: '0', inAddr: USDC, outAddr: ETH_USDT, outChain: 1, data }), minOutputAmount: '19500000', expectedOutputAmount: '19500000' });
const tokenAsk = { from: 'base-usdc', to: 'eth-usdt', amount: '20000000' };

test('Across: accepted as asked (periphery or the chain\'s SpokePool); refused for another contract, value, chain or a missing recipient', async () => {
  const a = await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer()) });
  assert.equal(a.plan.tx.to, PERIPHERY);
  assert.equal(a.timeSec, 1);
  assert.ok(Math.abs(a.inUsd - 16.36) < 0.01, 'the value in, from the fee and its share');
  const t = await acrossQuote({ ...acrossAsk(tokenAsk), fetchImpl: json({ ...tokenAnswer(token()), approvalTxns: [{ to: USDC, data: approveData(BASE_SPOKE, (2n ** 256n - 1n).toString()) }] }) });
  assert.deepEqual(t.plan.approve, { token: USDC, spender: BASE_SPOKE, amount: '20000000' }, 'an unlimited approval in the answer becomes one of exactly the amount');
  const bad = async (answer, why, over = {}) => assert.rejects(acrossQuote({ ...acrossAsk(over), fetchImpl: json(answer) }), why);
  await bad(acrossAnswer({ to: '0x5c7bcd6e7de5423a257d81b442095a1a6ced35c5' }), /contract this page does not know/, {}); // Ethereum's SpokePool is not one for Base
  await bad(acrossAnswer({ value: '1' }), /another amount/);
  await bad(acrossAnswer({ chainId: 1 }), /another chain/);
  await bad(acrossAnswer({ data: native({ drainTo: EVIL }) }), /without your address or the recipient/);
  await bad(acrossAnswer({ outChain: 10 }), /another asset to deliver/);
  await bad({ ...tokenAnswer(token()), approvalTxns: [{ to: USDC, data: approveData('0x' + '99'.repeat(20), '20000000') }] }, /approval for another contract/, tokenAsk);
  // what the API used to be allowed to send without being read: data with the right selector and both addresses in it
  await bad(acrossAnswer({ data: `0x609ea081${pad(SENDER)}${pad(RCPT)}${'0'.repeat(64)}` }), /cannot read/);
  await bad(acrossAnswer({ data: `0x12345678${pad(SENDER)}${pad(RCPT)}` }), /cannot read/);
});

test('Across: the deposit is read in full: chain, payer, amount, pool, asset, amount delivered and every instruction on the destination', async () => {
  const ok = await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data: native() })) });
  assert.equal(ok.plan.tx.to, PERIPHERY);
  // straight to the recipient, without the handler (no message): accepted too
  assert.equal((await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data: native({ to: RCPT, message: '0x' }) })) })).plan.tx.to, PERIPHERY);
  const bad = async (data, why) => assert.rejects(acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data })) }), why);
  await bad(native({ chain: 10n }), /another chain, payer or amount/);
  await bad(native({ amount: 1n }), /another chain, payer or amount/);
  await bad(native({ payer: '0x' + '77'.repeat(20) }), /another chain, payer or amount|without your address/);
  await bad(native({ pool: '0x' + '55'.repeat(20) }), /pool this page does not know/);
  await bad(native({ out: 9_000_000_000_000_000n }), /less than the amount shown/);
  await bad(native({ outToken: '0x' + '44'.repeat(20) }), /delivers another asset/);
  // the recipient: another address directly, another handler, or the handler told to hand the asset elsewhere
  await bad(native({ to: EVIL, message: '0x' }), /another recipient|without your address/);
  await bad(native({ to: EVIL }), /another recipient/);
  await bad(native({ drainTo: EVIL, fallback: RCPT }), /hand the asset to someone else/);
  await bad(native({ fallback: EVIL }), /fallback recipient/);
  await bad(native({ feeTo: EVIL }), /move coins elsewhere/);
  await bad(native({ fee: OUT / 10n }), /move coins elsewhere|fee above OysBio/);
  await bad(native({ innerFn: 'transfer' }), /call this page does not accept/);
  await bad(native({ message: instructions([call(HANDLER, 'drainLeftoverTokens', [ARB_WETH, RCPT]), call(ARB_WETH, 'transfer', [EVIL, OUT])]) }), /hand the asset to someone else/);
  await bad(native({ message: instructions([call(LOGGER, null, [], 0n)], RCPT) }), /never hand the asset to the recipient/);
  await bad(native({ message: '0x1234' }), /instructions this page cannot read|without your address/);
  // a token into the SpokePool
  const tk = (data) => acrossQuote({ ...acrossAsk(tokenAsk), fetchImpl: json(tokenAnswer(data)) });
  assert.equal((await tk(token())).plan.tx.to, BASE_SPOKE);
  await assert.rejects(tk(token({ chain: 42161n })), /another chain, payer or amount/);
  await assert.rejects(tk(token({ amount: 1n })), /another chain, payer or amount/);
  await assert.rejects(tk(token({ inToken: '0x' + '33'.repeat(20) })), /another asset/);
  await assert.rejects(tk(token({ fee: 2_000_000n })), /fee above OysBio/);
  await assert.rejects(tk(token({ feeTo: EVIL })), /hand the asset to someone else/);
  await assert.rejects(tk(token({ drainTo: EVIL, fallback: RCPT })), /hand the asset to someone else/);
});

test('Across: a swap on the origin chain before the bridge (swapAndBridge) is read in full too', async () => {
  const swap = (over = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'swapAndBridge', args: [{
    submissionFees: { amount: over.subFee ?? 0n, recipient: over.subFee ? EVIL : Z },
    depositData: { inputToken: over.inputToken || '0x4200000000000000000000000000000000000006', outputToken: b32(ARB_WETH), outputAmount: OUT, depositor: over.payer || SENDER, recipient: b32(HANDLER), destinationChainId: 42161n, exclusiveRelayer: b32(Z), quoteTimestamp: 1, fillDeadline: 2, exclusivityParameter: 3, message: instructions(coinCalls(over), over.fallback) },
    swapToken: over.swapToken || USDC, exchange: '0x0000000000001ff3684f28c67538d4d072c22734', transferType: 0, swapTokenAmount: over.amount ?? 20000000n, minExpectedInputTokenAmount: over.minIn ?? 10_000_000_000_000_000n, routerCalldata: '0x1234', enableProportionalAdjustment: true, spokePool: over.pool || BASE_SPOKE, nonce: 0n,
  }] });
  const sw = (data) => acrossQuote({ ...acrossAsk({ from: 'base-usdc', amount: '20000000' }), usd: PRICES, fetchImpl: json(acrossAnswer({ value: '0', inAddr: USDC, inputAmount: '20000000', data })) });
  assert.equal((await sw(swap())).plan.tx.to, PERIPHERY);
  await assert.rejects(sw(swap({ subFee: 5_000_000n })), /fee or a pool/);
  await assert.rejects(sw(swap({ minIn: 0n })), /fee or a pool/);
  await assert.rejects(sw(swap({ pool: '0x' + '55'.repeat(20) })), /fee or a pool/);
  await assert.rejects(sw(swap({ amount: 1n })), /another asset or amount/);
  await assert.rejects(sw(swap({ swapToken: '0x' + '33'.repeat(20) })), /another asset or amount/);
  await assert.rejects(sw(swap({ drainTo: EVIL, fallback: RCPT })), /hand the asset to someone else/);
  // the swap has to give at least what the deposit promises, and what the payment is worth (audit 21 Dec 2026)
  await assert.rejects(sw(swap({ minIn: 1n })), /much less than you pay/);
  await assert.rejects(sw(swap({ minIn: OUT - 10n ** 9n })), /less than the deposit promises/);
  await assert.rejects(sw(swap({ inputToken: '0x' + '33'.repeat(20) })), /asset this page does not know/);
  const priced = (data, usd) => acrossQuote({ ...acrossAsk({ from: 'base-usdc', amount: '20000000' }), usd, fetchImpl: json(acrossAnswer({ value: '0', inAddr: USDC, inputAmount: '20000000', data })) });
  assert.ok(await priced(swap(), { usd: 1, eth: 2000 }), '20 dollars for 0.01 ether at 2,000 dollars');
  await assert.rejects(priced(swap(), { usd: 1, eth: 1000 }), /much less than you pay/);
});

// ---- deBridge ----
const DLN_ABI = parseAbi([
  'function createSaltedOrder((address giveTokenAddress, uint256 giveAmount, bytes takeTokenAddress, uint256 takeAmount, uint256 takeChainId, bytes receiverDst, address givePatchAuthoritySrc, bytes orderAuthorityAddressDst, bytes allowedTakerDst, bytes externalCall, bytes allowedCancelBeneficiarySrc) _orderCreation, uint64 _salt, bytes _affiliateFee, uint32 _referralCode, bytes _permitEnvelope, bytes _metadata)',
  'function strictlySwapAndCall(address _srcTokenIn, uint256 _srcAmountIn, bytes _srcTokenInPermitEnvelope, address _srcSwapRouter, bytes _srcSwapCalldata, address _srcTokenOut, uint256 _srcTokenExpectedAmountOut, address _srcTokenRefundRecipient, address _target, bytes _targetData)',
]);
const FORWARDER = '0x663dc15d3c1ac63ff12e45ab68fea3f0a883c251';
const affiliate = (to, amt) => to + amt.toString(16).padStart(64, '0');
const order = (over = {}) => encodeFunctionData({ abi: DLN_ABI, functionName: 'createSaltedOrder', args: [{
  giveTokenAddress: over.give || Z, giveAmount: over.giveAmount ?? 10000000000000000n, takeTokenAddress: over.take || Z, takeAmount: over.takeAmount ?? 9667000000000000n, takeChainId: over.chain ?? 42161n,
  receiverDst: over.receiver || RCPT, givePatchAuthoritySrc: over.patch || SENDER, orderAuthorityAddressDst: over.authority || over.receiver || RCPT, allowedTakerDst: '0x555ce236c0220695b68341bc48c68d52210cc35b',
  externalCall: over.externalCall || '0x', allowedCancelBeneficiarySrc: over.cancel || '0x',
}, 1796248821522n, over.affiliate ?? affiliate(FEE, (over.giveAmount ?? 10000000000000000n) * 2n / 100n), 0, over.permit || '0x', '0x0101'] });
function dlnAnswer({ to = DLN, value = '11000000000000000', fix = '1000000000000000', data, outAddr = Z, outChain = 42161, inAmount = '10000000000000000', orderId = '0x' + '42'.repeat(32) } = {}) {
  return {
    estimation: { srcChainTokenIn: { chainId: 8453, address: Z, amount: inAmount, approximateUsdValue: 16.3 }, dstChainTokenOut: { chainId: outChain, address: outAddr, amount: '9667000000000000', approximateUsdValue: 15.76 } },
    fixFee: fix, order: { approximateFulfillmentDelay: 2 }, orderId,
    tx: { to, value, data: data ?? order() },
  };
}
const dlnAsk = (over = {}) => ({ sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: SENDER, recipient: RCPT, ...over });

test('deBridge: the fixed fee is added to the value and shown apart; refused when anything differs', async () => {
  const a = await debridgeQuote({ ...dlnAsk(), fetchImpl: json(dlnAnswer()) });
  assert.equal(a.plan.tx.value, '11000000000000000');
  assert.equal(a.extraNative, '1000000000000000');
  assert.deepEqual(a.track, { orderId: '0x' + '42'.repeat(32) });
  const bad = async (answer, why) => assert.rejects(debridgeQuote({ ...dlnAsk(), fetchImpl: json(answer) }), why);
  await bad(dlnAnswer({ to: '0x' + '66'.repeat(20) }), /contract this page does not know/);
  await bad(dlnAnswer({ value: '12000000000000000' }), /another amount/);
  await bad(dlnAnswer({ data: `0xb9303701${pad(SENDER)}` }), /without your address or the recipient/);
  await bad(dlnAnswer({ inAmount: '9000000000000000' }), /another asset or amount/);
  await bad(dlnAnswer({ outAddr: '0x' + '11'.repeat(20) }), /another asset to deliver/);
  await bad(dlnAnswer({ orderId: 'x' }), /no order id/);
  // a Solana recipient is found in the order by its key's bytes
  const solKey = '0x' + addressHex(SOL);
  const s = await debridgeQuote({ ...dlnAsk({ to: 'sol', recipient: SOL }), usd: PRICES, fetchImpl: json(dlnAnswer({ outChain: 7565164, outAddr: '11111111111111111111111111111111', data: order({ take: '0x' + '00'.repeat(32), chain: 7565164n, receiver: solKey }) })) });
  assert.equal(s.plan.tx.to, DLN);
});

test('deBridge: the order is read in full (audit 3 Dec 2026): what is given and taken, where, by whom, the fee', async () => {
  const bad = async (data, why) => assert.rejects(debridgeQuote({ ...dlnAsk(), fetchImpl: json(dlnAnswer({ data })) }), why);
  // the old check only looked for both addresses somewhere in the data: here the recipient is only the order authority
  await bad(order({ receiver: EVIL, authority: RCPT }), /another recipient/);
  await bad(order({ authority: EVIL }), /another recipient/);
  await bad(order({ chain: 10n }), /another asset, chain/);
  await bad(order({ take: '0x' + '44'.repeat(20) }), /another asset, chain/);
  await bad(order({ takeAmount: 1n }), /less than the amount shown/);
  await bad(order({ giveAmount: 1n }), /another asset or amount/);
  await bad(order({ patch: EVIL, cancel: SENDER }), /change or cancel/);
  await bad(order({ cancel: EVIL }), /change or cancel/);
  await bad(order({ externalCall: '0x1234' }), /call this page does not accept/);
  await bad(order({ permit: '0x1234' }), /call this page does not accept/);
  await bad(order({ affiliate: affiliate(EVIL, 200000000000000n) }), /fee to someone else/);
  await bad(order({ affiliate: affiliate(FEE, 1000000000000000n) }), /above OysBio/);
  await bad(`0xb9303701${pad(SENDER)}${pad(RCPT)}`, /cannot read/);
  // the forwarder: a swap first (the coin to USDC), then the order with the swap's result
  const fwd = (over = {}) => encodeFunctionData({ abi: DLN_ABI, functionName: 'strictlySwapAndCall', args: [over.tin || Z, over.ain ?? 10000000000000000n, '0x', '0xc87de04e2ec1f4282dff2933a2d58199f688fc3d', '0x1234', over.give || USDC, over.giveAmount ?? 16513502n, '0x502ea3d95122b5914850e7a4a4cb9e96cf75a35f', over.target || DLN, order({ give: USDC, giveAmount: 16513502n, ...over })] });
  const f = (data, usd = { usd: 1, eth: 1650 }) => debridgeQuote({ ...dlnAsk(), usd, fetchImpl: json(dlnAnswer({ to: FORWARDER, data })) });
  assert.equal((await f(fwd())).plan.tx.to, FORWARDER);
  await assert.rejects(f(fwd({ ain: 1n })), /swap of another asset or amount/);
  await assert.rejects(f(fwd({ tin: USDC })), /swap of another asset or amount/);
  await assert.rejects(f(fwd({ target: EVIL })), /contract this page does not know/);
  await assert.rejects(f(fwd({ target: FORWARDER })), /contract this page does not know/);
  await assert.rejects(f(fwd({ receiver: EVIL, authority: RCPT })), /another recipient/);
  // what the swap gives above the expected amount is not the user's: the expected amount has to be worth the payment (audit 21 Dec 2026)
  await assert.rejects(f(fwd({ giveAmount: 1n })), /much less than you pay/);
  await assert.rejects(f(fwd({ giveAmount: 15_000_000n })), /much less than you pay/);
  await assert.rejects(f(fwd({ give: '0x' + '33'.repeat(20) })), /asset this page does not know/);
  await assert.rejects(f(fwd(), null), /cannot be checked now/);
});

test('ranking: cost in dollars (deBridge\'s fixed fee priced in the coin), best price and fastest, too costly set apart, failures last', () => {
  const routes = [
    { router: 'relay', amountOut: '9786', timeSec: 2, extraNative: '0', inUsd: 16.3, costUsd: 0.35, nativeUsdPerWei: 1.63e-15 },
    { router: 'across', amountOut: '9788', timeSec: 1, extraNative: '0', inUsd: 16.36, costUsd: 0.34 },
    { router: 'debridge', amountOut: '9667', timeSec: 2, extraNative: '1000000000000000', inUsd: 16.3, costUsd: 0.54 },
    fromIntents({ amountIn: '10', amountOut: '9790', minAmountOut: '9700', timeEstimate: 34, amountInUsd: '16.30', amountOutUsd: '15.98' }),
    { router: 'x', error: 'no route' },
  ];
  const r = rank(routes, 500);
  assert.deepEqual(r.map((x) => x.router), ['intents', 'across', 'relay', 'debridge', 'x']);
  const by = Object.fromEntries(r.map((x) => [x.router, x]));
  assert.ok(Math.abs(by.debridge.extraUsd - 1.63) < 0.01);
  assert.equal(by.debridge.tooCostly, true, '0.54 + 1.63 dollars of 16.3 is above 5%');
  assert.equal(by.intents.best, true);
  assert.equal(by.across.fastest, true);
  assert.equal(by.relay.best, false);
});

test('status: each router\'s answer in the page\'s terms', async () => {
  const st = (router, body, status = 200) => routeStatus({ router, track: { requestId: REQ, orderId: '0x' + '42'.repeat(32) }, chainId: 8453, hash: '0x' + 'ab'.repeat(32) }, sp, json(body, status));
  assert.equal((await st('relay', { status: 'success', txHashes: ['0xdead'] })).state, 'done');
  assert.equal((await st('relay', { status: 'success', txHashes: ['0xdead'] })).outTx, '0xdead');
  assert.equal((await st('relay', { status: 'refunded' })).state, 'refunded');
  assert.equal((await st('relay', { status: 'waiting' })).state, 'run');
  assert.equal((await st('across', { status: 'filled', fillTxnRef: '0xf1' })).outTx, '0xf1');
  assert.equal((await st('across', { error: 'DepositNotFoundException' }, 404)).state, 'run', 'not seen yet');
  assert.equal((await st('debridge', { status: 'Fulfilled' })).state, 'done');
  assert.equal((await st('debridge', { status: 'ClaimedOrderCancel' })).state, 'refunded');
});

// ---- audit continuous-20261222 (BR4, BR5, BR6) ----
test('BR4 Across: fee payments are summed; two payments that each pass alone are refused together', async () => {
  const twice = instructions([
    ...coinCalls().slice(0, 2),
    call(FEE, null, [], (OUT * 2n) / 100n),
    ...coinCalls().slice(2),
  ]);
  await assert.rejects(acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data: native({ message: twice }) })) }), /fee above OysBio/);
  // one payment of the agreed fee still passes
  assert.equal((await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data: native() })) })).plan.tx.to, PERIPHERY);
});

test('BR5 deBridge: the fixed fee has a ceiling per origin chain; no ceiling means no route', async () => {
  const fixed = (fix) => debridgeQuote({ ...dlnAsk(), fetchImpl: json(dlnAnswer({ fix, value: (10000000000000000n + BigInt(fix)).toString() })) });
  assert.equal((await fixed(sp.debridge.maxFixFee[8453])).plan.tx.to, DLN, 'exactly the ceiling is accepted');
  await assert.rejects(fixed((BigInt(sp.debridge.maxFixFee[8453]) + 1n).toString()), /fixed protocol fee above/);
  const noCeiling = { ...sp, debridge: { ...sp.debridge, maxFixFee: {} } };
  await assert.rejects(debridgeQuote({ ...dlnAsk({ sp: noCeiling }), fetchImpl: json(dlnAnswer()) }), /fixed protocol fee above/);
});

test('BR5 ranking: a fixed fee in the coin that cannot be priced is an error, never "best"', () => {
  const r = rank([
    { router: 'debridge', amountOut: '99999', timeSec: 1, extraNative: '1000000000000000', inUsd: null, costUsd: null },
    { router: 'across', amountOut: '9788', timeSec: 2, extraNative: '0', inUsd: null, costUsd: null },
  ], 500);
  const by = Object.fromEntries(r.map((x) => [x.router, x]));
  assert.match(by.debridge.error, /cannot be priced/);
  assert.equal(by.debridge.best, false);
  assert.equal(by.across.best, true);
  assert.deepEqual(r.map((x) => x.router), ['across', 'debridge']);
});

test('BR6 fair: across two kinds a route needs current prices; the same kind needs none', async () => {
  // base-usdc -> arb-eth without prices: refused before anything else
  await assert.rejects(relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), fetchImpl: json(relayAnswer({ native: false, amount: '20000000' })) }), /no current price/);
  // with prices it passes, and a price that makes the rate bad refuses it
  assert.ok(await relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), usd: PRICES, fetchImpl: json(relayAnswer({ native: false, amount: '20000000' })) }));
  await assert.rejects(relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), usd: { usd: 1, eth: 1000 }, fetchImpl: json(relayAnswer({ native: false, amount: '20000000' })) }), /much less than you pay/);
  // ETH to ETH: no price needed
  assert.ok(await relayQuote({ ...relayAsk(), fetchImpl: json(relayAnswer()) }));
});

test('RV1 ranking: with no other coin price, the site price of the origin chain coin prices the fixed fee', () => {
  const route = () => ({ router: 'debridge', amountOut: '99000000', timeSec: 1, extraNative: '1000000000000000', nativeCoin: 'eth', inUsd: 100, costUsd: 1 });
  const [r] = rank([route()], 500, { usd: { usd: 1, eth: 3000 } });
  assert.equal(r.error, undefined);
  assert.ok(Math.abs(r.extraUsd - 3) < 1e-9);
  assert.equal(r.best, true);
  // without the site price it is still refused
  assert.match(rank([route()], 500)[0].error, /cannot be priced/);
  assert.match(rank([route()], 500, { usd: { usd: 1 } })[0].error, /cannot be priced/);
});
