// OYS-535: which proving keys the page and the wallet take when the keys of a new setup are on their way.   node --test explorer/test/shielded-key-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PINNED_SHA256, SHIELDED_NEXT, SHIELDED_PINS, pinnedHashes, setOf } from '../web/src/lib/shielded-pins.js';

const next = Object.fromEntries(['S', 'L'].map((s) => [s, { ...SHIELDED_PINS[s], vkey: s.repeat(64), zkey: { file: `${s}.new.zkey`, bytes: 1, sha256: s.toLowerCase().repeat(64) } }]));
test('the set follows the hash that the service tells', () => {
  for (const s of ['S', 'L']) {
    assert.equal(setOf(s, SHIELDED_PINS[s].vkey), 'now');
    assert.equal(setOf(s, undefined), 'now', 'a service that tells none is one from before');
    assert.equal(setOf(s, next[s].vkey, SHIELDED_PINS, next), 'next');
    assert.equal(setOf(s, next[s].vkey), SHIELDED_NEXT ? setOf(s, next[s].vkey) : null, 'an unknown key is refused');
    assert.equal(setOf(s, next[s === 'S' ? 'L' : 'S'].vkey, SHIELDED_PINS, next), null, 'the key of the other shape');
  }
  assert.equal(pinnedHashes(SHIELDED_PINS, next).size, 6, 'the circuits stay, two proving keys come');
  assert.equal(PINNED_SHA256.size, SHIELDED_NEXT ? 6 : 4);
});
// the public copy of the explorer has no wallet folder beside it
const alone = !fs.existsSync(path.join(import.meta.dirname, '..', '..', 'wallet', 'src'));
test('page and wallet hold the same keys, and the vkey hashes are those of the published setup', { skip: alone && 'no wallet source here' }, async () => {
  const root = path.join(import.meta.dirname, '..', '..'), json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const w = json('wallet/src/private/circuits.json');
  assert.deepEqual(w.circuits, JSON.parse(JSON.stringify(SHIELDED_PINS)));
  assert.deepEqual(w.next, JSON.parse(JSON.stringify(SHIELDED_NEXT)));
  assert.equal(fs.readFileSync(path.join(root, 'wallet/src/private/app/lib/shielded-pins.js'), 'utf8'), fs.readFileSync(path.join(root, 'explorer/web/src/lib/shielded-pins.js'), 'utf8'));
  for (const s of ['S', 'L']) { const f = `audit/shielded-20261215/ceremony/out/${s}.vkey.json`; if (fs.existsSync(path.join(root, f))) assert.equal(crypto.createHash('sha256').update(JSON.stringify(json(f))).digest('hex'), SHIELDED_PINS[s].vkey); }
});
