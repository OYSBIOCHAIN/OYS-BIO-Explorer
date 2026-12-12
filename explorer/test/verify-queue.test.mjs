import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createVerifier } = require('../lib/verify.js');
const job = () => ({ address: '0x' + '11'.repeat(20), code: '0x', creationInput: null, request: {} });

test('verification queue: at most 8 waiting, the rest get 503 at once; the queue drains and accepts again', async () => {
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  const calls = Array.from({ length: 20 }, () => v.verify(job()).then(() => 'ok', (e) => e.status));
  assert.equal(v.queued(), 8, 'eight accepted and waiting');
  const res = await Promise.all(calls);
  assert.equal(res.filter((s) => s === 503).length, 12, 'the other twelve are told the verifier is busy');
  assert.equal(res.filter((s) => s === 400).length, 8, 'the accepted ones ran (and failed on purpose: no contract at the address)');
  assert.equal(v.queued(), 0, 'nothing left waiting');
  assert.equal(await v.verify(job()).then(() => 'ok', (e) => e.status), 400, 'new work is accepted after the queue drained');
});

test('verification queue: API callers (no sign-in) fill at most half; a signed-in user still gets in (OYS-246)', async () => {
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  const anon = Array.from({ length: 10 }, (_, i) => v.verify(job(), { caller: 'ip:10.0.0.' + i, anonymous: true }).then(() => 'ok', (e) => e.status));
  assert.equal(v.queued(), 4, 'four API jobs accepted (half of eight)');
  assert.equal(v.refusal({ caller: 'ip:10.9.9.9', anonymous: true }).status, 503, 'a fifth API caller is told the verifier is busy');
  assert.equal(v.refusal({ caller: 'addr:0xabc' }), null, 'a signed-in user would still be accepted');
  const signed = v.verify(job(), { caller: 'addr:0xabc' }).then(() => 'ok', (e) => e.status);
  assert.equal(v.queued(), 5);
  const res = await Promise.all(anon);
  assert.equal(res.filter((s) => s === 503).length, 6);
  assert.equal(await signed, 400, 'the signed-in job ran');
  assert.equal(v.queued(), 0);
});

test('verification queue: one caller has at most 2 jobs waiting; 429 for the third, accepted again when done (OYS-246)', async () => {
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  const who = { caller: 'addr:0xdef' };
  const a = v.verify(job(), who).then(() => 'ok', (e) => e.status);
  const b = v.verify(job(), who).then(() => 'ok', (e) => e.status);
  assert.equal(await v.verify(job(), who).then(() => 'ok', (e) => e.status), 429, 'the third job of the same caller is refused');
  assert.equal(await v.verify(job(), { caller: 'addr:0x123' }).then(() => 'ok', (e) => e.status), 400, 'another caller is accepted (and ran)');
  assert.deepEqual([await a, await b], [400, 400]);
  assert.equal(await v.verify(job(), who).then(() => 'ok', (e) => e.status), 400, 'the caller is accepted again after its jobs finished');
});

test('verification queue: a signed-in job starts before API jobs that have not started yet (review 12 Dec 2026)', async () => {
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  const started = [];
  // the job reads `code` the moment it starts compiling, so the getter records the order the jobs run in
  const tagged = (label) => ({ address: '0x' + '22'.repeat(20), get code() { started.push(label); return '0x'; }, creationInput: null, request: {} });
  const runs = [1, 2, 3].map((i) => v.verify(tagged('api' + i), { caller: 'ip:10.1.0.' + i, anonymous: true }).then(() => 'ok', (e) => e.status));
  runs.push(v.verify(tagged('page'), { caller: 'addr:0xabc' }).then(() => 'ok', (e) => e.status));
  assert.deepEqual(await Promise.all(runs), [400, 400, 400, 400]);
  assert.deepEqual(started, ['api1', 'page', 'api2', 'api3'], 'the first API job had started; the signed-in job runs next');
  assert.equal(v.queued(), 0);
});

test('verification queue: reserve takes a place at once, release gives it back once; a wallet and its IP share the limit (review 12 Dec 2026)', () => {
  const v = createVerifier({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-')) });
  const api = { caller: 'ip:1.1.1.1', anonymous: true };
  const t1 = v.reserve(api);
  const t2 = v.reserve(api);
  assert.throws(() => v.reserve(api), (e) => e.status === 429, 'the third place of one caller is refused');
  assert.equal(v.queued(), 2);
  t1.release();
  t1.release();
  assert.equal(v.queued(), 1, 'a second release of the same ticket changes nothing');
  t2.release();
  assert.equal(v.queued(), 0);
  const w1 = v.reserve({ callers: ['addr:0xa1', 'ip:9.9.9.9'] });
  const w2 = v.reserve({ callers: ['addr:0xa2', 'ip:9.9.9.9'] });
  assert.throws(() => v.reserve({ callers: ['addr:0xa3', 'ip:9.9.9.9'] }), (e) => e.status === 429, 'new wallets from the same IP do not get around the limit');
  assert.equal(v.refusal({ callers: ['addr:0xa3', 'ip:8.8.8.8'] }), null, 'the same wallet from another IP would be accepted');
  w1.release();
  w2.release();
  assert.equal(v.queued(), 0);
});
