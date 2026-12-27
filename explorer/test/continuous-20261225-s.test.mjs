// What the continuous audit of 25 December 2026 (area s-hybrid-stack, hybrid transactions type 0x50 across the services) found in the
// explorer, as tests.
//   node --test explorer/test/continuous-20261225-s.test.mjs
// S-3: /api/tx gave a type 0x50 transaction only its type number: the page could not say that a transaction registered the sender's
//      ML-DSA-44 key (enrolment) or changed it (rotation), so the first transaction of a hybrid account looked like any other.
//      Now /api/tx has `hybrid` (lib/pqaccount.js pqTxDetails: what it did and the sizes, never the bytes) and Tx.vue shows a badge
//      for an enrolment or a key change (web/src/lib/pq-core.js pqTxNote).
// The transaction shapes below are those of the node (eth_getTransactionByHash on Testnet, block 920,070 enrolment and 920,073 transfer
// of the fork smoke of 24 Dec 2026): pqPublicKey only on the enrolment, pqNewPublicKey + pqNewSignature only on a key change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pqTxNote, txTypeName } from '../web/src/lib/pq-core.js';

const require = createRequire(import.meta.url);
const { pqTxDetails } = require('../lib/pqaccount.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const hex = (n, b = 'ab') => '0x' + b.repeat(n);
const base = { hash: hex(32, '11'), from: '0x62c2e2745d3fd1493642b408e22c57141d96e314', to: '0x45b7768ac3d06f2af28b96ade3cde3edd479b306', input: '0x', value: '0x38d7ea4c68000', nonce: '0x1', chainId: '0x110a6', accessList: [], v: '0x0', yParity: '0x0', r: hex(32, '69'), s: hex(32, '4a') };
const enrolment = { ...base, type: '0x50', pqPublicKey: hex(1312, 'a1'), pqSignature: hex(2420, 'b2') };
const transfer = { ...base, type: '0x50', nonce: '0x2', pqSignature: hex(2420, 'b2') };
const rotation = { ...base, type: '0x50', nonce: '0x3', pqNewPublicKey: hex(1312, 'c3'), pqNewSignature: hex(2420, 'd4'), pqSignature: hex(2420, 'b2') };

test('S-3: pqTxDetails tells the enrolment, a key change and an ordinary hybrid transaction apart, by size only', () => {
  assert.deepEqual(pqTxDetails(enrolment), { scheme: 'ML-DSA-44', enrolment: true, rotation: false, signatureBytes: 2420, publicKeyBytes: 1312, newPublicKeyBytes: null, newSignatureBytes: null });
  assert.deepEqual(pqTxDetails(transfer), { scheme: 'ML-DSA-44', enrolment: false, rotation: false, signatureBytes: 2420, publicKeyBytes: null, newPublicKeyBytes: null, newSignatureBytes: null });
  assert.deepEqual(pqTxDetails(rotation), { scheme: 'ML-DSA-44', enrolment: false, rotation: true, signatureBytes: 2420, publicKeyBytes: null, newPublicKeyBytes: 1312, newSignatureBytes: 2420 });
  for (const d of [pqTxDetails(enrolment), pqTxDetails(rotation)]) assert.equal(JSON.stringify(d).includes('a1a1') || JSON.stringify(d).includes('c3c3'), false, 'never the key bytes');
});

test('S-3: pqTxDetails is null for every other type and for odd input; type as hex or number', () => {
  for (const type of ['0x0', '0x1', '0x2', '0x3', '0x4', 2, null, undefined, '0x5', '0x500', 'garbage']) assert.equal(pqTxDetails({ ...enrolment, type }), null, String(type));
  assert.equal(pqTxDetails(null), null);
  assert.equal(pqTxDetails('0x50'), null);
  assert.equal(pqTxDetails({ ...enrolment, type: 80 }).enrolment, true, 'the number 80 is type 0x50 too');
  // a field that is not whole hex bytes counts as absent
  const odd = pqTxDetails({ ...transfer, pqPublicKey: '0x', pqNewPublicKey: '0xabc', pqSignature: 'zz' });
  assert.equal(odd.enrolment, false);
  assert.equal(odd.rotation, false);
  assert.equal(odd.signatureBytes, null);
});

test('S-3: server.js puts the hybrid details in /api/tx, from the node transaction it already read', () => {
  const s = read('server.js');
  assert.match(s, /const \{ createPQAccountProxy, pqTxDetails \} = require\('\.\/lib\/pqaccount\.js'\);/);
  const at = s.indexOf('async function apiTx(hash)');
  assert.ok(at > 0, 'apiTx not found');
  const body = s.slice(at, at + 6000);
  assert.match(body, /\['eth_getTransactionByHash', \[hash\]\]/, 'the transaction comes from the node (with its pq fields)');
  assert.match(body, /\n\s+hybrid: pqTxDetails\(tx\),/, '/api/tx has hybrid');
});

test('S-3: the Tx page badge for an enrolment or a key change, nothing for other transactions', () => {
  const en = pqTxNote(80, pqTxDetails(enrolment));
  assert.equal(en.text, 'ML-DSA-44 key enrolment');
  assert.match(en.title, /1,312-byte ML-DSA-44 public key/);
  const ro = pqTxNote('0x50', pqTxDetails(rotation));
  assert.equal(ro.text, 'ML-DSA-44 key change');
  assert.match(ro.title, /new 1,312-byte ML-DSA-44 public key/);
  assert.equal(pqTxNote(80, pqTxDetails(transfer)), null, 'an ordinary hybrid transaction: the type label says enough');
  assert.equal(pqTxNote(2, { enrolment: true }), null, 'only type 0x50');
  assert.equal(pqTxNote(80, null), null, 'an explorer API before S-3 (no hybrid field)');
  assert.equal(pqTxNote(80, 'yes'), null);
  assert.equal(pqTxNote(80, { enrolment: true }).title.includes('undefined'), false, 'sizes missing: no "undefined" in the text');
  for (const n of [en, ro]) assert.doesNotMatch(n.text + n.title, /quantum.?safe|quantum.?proof|immune|forever/i, 'wording rules (docs/hybrid-pq-accounts.md 8.9)');
  assert.equal(txTypeName(80), 'Hybrid signatures (ECDSA + ML-DSA-44) (type 0x50)', 'the type label is unchanged');

  const vue = read('web/src/pages/Tx.vue');
  assert.match(vue, /import \{ txTypeName \} from '\.\.\/lib\/pq-core\.js';/);
  assert.match(vue, /import \{ pqTxNote \} from '\.\.\/lib\/pq-core\.js';/);
  assert.match(vue, /pqTxNote\(t\.value\.type, t\.value\.hybrid\)/);
  assert.match(vue, /<span v-if="pqNote" class="badge b-neutral" :title="pqNote\.title" data-test="tx-pq-note">\{\{ pqNote\.text \}\}<\/span>/);
});
