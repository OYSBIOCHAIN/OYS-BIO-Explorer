// Continuous audit 25 Dec 2026, J1 (the same check as OYS-932 for version 2): the SHA-256 of the circuit files of the privacy pool is fixed
// in the page's script when it is built; the list on the site and the downloaded files must match it.
//   node --test explorer/test/privacy-pins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..', 'web');
const LIB = path.join(WEB, 'src', 'lib');
const { PRIVACY_PINS, PINNED_SHA256, KINDS, PARTS, pinned } = await import(pathToFileURL(path.join(LIB, 'privacy-pins.js')).href);
const clone = (o) => JSON.parse(JSON.stringify(o));
const LIST = JSON.parse(fs.readFileSync(path.join(WEB, 'public', 'privacy-circuits.json'), 'utf8'));

test('J1: the pins are the list the explorer serves, and each file name carries its hash', () => {
  assert.deepEqual(KINDS, ['withdraw', 'commitment']);
  assert.deepEqual(PARTS, ['wasm', 'zkey', 'vkey']);
  assert.deepEqual(Object.keys(LIST.circuits).sort(), [...KINDS].sort());
  for (const k of KINDS) for (const p of PARTS) {
    const f = LIST.circuits[k][p];
    assert.deepEqual({ file: f.file, bytes: f.bytes, sha256: f.sha256 }, { ...PRIVACY_PINS[k][p] }, `${k}.${p}`);
    assert.ok(f.file.includes(f.sha256.slice(0, 16)), `${k}.${p}: the file name carries its hash`);
    assert.equal(pinned(k, p, f), true);
  }
  assert.equal(PINNED_SHA256.size, 6);
  assert.ok(Object.isFrozen(PRIVACY_PINS) && Object.isFrozen(PRIVACY_PINS.withdraw.zkey));
});

test('J1: the circuit files in the vendor folder hash to the pins (when that folder is in this copy)', () => {
  const dir = path.join(WEB, 'public', 'vendor', 'privacy');
  if (!fs.existsSync(dir)) return; // the test box does not receive the vendor folder
  for (const k of KINDS) for (const p of PARTS) {
    const { file, bytes, sha256 } = PRIVACY_PINS[k][p];
    const buf = fs.readFileSync(path.join(dir, file));
    assert.equal(buf.length, bytes, `${file}: size`);
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), sha256, `${file}: SHA-256`);
  }
});

async function loadProver(body) {
  globalThis.location = { origin: 'https://explorer.example' };
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return import(pathToFileURL(path.join(LIB, 'privacy-prover.js')).href + '?t=' + Math.random());
}

test('J1: the page takes the list when it names exactly the pinned files', async () => {
  const { circuits } = await loadProver(clone(LIST));
  const m = await circuits();
  assert.deepEqual(m.circuits.withdraw.zkey, { ...PRIVACY_PINS.withdraw.zkey });
  assert.deepEqual(m.circuits.commitment.vkey, { ...PRIVACY_PINS.commitment.vkey });
});

test('J1: a list changed on the server, even together with the file, is refused', async () => {
  const bad = clone(LIST);
  bad.circuits.withdraw.zkey.sha256 = 'ab'.repeat(32);
  bad.circuits.withdraw.zkey.file = 'withdraw-abababababababab.zkey';
  await assert.rejects((await loadProver(bad)).circuits(), /not the ones this page expects/);
  const vkey = clone(LIST);
  vkey.circuits.commitment.vkey.sha256 = 'cd'.repeat(32);
  vkey.circuits.commitment.vkey.file = 'commitment-vkey-cdcdcdcdcdcdcdcd.json';
  await assert.rejects((await loadProver(vkey)).circuits(), /not the ones this page expects/);
  const bytes = clone(LIST);
  bytes.circuits.commitment.wasm.bytes += 1;
  await assert.rejects((await loadProver(bytes)).circuits(), /not the ones this page expects/);
  const name = clone(LIST);
  name.circuits.withdraw.wasm.file = 'withdraw-other.wasm';
  await assert.rejects((await loadProver(name)).circuits(), /not the ones this page expects/);
  const missing = clone(LIST);
  delete missing.circuits.withdraw.vkey;
  await assert.rejects((await loadProver(missing)).circuits(), /cannot be read/);
  const path_ = clone(LIST);
  path_.circuits.withdraw.zkey.file = '../../evil.zkey';
  await assert.rejects((await loadProver(path_)).circuits(), /cannot be read/);
  assert.equal(pinned('other', 'wasm', PRIVACY_PINS.withdraw.wasm), false);
  assert.equal(pinned('withdraw', 'zkey', PRIVACY_PINS.withdraw.wasm), false);
  assert.equal(pinned('__proto__', 'wasm', PRIVACY_PINS.withdraw.wasm), false);
});

