import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NOT_SEEN, mustSucceed, txOutcome } from '../web/src/lib/tx-outcome.js';

test('no receipt is not a failure', () => {
  assert.equal(txOutcome(null), 'unknown');
  assert.equal(txOutcome({ status: '0x0' }), 'failed');
  assert.equal(txOutcome({ status: '0x1' }), 'done');
  const ok = { status: '0x1' };
  assert.equal(mustSucceed(ok, 'x'), ok);
  assert.throws(() => mustSucceed({ status: '0x0' }, 'It failed.'), (e) => e.message === 'It failed.' && e.unsure === false);
  assert.throws(() => mustSucceed(null, 'It failed.'), (e) => e.message === NOT_SEEN && e.unsure === true);
});

test('no page calls a missing receipt a failure with "|| status" any more', () => {
  const at = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
  for (const f of ['pages/Create.vue', 'pages/Revoke.vue', 'pages/Privacy.vue', 'pages/Private.vue', 'pages/MultiSig.vue', 'pages/Governance.vue', 'lib/chat-client.js']) {
    assert.doesNotMatch(at(f), /if \(!\w+ \|\| \w+\.status !== '0x1'\)/, f);
  }
});
