// Audit continuous-20261225 I1: since 24 December 2026 the testnet <-> Sepolia Hyperlane bridge checks every message
// with a multisig ISM (several bridge validators, threshold 2) on both chains. The registry that /api/bridge serves
// (chain/testnet/contracts.json bridge) must say so: the live default ISMs, every validator per origin chain and the
// real threshold, and a public note that names no numbered server. Reads files only; no chain needed.
//   node --test explorer/test/continuous-20261225-i.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'testnet', 'contracts.json'), 'utf8'));
const b = reg.bridge;
const lc = (s) => String(s || '').toLowerCase();
const ADDR = /^0x[0-9a-f]{40}$/;
// the one-key ISMs retired on 24 December 2026 (bridge/live/state.json multisigIsm.switched.*.from)
const OLD_ISMS = ['0x4b64', '0x8f55'];

test('I1: the testnet bridge registry lists every validator per origin chain and a threshold that matches', () => {
  assert.equal(b.status, 'live');
  const v = b.validators;
  assert.ok(v && typeof v === 'object', 'validators missing');
  const t = Number(v.threshold);
  for (const origin of ['oysbiotestnet', 'sepolia']) {
    const list = v[origin];
    assert.ok(Array.isArray(list) && list.length >= 1, `${origin}: no validators`);
    for (const a of list) assert.match(lc(a), ADDR, `${origin}: bad validator address ${a}`);
    assert.equal(new Set(list.map(lc)).size, list.length, `${origin}: a validator is listed twice`);
    assert.ok(Number.isInteger(t) && t >= 1 && t <= list.length, `${origin}: threshold ${t} does not fit ${list.length} validators`);
    if (list.length >= 2) assert.ok(t >= 2, `${origin}: ${list.length} validators but threshold ${t}`);
  }
});

test('I1: the registry names the live multisig ISMs, not the retired one-key ISMs', () => {
  for (const side of ['local', 'remote']) {
    const ism = lc(b[side] && b[side].defaultIsm);
    assert.match(ism, ADDR, `${side}.defaultIsm missing`);
    for (const old of OLD_ISMS) assert.ok(!ism.startsWith(old), `${side}.defaultIsm is the retired ISM ${ism}`);
  }
  const state = path.join(ROOT, 'bridge', 'live', 'state.json');
  if (!fs.existsSync(state)) return; // bridge/ is not in every copy (the test box syncs chain/ and explorer/ only)
  const ms = JSON.parse(fs.readFileSync(state, 'utf8')).multisigIsm;
  if (!(ms && ms.live && ms.switched)) return;
  assert.equal(lc(b.local.defaultIsm), lc(ms.switched.oysbiotestnet.to));
  assert.equal(lc(b.remote.defaultIsm), lc(ms.switched.sepolia.to));
  // a message from origin X is checked on the other chain by validators that watch X
  assert.deepEqual(b.validators.oysbiotestnet.map(lc).sort(), ms.deployed.sepolia.validators.map(lc).sort());
  assert.deepEqual(b.validators.sepolia.map(lc).sort(), ms.deployed.oysbiotestnet.validators.map(lc).sort());
  assert.equal(Number(b.validators.threshold), Number(ms.deployed.oysbiotestnet.threshold));
});

test('I1: the public bridge note names no numbered server and no single validator', () => {
  const note = String(b.note || '');
  assert.ok(note.length > 0, 'note missing');
  assert.doesNotMatch(note, /Validator\s*\d/i);
  assert.doesNotMatch(note, /threshold 1|one OysBio validator/i);
});

test('I1: the explorer bridge page does not say one validator signs the testnet bridge', () => {
  const page = fs.readFileSync(path.join(ROOT, 'explorer', 'web', 'src', 'pages', 'Bridge.vue'), 'utf8');
  assert.doesNotMatch(page, /The bridge validator signs the message/);
  assert.doesNotMatch(page, /The validator and the relayer are run by OysBio/);
  assert.doesNotMatch(page, /Validator\s*\d/);
});

// I2: the faucet promised "The OysBio team has been notified" when it runs dry, but nothing tells anyone (no alert,
// no metric and no log line for a refusal with a status). The answer says only what is true.
test('I2: an empty faucet does not claim that the team has been notified', () => {
  const src = fs.readFileSync(path.join(ROOT, 'explorer', 'lib', 'faucet.js'), 'utf8');
  assert.doesNotMatch(src, /has been notified/);
  assert.match(src, /The faucet is empty right now\. Try again later\./);
});

test('I1: the developer docs and the technical paper describe the multisig, not one validator per chain', { skip: !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'website/src/content/technical.md')) && 'needs the full repository' }, () => {
  const files = ['explorer/web/src/developers/api.md', 'website/devsite/content/api.md', 'website/src/content/technical.md', 'docs/audit-brief-intents.md'];
  let read = 0;
  for (const f of files) {
    const p = path.join(ROOT, ...f.split('/'));
    if (!fs.existsSync(p)) continue; // docs/ is not in every copy
    read++;
    const s = fs.readFileSync(p, 'utf8');
    assert.doesNotMatch(s, /one OysBio validator per chain|one OysBio validator and relayer per side|validator of that chain \(one of one\)|Because one key per side can issue/, f);
  }
  assert.ok(read >= 2, 'the developer docs were not found');
});
