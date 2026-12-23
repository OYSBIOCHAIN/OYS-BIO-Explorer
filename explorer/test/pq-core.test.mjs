// Hybrid accounts in the explorer (web/src/lib/pq-core.js): the type 0x50 label and the address badge, and that the
// pages use them (the badge on either network, only from /api/pq-account, only when active and enrolled).
//   node --test explorer/test/pq-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { txTypeName, isPQType, pqFromApi, pqBadge, PQ_LABEL } from '../web/src/lib/pq-core.js';

const A = '0x' + 'ab'.repeat(20);
const PAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src', 'pages');

test('transaction type labels', () => {
  assert.equal(PQ_LABEL, 'Hybrid signatures (ECDSA + ML-DSA-44)');
  assert.equal(txTypeName(80), `${PQ_LABEL} (type 0x50)`);
  assert.equal(txTypeName('0x50'), `${PQ_LABEL} (type 0x50)`);
  assert.equal(txTypeName('80'), `${PQ_LABEL} (type 0x50)`);
  assert.equal(txTypeName(80n), `${PQ_LABEL} (type 0x50)`);
  assert.equal(txTypeName(2), 'EIP-1559 (type 2)');
  assert.equal(txTypeName('0x1'), 'EIP-2930 (type 1)');
  assert.equal(txTypeName(0), 'Legacy (type 0)');
  assert.equal(txTypeName(null), 'Legacy (type 0)');
  assert.equal(txTypeName(undefined), 'Legacy (type 0)');
  assert.equal(txTypeName(3), 'Blob (type 3)');
  assert.equal(txTypeName(0x7e), 'Type 0x7e');
  assert.equal(txTypeName('junk'), 'Unknown type');
  assert.equal(txTypeName('0x'), 'Unknown type');
  assert.equal(txTypeName(-1), 'Unknown type');
  assert.ok(isPQType(80) && isPQType('0x50') && !isPQType(2) && !isPQType(null) && !isPQType('0x500'));
});

test('pqFromApi reads the explorer answer (/api/pq-account) and refuses anything unexpected', () => {
  const ok = { available: true, address: A, active: true, enrolled: true, enrolOpen: false, enrolCloseBlock: 500, forkBlock: 100, sinceBlock: 123, keyHash: '0x' + 'ab'.repeat(32), blockNumber: 512 };
  assert.deepEqual(pqFromApi(ok, A), { address: A, active: true, enrolled: true, forkBlock: 100, sinceBlock: 123, keyHash: '0x' + 'ab'.repeat(32), blockNumber: 512 });
  assert.deepEqual(pqFromApi(ok, A.toUpperCase().replace('0X', '0x')).address, A, 'any case of the address');
  assert.equal(pqFromApi({ available: false }, A), null, 'a node without the method');
  assert.equal(pqFromApi(null, A), null, 'the request failed');
  assert.equal(pqFromApi('nope', A), null);
  assert.equal(pqFromApi({ ...ok, available: 'true' }, A), null);
  assert.equal(pqFromApi({ ...ok, address: '0x' + 'b'.repeat(40) }, A), null, 'an answer for another address');
  assert.equal(pqFromApi(ok, 'nope'), null);
  assert.equal(pqFromApi(ok, '0x1234'), null);
  assert.equal(pqFromApi({ ...ok, sinceBlock: -1 }, A).sinceBlock, null);
  assert.equal(pqFromApi({ ...ok, sinceBlock: 2 ** 60 }, A).sinceBlock, null);
});

test('the badge shows only for an enrolled account with the fork active, and never says quantum-[s]afe', () => {
  const ok = { available: true, address: A, active: true, enrolled: true, forkBlock: 100, sinceBlock: 1234567, keyHash: null, blockNumber: 2000000 };
  const b = pqBadge(pqFromApi(ok, A));
  assert.equal(b.text, 'Hybrid signatures (ECDSA + ML-DSA-44)');
  assert.match(b.title, /since block 1,234,567\./);
  assert.match(b.title, /ECDSA and an ML-DSA-44 signature/);
  assert.doesNotMatch(b.text + b.title, /quantum/i);
  assert.doesNotMatch(pqBadge(pqFromApi({ ...ok, sinceBlock: null }, A)).title, /since block/);
  assert.equal(pqBadge(pqFromApi({ ...ok, enrolled: false }, A)), null, 'not enrolled');
  assert.equal(pqBadge(pqFromApi({ ...ok, active: false }, A)), null, 'fork not active (a network before its fork)');
  assert.equal(pqBadge(pqFromApi({ ...ok, enrolled: 'true' }, A)), null, 'only boolean true counts');
  assert.equal(pqBadge({ active: 1, enrolled: 1 }), null);
  assert.equal(pqBadge(null), null);
});

test('Tx.vue labels the type through txTypeName and Address.vue asks /api/pq-account on either network', () => {
  const tx = fs.readFileSync(path.join(PAGES, 'Tx.vue'), 'utf8');
  assert.match(tx, /import \{ txTypeName \} from '\.\.\/lib\/pq-core\.js'/);
  assert.match(tx, /txTypeName\(t\.value\.type\)/);
  const addr = fs.readFileSync(path.join(PAGES, 'Address.vue'), 'utf8');
  assert.match(addr, /import \{ pqFromApi, pqBadge \} from '\.\.\/lib\/pq-core\.js'/);
  assert.match(addr, /watch\(\(\) => \(a\.value && !a\.value\.isContract \? String\(a\.value\.address\)\.toLowerCase\(\) : ''\), async \(addr\) => \{\n  pqFor = addr;/, 'not gated by network: the answer decides');
  assert.match(addr, /api\(`\/pq-account\/\$\{/);
  assert.match(addr, /data-test="pq-badge"/);
  assert.doesNotMatch(addr, /oys_pqAccount'|rpcUrl/, 'the page never asks the RPC itself');
  assert.doesNotMatch(tx + addr, /quantum-[s]afe/i);
});
