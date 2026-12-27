// OYS-932: the SHA-256 of the circuit files of private transactions version 2 is fixed in the page's script when it is built; the list
// on the site and the downloaded files must match it.
//   node --test explorer/test/shielded-pins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const LIB = path.join(HERE, '..', 'web', 'src', 'lib');
const { SHIELDED_PINS, PINNED_SHA256, pinned } = await import(pathToFileURL(path.join(LIB, 'shielded-pins.js')).href);
const clone = (o) => JSON.parse(JSON.stringify(o));
const GOOD = { what: 'test', circuits: clone(SHIELDED_PINS) };

test('OYS-932: the pins are the same as the circuit list inside the OysBio Wallet', () => {
  const w = path.join(ROOT, 'wallet', 'src', 'private', 'circuits.json');
  if (!fs.existsSync(w)) return; // the wallet folder is not in every copy
  const wallet = JSON.parse(fs.readFileSync(w, 'utf8')).circuits;
  for (const s of ['S', 'L']) for (const p of ['wasm', 'zkey']) {
    assert.deepEqual({ file: wallet[s][p].file, bytes: wallet[s][p].bytes, sha256: wallet[s][p].sha256 }, { ...SHIELDED_PINS[s][p] }, `${s}.${p}`);
    assert.ok(SHIELDED_PINS[s][p].file.includes(SHIELDED_PINS[s][p].sha256.slice(0, 16)), 'the file name carries its hash');
  }
  assert.equal(PINNED_SHA256.size, 4);
});

async function loadProver(body) {
  globalThis.location = { origin: 'https://explorer.example' };
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return import(pathToFileURL(path.join(LIB, 'shielded-prover.js')).href + '?t=' + Math.random());
}

test('OYS-932: the page takes the list when it names exactly the pinned files', async () => {
  const { circuits } = await loadProver(GOOD);
  assert.deepEqual((await circuits()).circuits.L.zkey, { ...SHIELDED_PINS.L.zkey });
});

test('OYS-932: a list changed on the server together with the file is refused', async () => {
  const bad = clone(GOOD);
  bad.circuits.L.zkey.sha256 = 'ab'.repeat(32);
  bad.circuits.L.zkey.file = 'L.abababababababab.zkey';
  await assert.rejects((await loadProver(bad)).circuits(), /not the ones this page expects/);
  const bytes = clone(GOOD);
  bytes.circuits.S.wasm.bytes += 1;
  await assert.rejects((await loadProver(bytes)).circuits(), /not the ones this page expects/);
  const name = clone(GOOD);
  name.circuits.S.zkey.file = 'S.other.zkey';
  await assert.rejects((await loadProver(name)).circuits(), /not the ones this page expects/);
  assert.equal(pinned('X', 'wasm', SHIELDED_PINS.S.wasm), false);
});

test('audit 25 Dec 2026: a list with a missing or broken entry is refused with the plain message, not a TypeError', async () => {
  for (const change of [
    (m) => { delete m.circuits.S.wasm; },
    (m) => { m.circuits.L.zkey = null; },
    (m) => { m.circuits.L.wasm = 'L.wasm'; },
    (m) => { delete m.circuits.S.zkey.file; },
    (m) => { m.circuits.S.zkey.file = 123; },
  ]) {
    const bad = clone(GOOD);
    change(bad);
    await assert.rejects((await loadProver(bad)).circuits(), /cannot be read\. Nothing was proven/);
  }
});

test('OYS-932: the worker refuses a file whose SHA-256 is not pinned, even when the request names that SHA-256', async () => {
  const sent = [];
  globalThis.self = { postMessage: (m) => sent.push(m) };
  const evil = new TextEncoder().encode('not the circuit');
  const evilHash = crypto.createHash('sha256').update(evil).digest('hex');
  globalThis.fetch = async () => new Response(evil, { status: 200 });
  await import(pathToFileURL(path.join(LIB, 'shielded-worker.js')).href);
  const f = { url: 'https://explorer.example/vendor/shielded/x.wasm', bytes: evil.length, sha256: evilHash };
  await self.onmessage({ data: { id: 7, op: 'prove', input: {}, wasm: f, zkey: f } });
  const last = sent.at(-1);
  assert.equal(last.id, 7);
  assert.equal(last.ok, false);
  assert.match(last.error, /not the one this page expects/);
  assert.equal(sent.some((m) => m.progress === 'prove'), false, 'nothing was proven');
});

test('OYS-932: the worker and the page import the pins from the built script', () => {
  const w = fs.readFileSync(path.join(LIB, 'shielded-worker.js'), 'utf8');
  const p = fs.readFileSync(path.join(LIB, 'shielded-prover.js'), 'utf8');
  assert.match(w, /import \{ PINNED_SHA256 \} from '\.\/shielded-pins\.js'/);
  assert.match(w, /digest !== f\.sha256 \|\| !PINNED_SHA256\.has\(digest\)/);
  assert.match(p, /import \{ pinned \} from '\.\/shielded-pins\.js'/);
});
