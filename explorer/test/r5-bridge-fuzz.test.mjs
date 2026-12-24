// Round 5 tool review (OYS-206): property-based fuzz of the smart bridge's answer checks (web/src/lib/smart-bridge.js,
// the same file as wallet/src/core/smart-bridge.js). A seeded generator changes 1 to 3 things in an honest Relay or
// Across answer, the way a dishonest or broken API could, and runs the real check. The property is stated on its own,
// not by calling the page's code: whatever the page accepts must pay exactly the asked amount, from the user, into a
// pinned contract, on the asked chain, to the asked recipient, with at most OysBio's fee (2% + 0.5% rounding margin)
// going anywhere else. Every refusal is fine; one accepted answer that breaks the property fails the test.
//   node --test explorer/test/r5-bridge-fuzz.test.mjs        (R5_FUZZ_N=<cases per suite>, R5_FUZZ_SEED=<n>)
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { standardPins, relayQuote, acrossQuote, approveData } = await import('../web/src/lib/smart-bridge.js');
const { encodeFunctionData, decodeFunctionData, encodeAbiParameters, decodeAbiParameters, parseAbi, parseAbiParameters } = await import(new URL('../web/node_modules/viem/_esm/index.js', import.meta.url).href);

const N = Number(process.env.R5_FUZZ_N || 3000);
const SEED = Number(process.env.R5_FUZZ_SEED || 20261224);
function prng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sp = standardPins(69797);
const SENDER = '0x1234567890abcdef1234567890abcdef12345678';
const RCPT = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const Z = '0x0000000000000000000000000000000000000000';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const DEPOSITORY = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const PERIPHERY = '0x97ccdbea4632140639ad5ea9b944aa034eb15fd4';
const BASE_SPOKE = '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64';
const HANDLER = '0x0f7ae28de1c8532170ad4ee566b5801485c13a0e';
const ARB_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1';
const LOGGER = '0xbf75133b48b0a42ab9374027902e83c5e2949034';
const FEE = sp.feeRecipient.toLowerCase();
const REQ = '0x' + '17'.repeat(32);
const PRICES = { usd: 1, eth: 2000, sol: 150 };
const lc = (s) => String(s).toLowerCase();
const json = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const clone = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const RELAY = parseAbi(['function depositNative(address depositor, bytes32 id)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)']);
const ERC20 = parseAbi(['function approve(address spender, uint256 amount)']);
const ACROSS = parseAbi(['function depositNative(address spokePool, address depositor, bytes32 recipient, address inputToken, uint256 inputAmount, bytes32 outputToken, uint256 outputAmount, uint256 destinationChainId, bytes32 exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityParameter, bytes message)']);
const HANDLER_ABI = parseAbi(['function drainLeftoverTokens(address token, address destination)', 'function makeCallWithBalance(address target, bytes callData, uint256 value, (address token, uint256 offset)[] replacement)', 'function transfer(address to, uint256 amount)', 'function withdraw(uint256 amount)']);
const INSTR = parseAbiParameters('((address target, bytes callData, uint256 value)[] calls, address fallbackRecipient)');
const b32 = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
// the same word with a byte above the address that is not zero (NEW-toolreview-01)
const dirty = (a, byte = 'e2') => '0x' + byte + b32(a).slice(4);

function gen(rand) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const hex = (n) => '0x' + Array.from({ length: n }, () => Math.floor(rand() * 256).toString(16).padStart(2, '0')).join('');
  const addr = () => pick([hex(20), SENDER, RCPT, FEE, DEPOSITORY, PERIPHERY, BASE_SPOKE, HANDLER, ARB_WETH, USDC, Z]);
  const amt = (base) => pick([base, base + 1n, base - 1n, base * 2n, base / 2n, 0n, BigInt(Math.floor(rand() * 1e9)), 2n ** 255n]);
  const flip = (data) => {
    if (!data || data.length < 12) return data;
    const i = 2 + 2 * Math.floor(rand() * ((data.length - 2) / 2));
    const b = (parseInt(data.slice(i, i + 2), 16) ^ (1 + Math.floor(rand() * 255))).toString(16).padStart(2, '0');
    return data.slice(0, i) + b + data.slice(i + 2);
  };
  return { rand, pick, hex, addr, amt, flip };
}

