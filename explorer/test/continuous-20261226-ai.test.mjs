// Continuous audit of 26 December 2026, lane AI (private money paths after OYS-134), as tests.
//   node --test explorer/test/continuous-20261226-ai.test.mjs
// OYS-134 (executed 26 Dec 00:12 WIB): the Testnet privacy pool takes 5% of each DEPOSIT (vettingFeeBPS 500) and the relay fee
// is 0 (maxRelayFeeBPS 0).
// AI-1: app.oys.bio/private (Private.vue) still described only the relay fee: "The rules" said "Relayer fee 0% of each private
//       payment, to the OysBio vault" and the facts of the Add tab had no fee line at all, so the 5% the pool takes from a
//       direct add was never named before signing (only the quoted add had it, in its review). The rules and the Add facts now
//       name the deposit fee (with the amount), and the relayer fee reads "none" when it is 0.
// AI-2: oys.bio/technical still said each private payment is "sent by the relayer (5% fee)".
// AI-3: docs/audit-brief-privacy.md named the demo Safe as the Testnet Entrypoint owner; the owner role is held by the
//       48-hour Treasury timelock (read on the chain: hasRole(OWNER_ROLE, timelock) true, the Safe false).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const vue = read('explorer/web/src/pages/Private.vue');
const tpl = vue.slice(vue.indexOf('<template>'));

// the pool contract (Privacy Pools Entrypoint): fee = amount * vettingFeeBPS / 10000, rounded down; the rest is the commitment
const poolFee = (v, bps) => (v * bps) / 10000n;

function line(src, start) {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `source has ${start}`);
  return src.slice(i, src.indexOf('\n', i));
}

test('AI-1: the deposit fee the page shows is the one the pool takes', () => {
  const computed = (fn) => ({ get value() { return fn(); } });
  const src = [line(vue, 'const afterVetting = '), line(vue, 'const addFee = computed(')].join('\n');
  for (const [amount, bps] of [[10n ** 18n, 500n], [123456789012345678n, 500n], [10n ** 16n, 500n], [7n, 500n], [10n ** 18n, 0n]]) {
    const f = new Function('computed', 'vetBps', 'tab', 'quoteOut', `${src}\nreturn { afterVetting, addFee };`);
    const { afterVetting, addFee } = f(computed, { value: bps }, { value: 'add' }, { value: amount });
    assert.equal(addFee.value, poolFee(amount, bps), `fee of ${amount} at ${bps}`);
    assert.equal(afterVetting(amount) + addFee.value, amount, 'what the balance gets plus the fee is what reaches the pool');
  }
  const f = new Function('computed', 'vetBps', 'tab', 'quoteOut', `${src}\nreturn addFee;`);
  assert.equal(f(computed, { value: 500n }, { value: 'send' }, { value: 10n ** 18n }).value, null, 'no deposit fee outside the Add tab');
  assert.equal(f(computed, { value: 500n }, { value: 'add' }, { value: null }).value, null, 'no fee before an amount');
});

