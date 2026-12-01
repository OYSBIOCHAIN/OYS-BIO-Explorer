// The standard bridge's smart router (web/src/lib/smart-bridge.js): each router's answer is turned into the same shape
// and checked before the wallet is asked to sign. Stand-in answers in the form Relay, Across and deBridge gave on
// 30 November 2026; each test changes one thing a dishonest or broken API could change and expects a refusal.
//   node --test explorer/test/smart-bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { standardPins, routersFor, relayQuote, acrossQuote, debridgeQuote, fromNear, rank, routeStatus, addressHex, approveData } = await import('../web/src/lib/smart-bridge.js');
const { encodeFunctionData, parseAbi } = await import(new URL('../web/node_modules/viem/_esm/index.js', import.meta.url).href);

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

test('routers: which carry a pair (an EVM origin for the wallet routers; NEAR Intents for every pair)', () => {
  const all = ['relay', 'across', 'debridge', 'near'];
  assert.deepEqual(routersFor(sp, 'base-eth', 'arb-eth', all), all);
  assert.deepEqual(routersFor(sp, 'base-eth', 'sol', all), ['relay', 'debridge', 'near'], 'Across is EVM to EVM here');
  assert.deepEqual(routersFor(sp, 'sol', 'base-eth', all), ['near'], 'a Solana origin is paid to a deposit address');
  assert.deepEqual(routersFor(sp, 'base-eth', 'doge', all), ['near']);
  assert.deepEqual(routersFor(sp, 'base-eth', 'base-eth', all), []);
  assert.deepEqual(routersFor(sp, 'base-eth', 'arb-eth', ['near']), ['near'], 'the registry switch turns routers off');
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
  const t = await relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), fetchImpl: json(relayAnswer({ native: false, amount: '20000000' })) });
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
  await assert.rejects(relayQuote({ ...relayAsk({ from: 'base-usdc', amount: '20000000' }), fetchImpl: json(evilApprove) }), /approval for another contract/);
});

// ---- Across ----
function acrossAnswer({ to = PERIPHERY, value = '10000000000000000', data, inAddr = Z, outAddr = Z, outChain = 42161, chainId = 8453, approvals = null } = {}) {
  return {
    inputToken: { chainId: 8453, address: inAddr }, outputToken: { chainId: outChain, address: outAddr }, inputAmount: inAddr === Z ? '10000000000000000' : '20000000',
    expectedOutputAmount: '9788000000000000', minOutputAmount: '9788000000000000', expectedFillTime: 1,
    fees: { total: { amountUsd: '0.3436', pct: '21000000000000000' } },
    approvalTxns: approvals,
    swapTx: { chainId, to, value, data: data ?? `0x609ea081${pad(SENDER)}${pad(RCPT)}${'0'.repeat(64)}` },
  };
}
const acrossAsk = (over = {}) => ({ sp, from: 'base-eth', to: 'arb-eth', amount: '10000000000000000', sender: SENDER, recipient: RCPT, ...over });

test('Across: accepted as asked (periphery or the chain\'s SpokePool); refused for another contract, value, chain or a missing recipient', async () => {
  const a = await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer()) });
  assert.equal(a.plan.tx.to, PERIPHERY);
  assert.equal(a.timeSec, 1);
  assert.ok(Math.abs(a.inUsd - 16.36) < 0.01, 'the value in, from the fee and its share');
  const spoke = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64';
  const t = await acrossQuote({ ...acrossAsk({ from: 'base-usdc', amount: '20000000' }), fetchImpl: json(acrossAnswer({ to: spoke, value: '0', inAddr: USDC, approvals: [{ to: USDC, data: approveData(spoke, (2n ** 256n - 1n).toString()) }] })) });
  assert.deepEqual(t.plan.approve, { token: USDC, spender: spoke, amount: '20000000' }, 'an unlimited approval in the answer becomes one of exactly the amount');
  const bad = async (answer, why, over = {}) => assert.rejects(acrossQuote({ ...acrossAsk(over), fetchImpl: json(answer) }), why);
  await bad(acrossAnswer({ to: '0x5c7bcd6e7de5423a257d81b442095a1a6ced35c5' }), /contract this page does not know/, {}); // Ethereum's SpokePool is not one for Base
  await bad(acrossAnswer({ value: '1' }), /another amount/);
  await bad(acrossAnswer({ chainId: 1 }), /another chain/);
  await bad(acrossAnswer({ data: `0x609ea081${pad(SENDER)}${pad('0x' + '88'.repeat(20))}` }), /without your address or the recipient/);
  await bad(acrossAnswer({ outChain: 10 }), /another asset to deliver/);
  await bad(acrossAnswer({ to: spoke, value: '0', inAddr: USDC, approvals: [{ to: USDC, data: approveData('0x' + '99'.repeat(20), '20000000') }] }), /approval for another contract/, { from: 'base-usdc', amount: '20000000' });
});

