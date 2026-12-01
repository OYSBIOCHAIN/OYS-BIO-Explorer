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
