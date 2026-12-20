// OYS-313 (12 December 2026): one budget per process for requests with the Intents 1Click partner key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createKeyBudget } = require('../lib/key-budget.js');
const { createXchain } = require('../lib/xchain.js');

test('estimates have their own smaller share; quotes and status keep room', () => {
  let t = 1_000_000;
  const b = createKeyBudget({ env: { INTENTS_NEAR_KEY_ESTIMATES_PER_MIN: '3', INTENTS_NEAR_KEY_CALLS_PER_MIN: '5' }, now: () => t });
  assert.deepEqual([b.take('estimate'), b.take('estimate'), b.take('estimate'), b.take('estimate')], [true, true, true, false]);
  assert.equal(b.take('quote'), true);
  assert.equal(b.take('status'), true);
  assert.equal(b.take('status'), false, 'all calls together stop at 5 a minute');
  t += 60_000;
  assert.equal(b.take('estimate'), true, 'a minute later the window is free again');
});

test('bad settings fall back to the defaults', () => {
  const b = createKeyBudget({ env: { INTENTS_NEAR_KEY_ESTIMATES_PER_MIN: 'x', INTENTS_NEAR_KEY_CALLS_PER_MIN: '-4' } });
  assert.deepEqual(b.limits, { estimate: 60, all: 300, status: 180, lookup: 36 });
});

test('xchain: with the key, estimates past the budget get 503 and never reach 1Click', async () => {
  const reg = { xchain: { status: 'live', api: 'https://1click.example', feeRecipient: '0x' + '11'.repeat(20), feeBps: 0, maxLossBps: 500,
    assets: [
      { id: 'base-eth', chain: 'Base', symbol: 'ETH', decimals: 18, asset: 'nep141:base.omft.near', evm: true, sample: '0x' + '22'.repeat(20) },
      { id: 'eth-eth', chain: 'Ethereum', symbol: 'ETH', decimals: 18, asset: 'nep141:eth.omft.near', evm: true, sample: '0x' + '33'.repeat(20) },
    ] } };
  let calls = 0;
  const fetchImpl = async (url, opt) => {
    calls++;
    const req = JSON.parse(opt.body);
    assert.equal(opt.headers['x-api-key'], 'K');
    return { ok: true, status: 200, json: async () => ({ quoteRequest: req, quote: { amountIn: req.amount, amountOut: '990', minAmountOut: '980', amountInUsd: '1', amountOutUsd: '0.99' } }) };
  };
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const keyBudget = createKeyBudget({ env: { INTENTS_NEAR_KEY_ESTIMATES_PER_MIN: '2' } });
  const x = createXchain({ NETWORK: 'mainnet', network: { chainId: 69797 }, systemContracts: () => reg, envFor: () => 'K', httpError, rateLimit: () => {}, readJson: async () => ({}), log: () => {}, fetchImpl, keyBudget });
  const ask = (amount) => x.apiEstimate({}, new URLSearchParams({ from: 'base-eth', to: 'eth-eth', amount: String(amount) }));
  await ask(1000);
  await ask(1000); // the same estimate within 20 s comes from the cache, not from 1Click
  await ask(2000);
  await assert.rejects(ask(3000), (e) => e.status === 503 && /Try again in a minute/.test(e.message));
  assert.equal(calls, 2);
});