test('Across: the usual deposits are read in full: the destination chain, the payer, the amount and the pool', async () => {
  const ACROSS = parseAbi([
    'function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
    'function deposit(bytes32 depositor, bytes32 recipient, bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)',
  ]);
  const b32 = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  const BASE_SPOKE = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64';
  // the message carries the recipient (Across pays the app fee and then the recipient from its handler)
  const msg = '0x' + pad(RCPT);
  const native = (over = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'depositNative', args: [over.pool || BASE_SPOKE, over.payer || SENDER, b32('0x0f7ae28de1c8532170ad4ee566b5801485c13a0e'), '0x4200000000000000000000000000000000000006', over.amount ?? 10000000000000000n, b32('0x82af49447d8a07e3bd95bd0d56f35241523fbab1'), 9_789_000_000_000_000n, over.chain ?? 42161n, b32(Z), 1, 2, 3, msg] });
  const ok = await acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data: native() })) });
  assert.equal(ok.plan.tx.to, PERIPHERY);
  const bad = async (data, why) => assert.rejects(acrossQuote({ ...acrossAsk(), fetchImpl: json(acrossAnswer({ data })) }), why);
  await bad(native({ chain: 10n }), /another chain, payer or amount/);
  await bad(native({ amount: 1n }), /another chain, payer or amount/);
  await bad(native({ payer: '0x' + '77'.repeat(20) }), /another chain, payer or amount|without your address/);
  await bad(native({ pool: '0x' + '55'.repeat(20) }), /pool this page does not know/);
  const token = (over = {}) => encodeFunctionData({ abi: ACROSS, functionName: 'deposit', args: [b32(over.payer || SENDER), b32(RCPT), b32(USDC), b32('0xdac17f958d2ee523a2206206994597c13d831ec7'), over.amount ?? 20000000n, 19_400_000n, over.chain ?? 1n, b32(Z), 1, 2, 0, '0x'] });
  const tk = (data) => acrossQuote({ ...acrossAsk({ from: 'base-usdc', to: 'eth-usdt', amount: '20000000' }), fetchImpl: json({ ...acrossAnswer({ to: BASE_SPOKE, value: '0', inAddr: USDC, outAddr: '0xdac17f958d2ee523a2206206994597c13d831ec7', outChain: 1, data }), inputAmount: '20000000' }) });
  assert.equal((await tk(token())).plan.tx.to, BASE_SPOKE);
  await assert.rejects(tk(token({ chain: 42161n })), /another chain, payer or amount/);
  await assert.rejects(tk(token({ amount: 1n })), /another chain, payer or amount/);
});

// ---- deBridge ----
function dlnAnswer({ to = DLN, value = '11000000000000000', fix = '1000000000000000', data, outAddr = Z, outChain = 42161, inAmount = '10000000000000000', orderId = '0x' + '42'.repeat(32) } = {}) {
  return {
    estimation: { srcChainTokenIn: { chainId: 8453, address: Z, amount: inAmount, approximateUsdValue: 16.3 }, dstChainTokenOut: { chainId: outChain, address: outAddr, amount: '9667000000000000', approximateUsdValue: 15.76 } },
    fixFee: fix, order: { approximateFulfillmentDelay: 2 }, orderId,
    tx: { to, value, data: data ?? `0xb9303701${pad(SENDER)}${pad(RCPT)}` },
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
  // a Solana recipient is found in the transaction by its key's bytes
  const solData = `0xb9303701${pad(SENDER)}${addressHex(SOL)}`;
  const s = await debridgeQuote({ ...dlnAsk({ to: 'sol', recipient: SOL }), fetchImpl: json(dlnAnswer({ outChain: 7565164, outAddr: '11111111111111111111111111111111', data: solData })) });
  assert.equal(s.plan.tx.to, DLN);
});

test('ranking: cost in dollars (deBridge\'s fixed fee priced in the coin), best price and fastest, too costly set apart, failures last', () => {
  const routes = [
    { router: 'relay', amountOut: '9786', timeSec: 2, extraNative: '0', inUsd: 16.3, costUsd: 0.35, nativeUsdPerWei: 1.63e-15 },
    { router: 'across', amountOut: '9788', timeSec: 1, extraNative: '0', inUsd: 16.36, costUsd: 0.34 },
    { router: 'debridge', amountOut: '9667', timeSec: 2, extraNative: '1000000000000000', inUsd: 16.3, costUsd: 0.54 },
    fromNear({ amountIn: '10', amountOut: '9790', minAmountOut: '9700', timeEstimate: 34, amountInUsd: '16.30', amountOutUsd: '15.98' }),
    { router: 'x', error: 'no route' },
  ];
  const r = rank(routes, 500);
  assert.deepEqual(r.map((x) => x.router), ['near', 'across', 'relay', 'debridge', 'x']);
  const by = Object.fromEntries(r.map((x) => [x.router, x]));
  assert.ok(Math.abs(by.debridge.extraUsd - 1.63) < 0.01);
  assert.equal(by.debridge.tooCostly, true, '0.54 + 1.63 dollars of 16.3 is above 5%');
  assert.equal(by.near.best, true);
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
