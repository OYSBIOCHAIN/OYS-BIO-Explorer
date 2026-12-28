// The private pages: keys, one run at a time, and the account that pays. The rules themselves are
// tested in web-audit-b-helpers and web-audit-b-once; here that the pages use them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as P from '../web/src/lib/privacy-core.js';

const page = (f) => fs.readFileSync(new URL(`../web/src/pages/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cut = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); return s.slice(i, s.indexOf(to, i + from.length)); };

test('a wallet that signs the key request for any site never gives the keys of a balance that takes deposits', () => {
  assert.equal(P.keySource({ oysbio: true }), 'wallet');
  for (const k of [null, undefined, {}, { oysbio: false }, { oysbio: 'yes' }]) assert.equal(P.keySource(k), 'recovery');
  const s = page('Private.vue');
  assert.match(cut(s, 'async function unlockWithWallet()', '\n}\n'), /opened\(first, account, \{ old: P\.keySource\(walletKind\(\)\) !== 'wallet' \}\);/);
  const act = cut(s, 'const action = computed(', '\nasync function goNow');
  assert.ok(act.indexOf('if (older.value) return { ok: false') > 0 && act.indexOf('if (older.value)') < act.indexOf("run: 'add'"), 'refused before a deposit');
  assert.match(act, /if \(fresh\.made && !fresh\.saved\) return \{ ok: false/);
  assert.match(act, /source\.value === 'wallet' \? \{ ok: true, label: 'Unlock private balance', run: 'unlock' \} : \{ ok: true, label: 'Create a recovery key', run: 'create' \}/);
  // nothing else opens a balance
  assert.equal(s.match(/\bkeys\.value = (?!null)/g).length, 1);
});

test('one run at a time from the click, on the account of the click', () => {
  const s = page('Private.vue');
  assert.match(s, /const go = once\(goNow\);/);
  for (const m of s.matchAll(/await send(?:Transaction|OnChain)\(.*/g)) assert.match(m[0], /expect: me\b/, m[0].slice(0, 90));
  for (const f of ['Privacy.vue', 'PrivateSend.vue', 'Shielded.vue']) {
    const all = [...page(f).matchAll(/await sendTransaction\(.*/g)];
    assert.ok(all.length, f);
    // the deposit of Privacy.vue compares the account itself, right before it asks the wallet
    for (const m of all) if (!/functionName: 'deposit'/.test(m[0])) assert.match(m[0], /expect: (me|from)\b/, `${f}: ${m[0].slice(0, 90)}`);
  }
});

test('"done" only after a receipt, and an unclear answer of the relayer is said to be unclear', () => {
  const run = cut(page('Private.vue'), 'async function runPrivate(', '\n}\n');
  assert.ok(run.indexOf('mustSucceed(rc, RELAY_FAILED)') > 0 && run.indexOf('mustSucceed(rc, RELAY_FAILED)') < run.indexOf("final: 'SUCCESS'"));
  assert.match(run, /cur\.phase === 'relaying' && relayUnknown\(e\)/);
  const wd = cut(page('Privacy.vue'), 'async function withdraw()', '\n}\n');
  assert.ok(wd.indexOf('relayReceipt(r, waitForReceipt)') < wd.indexOf('wd.done = true'));
  assert.match(wd, /asked && relayUnknown\(e\) \? RELAY_UNKNOWN : walletError\(e\)/);
});