test('AI-1: "The rules" names the deposit fee, and the relayer fee reads none when it is 0', () => {
  const rules = tpl.slice(tpl.indexOf('<h2>The rules</h2>'), tpl.indexOf('</dl>', tpl.indexOf('<h2>The rules</h2>')));
  assert.match(rules, /v-if="vetBps > 0n" data-test="pr-rule-dep-fee"><dt>Deposit fee<\/dt><dd>\{\{ Number\(vetBps\) \/ 100 \}\}% of each deposit/);
  assert.match(rules, /feeBps > 0n \? `\$\{Number\(feeBps\) \/ 100\}% of each private payment/);
  assert.match(rules, /'none: the relayer pays the gas of each private payment'/);
  assert.doesNotMatch(rules, /<dd>\{\{ Number\(feeBps\) \/ 100 \}\}% of each private payment/, 'the old row that read "0% ... to the OysBio vault"');
});

test('AI-1: the facts of the Add tab name the deposit fee for every add, direct or swapped', () => {
  const facts = tpl.slice(tpl.indexOf('data-test="pr-facts"'), tpl.indexOf('</dl>', tpl.indexOf('data-test="pr-facts"')));
  const add = facts.slice(facts.indexOf(`<template v-if="tab === 'add'">`), facts.indexOf('<template v-else>'));
  assert.ok(add.includes('<div v-if="vetBps > 0n" data-test="pr-dep-fee"><dt>Deposit fee</dt>'), 'a deposit fee row in the Add facts, whenever the pool takes one (not only for the swapped add)');
  assert.match(add, /fmt\(addFee\)/);
  const other = facts.slice(facts.indexOf('<template v-else>'));
  assert.match(other, /<dd v-if="feeBps > 0n">/);
  assert.match(other, /data-test="pr-no-relay-fee">none/);
  // the review of a send, swap or bridge: no "0 tOYS 0%" row any more
  assert.match(tpl, /<dd v-if="review.W > review.amountIn" class="mono">\{\{ fmt\(review.W - review.amountIn\) \}\}/);
});

test('AI-1: Privacy.vue (explorer /privacy) computes the same deposit fee', () => {
  const pv = read('explorer/web/src/pages/Privacy.vue');
  assert.match(pv, /return \(v \* BigInt\(\(info\.value && info\.value\.vettingFeeBPS\) \|\| 0\)\) \/ 10000n;/);
  assert.match(pv, /data-test="dep-fee">Deposit fee \{\{ info\.vettingFeeBPS \/ 100 \}\}%/);
});

test('OYS-134: the relayer asks no more than the pool allows (privacy.js feeNow)', () => {
  const src = read('explorer/lib/privacy.js');
  const f = new Function('FEE_BPS', `${line(src, 'const feeNow = ')}\nreturn feeNow;`);
  for (const env of [50n, 500n]) {
    const feeNow = f(env);
    assert.equal(feeNow({ maxRelayFeeBPS: '0' }), 0n, `the pool allows 0, the env says ${env}`);
    assert.equal(feeNow({ maxRelayFeeBPS: '10000' }), env);
    assert.equal(feeNow(null), env);
  }
});

test('OYS-134: the wallet shows 5% for the Testnet pool (deposit fee plus the relay fee 0)', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'website/src/content/technical.md')) && 'needs the full repository' }, async () => {
  const { privateInfo } = await import(pathToFileURL(path.join(ROOT, 'wallet/src/core/private.js')).href);
  const pool = '0x50031c60d3ecebba9fbd9bce1a9be4eceb3b678f';
  const answers = {
    '/privacy': { available: true, pool, symbol: 'tOYS', asset: 'native', vettingFeeBPS: 500, maxRelayFeeBPS: 0, relayer: { available: true, feeBPS: 0 } },
    '/intents': { enabled: true, bridge: { name: 'Sepolia' } },
    '/xchain': { enabled: false },
  };
  const fetchImpl = async (u) => ({ ok: true, json: async () => answers[new URL(u).pathname.replace(/^\/api/, '')] });
  const out = await privateInfo({ key: 'ai-test', name: 'OysBio Testnet', symbol: 'tOYS', explorer: 'https://explorer-testnet.oys.bio', testnet: true }, fetchImpl);
  assert.equal(out.feeBps, 500);
  assert.equal(out.mode, 'pool');
});

test('AI-2: oys.bio/technical no longer charges the relayer 5% and names the deposit fee', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'website/src/content/technical.md')) && 'needs the full repository' }, () => {
  const t = read('website/src/content/technical.md');
  assert.ok(!t.includes('sent by the relayer (5% fee)'));
  assert.ok(t.includes('sent by the relayer, which takes no fee and pays the gas'));
  assert.ok(t.includes('the pool takes 5% of each deposit as it comes in, for the OysBio FeeVault'));
});

test('AI-3: the privacy audit brief names the timelock as the Testnet Entrypoint owner', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'docs/audit-brief-privacy.md')) && 'needs the full repository' }, () => {
  const b = read('docs/audit-brief-privacy.md');
  assert.ok(!b.includes('Entrypoint owner: on testnet the demo governance Safe (2 of 3)'));
  assert.match(b, /Entrypoint owner \(`OWNER_ROLE`\): on testnet the 48-hour Treasury timelock\n {2}`0xF42d194cD4ca9F6A4a55784b4787283E0E6efF74`/);
});
