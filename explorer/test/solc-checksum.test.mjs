// OYS-312 (12 Dec 2026): a solc build is used only with the SHA-256 of the official compiler list; a list entry without
// a checksum, or a download that does not match it, is refused before anything is compiled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createVerifier } = require('../lib/verify.js');

const BODY = Buffer.from('/* not a compiler */');
const SHA = crypto.createHash('sha256').update(BODY).digest('hex');
const LIST = {
  builds: [
    { path: 'soljson-v0.8.20+commit.a1b79de6.js', version: '0.8.20', longVersion: '0.8.20+commit.a1b79de6' },
    { path: 'soljson-v0.8.21+commit.d9974bed.js', version: '0.8.21', longVersion: '0.8.21+commit.d9974bed', sha256: '0x' + '11'.repeat(32) },
    { path: 'soljson-v0.8.22+commit.4fc1097e.js', version: '0.8.22', longVersion: '0.8.22+commit.4fc1097e', sha256: '0x' + SHA },
  ],
};
let downloads = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/list.json')) return new Response(JSON.stringify(LIST), { status: 200 });
  downloads++;
  return new Response(BODY, { status: 200 });
};
test.after(() => { globalThis.fetch = realFetch; });

function verifier() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oysbio-solc-'));
  return { v: createVerifier({ dataDir: dir }), dir };
}
const req = (compilerVersion) => ({ address: '0x' + '22'.repeat(20), code: '0x6000', creationInput: '0x', request: { compilerVersion, source: 'contract A {}' } });

test('a build without a SHA-256 in the list is refused and never downloaded', async () => {
  const { v } = verifier();
  downloads = 0;
  await assert.rejects(v.verify(req('v0.8.20+commit.a1b79de6')), /no SHA-256 for solc v0\.8\.20/);
  assert.equal(downloads, 0);
});

test('a download that does not match the SHA-256 is refused and not kept', async () => {
  const { v, dir } = verifier();
  await assert.rejects(v.verify(req('v0.8.21+commit.d9974bed')), /failed its checksum/);
  assert.equal(fs.existsSync(path.join(dir, 'solc', 'soljson-v0.8.21+commit.d9974bed.js')), false);
});

test('a download that matches is kept (and then handed to the compiler)', async () => {
  const { v, dir } = verifier();
  // the fake compiler fails in the worker; what matters is that the checked file was stored first
  await assert.rejects(v.verify(req('v0.8.22+commit.4fc1097e')));
  const f = path.join(dir, 'solc', 'soljson-v0.8.22+commit.4fc1097e.js');
  assert.equal(fs.existsSync(f), true);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'), SHA);
});
