// explorer/lib/pqaccount.js: /api/pq-account/<address> for the hybrid-signatures badge (docs/hybrid-pq-accounts.md 8.10).
//   node --test explorer/test/pqaccount.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPQAccountProxy } = require('../lib/pqaccount.js');
const httpError = (status, message) => Object.assign(new Error(message), { status });
const A = '0x00000000000000000000000000000000000000Aa';
const enrolled = (address = A) => ({ address, active: true, forkBlock: '0x64', enrolOpen: false, enrolCloseBlock: '0x1f4', enrolled: true, keyHash: '0x' + 'AB'.repeat(32), sinceBlock: '0x7b', publicKey: '0x' + '22'.repeat(1312), blockNumber: '0x200' });
const stub = (answer) => {
  const calls = [];
  const rpc = async (method, params, opts) => { calls.push({ method, params, opts }); return answer(method, params); };
  return { rpc, calls };
};

test('pq-account: the node answer, without the public key, numbers as numbers', async () => {
  const s = stub(() => enrolled());
  const p = createPQAccountProxy({ rpc: s.rpc, httpError });
  const r = await p.read(A);
  assert.deepEqual(r, { available: true, address: A, active: true, enrolled: true, enrolOpen: false, enrolCloseBlock: 500, forkBlock: 100, sinceBlock: 123, keyHash: '0x' + 'ab'.repeat(32), blockNumber: 512 });
  assert.deepEqual(s.calls[0].params, [A, 'latest']);
  assert.equal(s.calls[0].method, 'oys_pqAccount');
  assert.ok(s.calls[0].opts.timeoutMs > 0, 'the node call has a timeout');
  assert.equal(JSON.stringify(r).includes('2222'), false, 'no public key');
});

test('pq-account: a bad address is a 400 and never reaches the node', async () => {
  const s = stub(() => enrolled());
  const p = createPQAccountProxy({ rpc: s.rpc, httpError });
  for (const bad of ['', '0x12', A + '00', 'x' + A.slice(1), '0x' + 'g'.repeat(40), '../health', null]) {
    await assert.rejects(p.read(bad), (e) => e.status === 400, String(bad));
  }
  assert.equal(s.calls.length, 0);
});

test('pq-account: kept per address for the TTL (any case), then asked again', async () => {
  let t = 1000;
  const s = stub(() => enrolled());
  const p = createPQAccountProxy({ rpc: s.rpc, httpError, ttlMs: 15000, now: () => t });
  await p.read(A);
  await p.read(A.toLowerCase());
  assert.equal(s.calls.length, 1);
  t += 15001;
  await p.read(A);
  assert.equal(s.calls.length, 2);
});

test('pq-account: a node without the method answers available false; other failures are 502 and not kept', async () => {
  const none = createPQAccountProxy({ rpc: async () => { throw Object.assign(new Error('oys_pqAccount: the method does not exist'), { code: -32601 }); }, httpError });
  assert.deepEqual(await none.read(A), { available: false });
  let n = 0;
  const down = createPQAccountProxy({ rpc: async () => { n++; throw Object.assign(new Error('fetch failed'), { code: undefined }); }, httpError });
  await assert.rejects(down.read(A), (e) => e.status === 502);
  await assert.rejects(down.read(A), (e) => e.status === 502);
  assert.equal(n, 2, 'a failure is not kept');
  assert.equal(down.size(), 0);
});

test('pq-account: an answer for another address or with odd fields is not trusted', async () => {
  const other = createPQAccountProxy({ rpc: async () => enrolled('0x00000000000000000000000000000000000000bb'), httpError });
  await assert.rejects(other.read(A), (e) => e.status === 502);
  const odd = createPQAccountProxy({ rpc: async () => ({ ...enrolled(), sinceBlock: '0xffffffffffffffffff', keyHash: 'nope', enrolled: 'true', blockNumber: 7 }), httpError });
  const r = await odd.read(A);
  assert.equal(r.sinceBlock, null);
  assert.equal(r.keyHash, null);
  assert.equal(r.enrolled, false, 'only boolean true counts');
  assert.equal(r.blockNumber, null);
});

test('pq-account: the cache is bounded', async () => {
  const p = createPQAccountProxy({ rpc: async (m, [a]) => ({ ...enrolled(a) }), httpError, max: 3 });
  for (let i = 1; i <= 10; i++) await p.read('0x' + i.toString(16).padStart(40, '0'));
  assert.equal(p.size(), 3);
});