// ---- Relay ----
const R_AMOUNT = 10000000000000000n;
const T_AMOUNT = 20000000n;
function relayAnswer({ native = true, amount = native ? R_AMOUNT : T_AMOUNT, depositor = SENDER, token = USDC, to = DEPOSITORY, value, chainId = 8453, recipient = RCPT, id = '0x' + '09'.repeat(32) } = {}) {
  const steps = [];
  if (!native) steps.push({ id: 'approve', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: 8453, to: USDC, value: '0', data: approveData(DEPOSITORY, amount.toString()) } }] });
  const data = native ? encodeFunctionData({ abi: RELAY, functionName: 'depositNative', args: [depositor, id] }) : encodeFunctionData({ abi: RELAY, functionName: 'depositErc20', args: [depositor, token, amount, id] });
  steps.push({ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId, to, value: (value ?? (native ? amount : 0n)).toString(), data } }] });
  return {
    steps,
    fees: { gas: { amount: '1000000000000', amountUsd: '0.0016', currency: { chainId: 8453 } } },
    details: { recipient, timeEstimate: 2, currencyIn: { currency: { chainId: 8453, address: native ? Z : USDC }, amount: (native ? R_AMOUNT : T_AMOUNT).toString(), amountUsd: native ? '16.30' : '20.00' }, currencyOut: { currency: { chainId: 42161, address: Z }, amount: '9786000000000000', minimumAmount: '9590000000000000', amountUsd: '15.95' } },
  };
}
function relayMutant(g, native) {
  const { pick, hex, addr, amt, flip, rand } = g;
  const amount = native ? R_AMOUNT : T_AMOUNT;
  const over = { native };
  const ops = 1 + Math.floor(rand() * 3);
  const late = [];
  for (let k = 0; k < ops; k++) {
    switch (Math.floor(rand() * 12)) {
      case 0: over.to = addr(); break;
      case 1: over.value = amt(native ? amount : 1n); break;
      case 2: over.chainId = pick([8453, 1, 10, 42161, 69797]); break;
      case 3: over.depositor = addr(); break;
      case 4: over.amount = amt(amount); break;
      case 5: over.token = addr(); break;
      case 6: over.recipient = pick([addr(), RCPT.toUpperCase().replace('0X', '0x')]); break;
      case 7: over.id = hex(32); break;
      case 8: late.push((a) => { a.steps[a.steps.length - 1].items[0].data.data = flip(a.steps[a.steps.length - 1].items[0].data.data); }); break;
      case 9: late.push((a) => { const s = pick(a.steps); s.kind = pick(['transaction', 'signature']); s.id = pick(['deposit', 'approve', 'authorize', 'swap']); }); break;
      case 10: late.push((a) => { a.steps.push(clone(a.steps[a.steps.length - 1])); }); break;
      case 11: late.push((a) => { const d = a.details; pick([() => { d.currencyIn.amount = amt(amount).toString(); }, () => { d.currencyIn.currency.chainId = pick([1, 8453, 10]); }, () => { d.currencyOut.currency.address = addr(); }, () => { d.currencyOut.currency.chainId = pick([42161, 10, 1]); }, () => { a.steps[0].requestId = pick([hex(32), hex(8), '']); }, () => { if (!native) a.steps[0].items[0].data.data = approveData(addr(), amt(amount).toString()); }])(); }); break;
    }
  }
  const a = relayAnswer(over);
  for (const f of late) f(a);
  return a;
}
function relayProperty(out, answer, native) {
  const amount = native ? R_AMOUNT : T_AMOUNT;
  const bad = [];
  const p = out.plan;
  if (!p || !p.tx) return ['no plan'];
  if (p.chainId !== 8453) bad.push('chain');
  if (!sp.relay.contracts.includes(lc(p.tx.to))) bad.push('unpinned contract ' + p.tx.to);
  if (lc(answer.details.recipient) !== RCPT) bad.push('recipient');
  if (out.amountIn !== amount.toString()) bad.push('amountIn');
  let c;
  try { c = decodeFunctionData({ abi: RELAY, data: p.tx.data }); } catch { return [...bad, 'undecodable tx']; }
  if (lc(c.args[0]) !== SENDER) bad.push('depositor');
  if (native) {
    if (c.functionName !== 'depositNative' || BigInt(p.tx.value) !== amount || p.approve !== null) bad.push('native amount');
  } else {
    if (c.functionName !== 'depositErc20' || lc(c.args[1]) !== USDC || c.args[2] !== amount || BigInt(p.tx.value) !== 0n) bad.push('token amount');
    if (!p.approve || lc(p.approve.token) !== USDC || p.approve.amount !== amount.toString() || !sp.relay.contracts.includes(lc(p.approve.spender))) bad.push('approval');
  }
  return bad;
}

