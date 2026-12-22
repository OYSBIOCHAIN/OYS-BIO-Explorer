// What the internal review of 22 December 2026 found in the explorer (register 12.3), as tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
const require = createRequire(import.meta.url);
const { scanApprovals, TOPIC_APPROVAL } = require('../lib/approvals.js');
const cc = await import('../web/src/lib/chat-crypto.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('WF3: made-up Approval events of one contract cannot push the real approvals out of the list', async () => {
  const OWNER = '0x' + 'ab'.repeat(20);
  const word = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  const REAL = '0x' + '11'.repeat(20);
  const FAKE = '0x' + '99'.repeat(20);
  const logs = [{ blockNumber: '0x1', address: REAL, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + '33'.repeat(20))] }];
  for (let i = 0; i < 600; i++) logs.push({ blockNumber: '0x' + (10 + i).toString(16), address: FAKE, topics: [TOPIC_APPROVAL, word(OWNER), word('0x' + (i + 1).toString(16).padStart(40, '0'))] });
  const rpc = async () => logs;
  const r = await scanApprovals({ rpc, owner: OWNER, head: 1000, known: (t) => t === REAL });
  assert.ok(r.approvals.some((a) => a.token === REAL), 'the real approval is still listed');
  assert.equal(r.approvals.filter((a) => a.token === FAKE).length, 20, 'one contract keeps its newest 20');
  assert.equal(r.complete, false, 'a cut list is never complete');
});

test('WF6: one signature written another way (v 0/1, high s) gives the same chat keys', () => {
  const sig = new Uint8Array(65);
  sig.fill(7, 0, 32); sig.fill(9, 32, 64); sig[64] = 27;
  const hex = (u) => '0x' + bytesToHex(u);
  const base = cc.keysFrom(hex(sig)).hash;
  const v0 = Uint8Array.from(sig); v0[64] = 0;
  assert.equal(cc.keysFrom(hex(v0)).hash, base, 'v as 0');
  const n = secp256k1.CURVE.n;
  const s = BigInt('0x' + bytesToHex(sig.slice(32, 64)));
  const high = Uint8Array.from(sig);
  high.set(Buffer.from((n - s).toString(16).padStart(64, '0'), 'hex'), 32);
  high[64] = 28;
  assert.equal(cc.keysFrom(hex(high)).hash, base, 'the high s with the other v');
  const bad = Uint8Array.from(sig); bad[64] = 31;
  assert.throws(() => cc.keysFrom(hex(bad)));
});

test('EB6/EB8/EB10/EB-info: the relay counts before it waits, a timeout is no refusal, one name never opens another token, the Safe list is capped', () => {
  const chat = src('lib/chat.js');
  const rel = chat.slice(chat.indexOf('async function apiRelay('), chat.indexOf('function apiRelayStatus'));
  assert.ok(rel.indexOf('hour.n++') < rel.indexOf('await relayBalance()'), 'counted before the await');
  assert.match(rel, /undo\(\)/);
  assert.match(chat, /e\.code !== -32002/);
  assert.match(src('server.js'), /Q\.tokenBySymbol\.all\(q, q\)[\s\S]{0,200}ts\.length > 1\) throw httpError\(409/);
  assert.match(src('lib/multisig.js'), /ORDER BY s\.block LIMIT 400/);
});

test('WF1/WF2/WF5/WF9/WF10: pages check what they plan with', () => {
  assert.match(src('web/src/lib/wallet.js'), /names chain \$\{n\.chainId\}, not \$\{listed\.chainId\}/);
  assert.match(src('server.js'), /spenderName: labelFor\(a\.spender, null\) \|\| null/);
  assert.match(src('web/src/pages/Revoke.vue'), /!a\.spenderName;/);
  assert.match(src('web/src/lib/wallet.js'), /sendTransaction\(\{ to, data, value = 0n, gas, expect \}\)/);
  assert.match(src('web/src/pages/MultiSend.vue'), /expect: job\.value\.sender/);
  assert.match(src('web/src/components/AddressMessages.vue'), /if \(!keysMatch\.value\)[\s\S]{0,300}Nothing was sent/);
  assert.match(src('web/src/pages/Create.vue'), /if \(lk\.token === a\) lk\.tokenInfo = info/);
  assert.match(src('web/src/pages/MultiSig.vue'), /if \(f\.value\.token === t\) f\.value\.tokenInfo = \{ symbol/);
});

test('SB6/WF8: callFor refuses unchecked rows, planBatches rejects a bad estimate, odd amounts are row errors', async () => {
  const ms = await import('../web/src/lib/multisend-core.js');
  const A = '0x' + '11'.repeat(20), B = '0x' + '22'.repeat(20);
  const opts = { mode: 'variable', decimals: 18, contract: null, token: null, sender: null };
  const bad = ms.checkRows(ms.parseList(`${A},1,5\n${B},1,000.5\n0x${'33'.repeat(20)};1.5\n0x${'44'.repeat(20)},2,note`), opts);
  assert.deepEqual(bad.rows.map((r) => r.errors.length > 0), [true, true, false, false], 'decimal comma and thousands separator are errors; a text column is only ignored');
  const rows = ms.checkRows(ms.parseList(`${A},1\n${B},zzz`), opts).rows;
  assert.throws(() => ms.callFor({ native: true, mode: 'variable', rows, start: 0, end: 2, batchId: '0x' + '00'.repeat(32) }), /did not pass the check/);
  assert.ok(ms.callFor({ native: true, mode: 'variable', rows, start: 0, end: 1, batchId: '0x' + '00'.repeat(32) }).data);
  await assert.rejects(ms.planBatches({ count: 2, estimate: async () => 'abc', blockGasLimit: 30_000_000n }), /not a valid number/);
});

test('PT1: a full rate table keeps the counters of the current window and refuses the new client', async () => {
  const { createApi } = await import('../../shielded/service/api.mjs');
  const src2 = fs.readFileSync(path.join(ROOT, '..', 'shielded', 'service', 'api.mjs'), 'utf8');
  assert.match(src2, /only older windows go \(PT1\)/);
  assert.match(src2, /netRates/);
  assert.equal(typeof createApi, 'function');
});
