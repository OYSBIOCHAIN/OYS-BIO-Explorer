// OYS-101 (27 Dec 2026): a private balance (privacy pools) of a wallet other than OysBio Wallet starts from a random recovery key;
// only OysBio Wallet, which signs the key request for the official page alone, uses its signature as the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as P from '../web/src/lib/privacy-core.js';

const page = fs.readFileSync(new URL('../web/src/pages/Privacy.vue', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('OYS-101: a new recovery key is random, valid, and gives working keys', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const s = P.newSeed();
    assert.ok(P.isSeed(s), s);
    seen.add(s);
  }
  assert.equal(seen.size, 200);
  const s = P.newSeed((b) => b.fill(7));
  assert.equal(s, `0x${'07'.repeat(32)}`);
  assert.deepEqual(P.masterKeys(s), P.masterKeys(s));
  assert.throws(() => P.newSeed(() => {}), /no random numbers/);
});

test('OYS-101: only OysBio Wallet opens a balance with its signature', () => {
  assert.equal(P.keySource({ oysbio: true, version: '0.10.23' }), 'wallet');
  for (const k of [null, undefined, {}, { oysbio: false }, { oysbio: 'true' }, { version: '9' }]) assert.equal(P.keySource(k), 'recovery');
});

test('OYS-101: the page offers the signature to OysBio Wallet only, and a balance opened with another wallet\'s signature gets no deposit', () => {
  const act = page.slice(page.indexOf('aria-label="Open your private balance"'), page.indexOf('aria-label="Deposit"'));
  const own = act.slice(act.indexOf(`v-if="source === 'wallet'"`), act.indexOf('<template v-else>'));
  const other = act.slice(act.indexOf('<template v-else>'), act.indexOf('</template>', act.indexOf('<template v-else>')));
  assert.match(own, /data-test="unlock" @click="unlockWithWallet"/);
  assert.match(other, /data-test="create-key" @click="createKey"/);
  assert.doesNotMatch(other, /unlockWithWallet/);
  assert.match(page, /older\.value = P\.keySource\(walletKind\(\)\) !== 'wallet';/);
  assert.match(page, /const mayDeposit = computed\(\(\) => !older\.value && \(!fresh\.made \|\| fresh\.saved\)\);/);
  assert.match(page, /if \(!mayDeposit\.value\) return;/);
  assert.match(page, /data-test="key-saved"/);
  // the recovery key is never written to the browser's storage
  assert.doesNotMatch(page, /setItem\([^)]*seed/i);
});