// ---- Across (the coin, through the periphery, with the handler's instructions) ----
const A_OUT = 9_989_000_000_000_000n;
const A_MIN = 9_788_000_000_000_000n;
const hcall = (target, functionName, args, value = 0n) => ({ target, callData: functionName ? encodeFunctionData({ abi: HANDLER_ABI, functionName, args }) : '0x', value });
function acrossCalls(o) {
  const calls = [
    hcall(HANDLER, 'makeCallWithBalance', [o.unwrapToken || ARB_WETH, encodeFunctionData({ abi: HANDLER_ABI, functionName: o.innerFn || 'withdraw', args: o.innerFn === 'transfer' ? [o.innerTo || RCPT, A_OUT] : [A_OUT] }), o.unwrapValue ?? 0n, [{ token: ARB_WETH, offset: 4n }]]),
    hcall(o.feeTo || FEE, null, [], o.fee ?? (A_OUT * 2n) / 100n),
    hcall(HANDLER, 'drainLeftoverTokens', [Z, o.drainTo || RCPT]),
    hcall(HANDLER, 'drainLeftoverTokens', [ARB_WETH, o.drainTo2 || RCPT]),
    hcall(o.logTo || LOGGER, null, [], o.logValue ?? 0n),
  ];
  if (o.extra) calls.splice(o.extraAt % (calls.length + 1), 0, o.extra);
  return calls;
}
function acrossData(o = {}) {
  const message = o.noMessage ? '0x' : encodeAbiParameters(INSTR, [{ calls: acrossCalls(o), fallbackRecipient: o.fallback || Z }]);
  return encodeFunctionData({ abi: ACROSS, functionName: 'depositNative', args: [o.pool || BASE_SPOKE, o.payer || SENDER, (o.dirtyTo ? dirty : b32)(o.to || HANDLER), '0x4200000000000000000000000000000000000006', o.amount ?? R_AMOUNT, (o.dirtyOut ? dirty : b32)(o.outToken || ARB_WETH), o.out ?? A_OUT, o.chain ?? 42161n, b32(Z), 1, 2, 3, message] });
}
function acrossAnswer(o = {}) {
  return {
    inputToken: { chainId: 8453, address: Z }, outputToken: { chainId: 42161, address: Z }, inputAmount: R_AMOUNT.toString(),
    expectedOutputAmount: A_MIN.toString(), minOutputAmount: A_MIN.toString(), expectedFillTime: 1,
    fees: { total: { amountUsd: '0.3436', pct: '21000000000000000' } },
    approvalTxns: null,
    swapTx: { chainId: o.txChain ?? 8453, to: o.txTo || PERIPHERY, value: (o.value ?? R_AMOUNT).toString(), data: acrossData(o) },
  };
}
function acrossMutant(g) {
  const { pick, addr, amt, flip, rand, hex } = g;
  const o = {};
  const ops = 1 + Math.floor(rand() * 3);
  const late = [];
  for (let k = 0; k < ops; k++) {
    switch (Math.floor(rand() * 22)) {
      case 0: o.pool = addr(); break;
      case 20: o.dirtyTo = true; if (rand() < 0.3) { o.to = RCPT; o.noMessage = true; } break;
      case 21: o.dirtyOut = true; break;
      case 1: o.payer = addr(); break;
      case 2: o.to = pick([addr(), RCPT]); if (rand() < 0.5) o.noMessage = true; break;
      case 3: o.amount = amt(R_AMOUNT); break;
      case 4: o.outToken = addr(); break;
      case 5: o.out = pick([A_MIN - 1n, A_MIN, A_OUT * 2n, 1n, 0n]); break;
      case 6: o.chain = BigInt(pick([42161, 10, 1, 8453])); break;
      case 7: o.fallback = addr(); break;
      case 8: o.drainTo = addr(); break;
      case 9: o.drainTo2 = addr(); break;
      case 10: o.feeTo = addr(); break;
      case 11: o.fee = pick([(A_OUT * 250n) / 10000n, (A_OUT * 251n) / 10000n, A_OUT / 10n, A_OUT]); break;
      case 12: o.innerFn = 'transfer'; o.innerTo = addr(); break;
      case 13: o.unwrapToken = addr(); o.unwrapValue = pick([0n, 1n]); break;
      case 14: o.logTo = addr(); o.logValue = pick([0n, 1n, A_OUT]); break;
      case 15: o.extraAt = Math.floor(rand() * 6); o.extra = pick([
        hcall(ARB_WETH, 'transfer', [addr(), amt(A_OUT / 50n)]),
        hcall(addr(), null, [], amt(A_OUT / 50n)),
        hcall(HANDLER, 'drainLeftoverTokens', [pick([Z, ARB_WETH]), addr()]),
        hcall(HANDLER, 'makeCallWithBalance', [addr(), hex(36), 0n, []]),
        { target: addr(), callData: hex(68), value: 0n },
      ]); break;
      case 16: o.txTo = addr(); break;
      case 17: o.value = amt(R_AMOUNT); break;
      case 18: o.txChain = pick([8453, 1, 10]); break;
      case 19: late.push((a) => { a.swapTx.data = flip(a.swapTx.data); }); break;
    }
  }
  const a = acrossAnswer(o);
  for (const f of late) f(a);
  return a;
}
function acrossProperty(out) {
  const bad = [];
  const p = out.plan;
  if (!p || !p.tx) return ['no plan'];
  if (p.chainId !== 8453) bad.push('chain');
  if (!(sp.across.contracts[8453] || []).includes(lc(p.tx.to))) bad.push('unpinned contract');
  if (BigInt(p.tx.value) !== R_AMOUNT || p.approve !== null) bad.push('value');
  let c;
  try { c = decodeFunctionData({ abi: ACROSS, data: p.tx.data }); } catch { return [...bad, 'undecodable tx']; }
  const [pool, payer, recipient, , inputAmount, outputToken, outputAmount, chain, , , , , message] = c.args;
  if (!(sp.across.contracts[8453] || []).includes(lc(pool))) bad.push('pool');
  if (lc(payer) !== SENDER || inputAmount !== R_AMOUNT || chain !== 42161n) bad.push('payer/amount/chain');
  if (lc(outputToken) !== b32(ARB_WETH) || outputAmount < A_MIN) bad.push('delivered asset or amount');
  if (!message || message === '0x') {
    if (lc(recipient) !== b32(RCPT)) bad.push('recipient');
    return bad;
  }
  if (lc(recipient) !== b32(HANDLER)) bad.push('recipient (handler)');
  let ins;
  try { [ins] = decodeAbiParameters(INSTR, message); } catch { return [...bad, 'undecodable message']; }
  if (![Z, RCPT].includes(lc(ins.fallbackRecipient))) bad.push('fallback');
  let toFee = 0n;
  let drains = 0;
  for (const k of ins.calls) {
    const t = lc(k.target);
    let x = null;
    try { x = decodeFunctionData({ abi: HANDLER_ABI, data: k.callData }); } catch {}
    if (t === HANDLER) {
      if (k.value !== 0n) bad.push('handler value');
      if (!x) bad.push('undecodable handler call');
      else if (x.functionName === 'drainLeftoverTokens') { if (lc(x.args[1]) !== RCPT) bad.push('drain to stranger'); else drains++; }
      else if (x.functionName === 'makeCallWithBalance') {
        let inner = null;
        try { inner = decodeFunctionData({ abi: HANDLER_ABI, data: x.args[1] }); } catch {}
        if (lc(x.args[0]) !== ARB_WETH || !inner || inner.functionName !== 'withdraw' || x.args[2] !== 0n) bad.push('handler call moves the asset');
      } else bad.push('other handler call');
    } else if (t === ARB_WETH) {
      if (!x || x.functionName !== 'transfer' || k.value !== 0n) bad.push('asset call');
      else if (lc(x.args[0]) === FEE) toFee += x.args[1];
      else if (lc(x.args[0]) !== RCPT) bad.push('asset to stranger');
    } else if (k.value > 0n) {
      if (t !== FEE) bad.push('coin to stranger');
      toFee += k.value;
    }
  }
  if (toFee > (outputAmount * BigInt(sp.feeBps + 50)) / 10000n) bad.push('fee above cap');
  if (!drains) bad.push('never handed to the recipient');
  return bad;
}

