// A router's answer with more data than a transfer needs is refused before any of it is decoded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { standardPins, relayQuote, acrossQuote, MAX_ANSWER_TEXT } from '../web/src/lib/smart-bridge.js';

const sp = standardPins(69797);
const ask = (quote, body) => quote({ sp, from: 'base-eth', to: 'arb-eth', amount: '1000000000000000', fetchImpl: async () => ({ ok: true, status: 200, json: async () => body }) });

test('a text beyond the limit is refused wherever it stands, and one at the limit reaches the checks', async () => {
  for (const quote of [relayQuote, acrossQuote]) {
    for (const body of [{ x: 'a'.repeat(MAX_ANSWER_TEXT + 1) }, { swapTx: { data: '0x' + '0'.repeat(MAX_ANSWER_TEXT) } }, { steps: [{ items: [{ data: 'b'.repeat(MAX_ANSWER_TEXT + 1) }] }] }]) {
      await assert.rejects(ask(quote, body), /more data than a transfer needs/);
    }
    await assert.rejects(ask(quote, { x: 'a'.repeat(MAX_ANSWER_TEXT) }), (e) => !/more data/.test(e.message));
  }
});