test('J1: the worker refuses a file whose SHA-256 is not pinned, even when the request names that SHA-256', async () => {
  const sent = [];
  globalThis.self = { postMessage: (m) => sent.push(m) };
  const evil = new TextEncoder().encode('not the circuit');
  const evilHash = crypto.createHash('sha256').update(evil).digest('hex');
  globalThis.fetch = async () => new Response(evil, { status: 200 });
  await import(pathToFileURL(path.join(LIB, 'privacy-worker.js')).href);
  const f = { url: 'https://explorer.example/vendor/privacy/x.wasm', bytes: evil.length, sha256: evilHash };
  await self.onmessage({ data: { id: 7, op: 'prove', input: {}, wasm: f, zkey: f } });
  let last = sent.at(-1);
  assert.equal(last.id, 7);
  assert.equal(last.ok, false);
  assert.match(last.error, /not the one this page expects/);
  // a changed verification key would let a forged report pass the check of Privacy.vue; it is refused before verify runs
  const v = { url: 'https://explorer.example/vendor/privacy/v.json', bytes: evil.length, sha256: evilHash };
  await self.onmessage({ data: { id: 8, op: 'verify', vkey: v, proof: {}, publicSignals: [] } });
  last = sent.at(-1);
  assert.equal(last.id, 8);
  assert.equal(last.ok, false);
  assert.match(last.error, /not the one this page expects/);
  // a pinned value named by the request, with other bytes behind it, is refused too
  const swap = { url: 'https://explorer.example/vendor/privacy/y.zkey', bytes: 1, sha256: PRIVACY_PINS.withdraw.zkey.sha256 };
  await self.onmessage({ data: { id: 9, op: 'warm', files: [swap] } });
  last = sent.at(-1);
  assert.equal(last.id, 9);
  assert.equal(last.ok, false);
  assert.match(last.error, /not the one this page expects/);
  // the old form of the request (bare addresses) is refused
  await self.onmessage({ data: { id: 10, op: 'warm', urls: ['https://explorer.example/vendor/privacy/x.wasm'] } });
  assert.equal(sent.at(-1).ok, false);
  assert.equal(sent.some((m) => m.progress === 'prove' || m.ok === true), false, 'nothing was proven or verified');
});

test('J1: the worker takes the real circuit files (when the vendor folder is in this copy)', async () => {
  const dir = path.join(WEB, 'public', 'vendor', 'privacy');
  if (!fs.existsSync(dir)) return;
  const sent = [];
  globalThis.self = globalThis.self || {};
  globalThis.self.postMessage = (m) => sent.push(m);
  globalThis.fetch = async (u) => new Response(fs.readFileSync(path.join(dir, path.basename(new URL(u).pathname))), { status: 200 });
  await import(pathToFileURL(path.join(LIB, 'privacy-worker.js')).href);
  const at = (f) => ({ url: 'https://explorer.example/vendor/privacy/' + f.file, bytes: f.bytes, sha256: f.sha256 });
  await self.onmessage({ data: { id: 21, op: 'warm', files: KINDS.flatMap((k) => PARTS.map((p) => at(PRIVACY_PINS[k][p]))) } });
  assert.deepEqual(sent.at(-1), { id: 21, ok: true, result: true });
  // a request that names another pinned value for a file already in memory is refused
  await self.onmessage({ data: { id: 22, op: 'warm', files: [{ ...at(PRIVACY_PINS.withdraw.wasm), sha256: PRIVACY_PINS.withdraw.zkey.sha256 }] } });
  assert.equal(sent.at(-1).id, 22);
  assert.equal(sent.at(-1).ok, false);
});

test('J1: the worker and the page import the pins from the built script', () => {
  const w = fs.readFileSync(path.join(LIB, 'privacy-worker.js'), 'utf8');
  const p = fs.readFileSync(path.join(LIB, 'privacy-prover.js'), 'utf8');
  assert.match(w, /import \{ PINNED_SHA256 \} from '\.\/privacy-pins\.js'/);
  assert.match(w, /digest !== f\.sha256 \|\| !PINNED_SHA256\.has\(digest\)/);
  assert.match(p, /import \{ KINDS, PARTS, pinned \} from '\.\/privacy-pins\.js'/);
  assert.doesNotMatch(w, /m\.urls/);
});