async function campaign(name, make, run, property) {
  const g = gen(prng(SEED + name.length));
  const tally = { accepted: 0, refused: 0, violations: 0 };
  const examples = [];
  for (let i = 0; i < N; i++) {
    const answer = make(g);
    let out = null;
    try { out = await run(answer); } catch (e) { tally.refused++; continue; }
    tally.accepted++;
    const bad = property(out, answer);
    if (bad.length) { tally.violations++; if (examples.length < 3) examples.push({ i, bad, answer: clone(answer) }); }
  }
  console.log(`R5 fuzz ${name}: ${N} cases, ${tally.accepted} accepted, ${tally.refused} refused, ${tally.violations} violations (seed ${SEED})`);
  return { tally, examples };
}

test('R5 fuzz: honest answers pass (sanity)', async () => {
  const a = await relayQuote({ sp, from: 'base-eth', to: 'arb-eth', amount: R_AMOUNT.toString(), sender: SENDER, recipient: RCPT, fetchImpl: json(relayAnswer()) });
  assert.deepEqual(relayProperty(a, relayAnswer(), true), []);
  const t = await relayQuote({ sp, from: 'base-usdc', to: 'arb-eth', amount: T_AMOUNT.toString(), sender: SENDER, recipient: RCPT, usd: PRICES, fetchImpl: json(relayAnswer({ native: false })) });
  assert.deepEqual(relayProperty(t, relayAnswer({ native: false }), false), []);
  const c = await acrossQuote({ sp, from: 'base-eth', to: 'arb-eth', amount: R_AMOUNT.toString(), sender: SENDER, recipient: RCPT, fetchImpl: json(acrossAnswer()) });
  assert.deepEqual(acrossProperty(c), []);
});

