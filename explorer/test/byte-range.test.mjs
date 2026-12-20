import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { byteRange } = createRequire(import.meta.url)('../lib/byte-range.js');

test('the parts a browser asks for', () => {
  assert.deepEqual(byteRange('bytes=0-1', 100), { start: 0, end: 1 });
  assert.deepEqual(byteRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(byteRange('bytes=40-400', 100), { start: 40, end: 99 });
  assert.deepEqual(byteRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange('bytes=-1000', 100), { start: 0, end: 99 });
  assert.deepEqual(byteRange('bytes=99-99', 100), { start: 99, end: 99 });
});
test('no such part', () => { for (const h of ['bytes=100-', 'bytes=100-200', 'bytes=-0', 'bytes=999999999999999-']) assert.equal(byteRange(h, 100), false, h); });
test('the whole file when there is no header, or one that is not understood', () => {
  for (const h of [undefined, '', 'bytes=-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=a-b', ' bytes=0-1', 'bytes=0-1\n', 'bytes=1e3-', `bytes=${'9'.repeat(40)}-`]) assert.equal(byteRange(h, 100), null, JSON.stringify(h));
  assert.equal(byteRange('bytes=0-1', 0), null);
});