test('R5 fuzz: Relay coin, every accepted answer pays exactly the amount from the user to the pinned depository', async () => {
  const r = await campaign('relay-coin', (g) => relayMutant(g, true), (a) => relayQuote({ sp, from: 'base-eth', to: 'arb-eth', amount: R_AMOUNT.toString(), sender: SENDER, recipient: RCPT, fetchImpl: json(a) }), (o, a) => relayProperty(o, a, true));
  assert.equal(r.tally.violations, 0, JSON.stringify(r.examples).slice(0, 3000));
  assert.ok(r.tally.refused > N / 2);
});

test('R5 fuzz: Relay token, every accepted answer approves and deposits exactly the amount', async () => {
  const r = await campaign('relay-token', (g) => relayMutant(g, false), (a) => relayQuote({ sp, from: 'base-usdc', to: 'arb-eth', amount: T_AMOUNT.toString(), sender: SENDER, recipient: RCPT, usd: PRICES, fetchImpl: json(a) }), (o, a) => relayProperty(o, a, false));
  assert.equal(r.tally.violations, 0, JSON.stringify(r.examples).slice(0, 3000));
  assert.ok(r.tally.refused > N / 2);
});

test('R5 fuzz: Across coin, every accepted answer delivers at least the amount shown to the recipient and pays at most the fee elsewhere', async () => {
  const r = await campaign('across-coin', acrossMutant, (a) => acrossQuote({ sp, from: 'base-eth', to: 'arb-eth', amount: R_AMOUNT.toString(), sender: SENDER, recipient: RCPT, fetchImpl: json(a) }), (o) => acrossProperty(o));
  assert.equal(r.tally.violations, 0, JSON.stringify(r.examples).slice(0, 3000));
  assert.ok(r.tally.refused > N / 2);
});
