// /api/vault-calls (lib/vault-calls.js): only a quantum vault's execute() calls, deposits left out (wallet 0.10.8, review QR5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const { createVaultCalls } = require('../lib/vault-calls.js');

const httpError = (status, message) => Object.assign(new Error(message), { status });
const V = '0x' + 'ab'.repeat(20);
function world(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE txs (hash TEXT PRIMARY KEY, block INTEGER, idx INTEGER, ts INTEGER, sender TEXT, recipient TEXT, value TEXT,
    status INTEGER, contract TEXT, gas_used TEXT, fee TEXT, burned TEXT, method TEXT)`);
  const ins = db.prepare('INSERT INTO txs (hash, block, idx, recipient, status, method) VALUES (?, ?, ?, ?, ?, ?)');
  for (const r of rows) ins.run(r.hash, r.block, r.idx, r.to, r.status ?? 1, r.method ?? null);
  return createVaultCalls({ db, httpError, indexed: () => 5000 });
}
const P = (o = {}) => new URLSearchParams(o);

test('deposits and other calls do not count; reverted execute calls do; newest first, paged by a cursor', () => {
  const rows = [];
  for (let b = 1; b <= 3000; b++) rows.push({ hash: `0xd${b}`, block: b, idx: 0, to: V }); // 3,000 plain deposits
  for (let b = 10; b <= 1210; b += 1) if (b % 2 === 0) rows.push({ hash: `0xe${b}`, block: b, idx: 1, to: V, method: '0x20f6c4a0', status: b % 4 ? 1 : 0 });
  rows.push({ hash: '0xother', block: 50, idx: 2, to: V, method: '0xa9059cbb' });
  rows.push({ hash: '0xelse', block: 51, idx: 2, to: '0x' + 'cd'.repeat(20), method: '0x20f6c4a0' });
  const vc = world(rows);
  const a = vc.list(V.toUpperCase().replace('0X', '0x'), P());
  assert.equal(a.calls.length, 500);
  assert.equal(a.indexed, 5000);
  assert.equal(a.calls[0].hash, '0xe1210');
  assert.ok(a.calls.every((c) => c.hash.startsWith('0xe')));
  const b = vc.list(V, P({ before: a.next }));
  assert.equal(b.next, null);
  assert.equal(a.calls.length + b.calls.length, 601);
  assert.ok(b.calls.some((x) => x.status === 0));
  assert.ok(b.calls[0].block < a.calls[499].block || (b.calls[0].block === a.calls[499].block && b.calls[0].index < a.calls[499].index));
  const w = vc.list(V, P({ from: '1200' }));
  assert.deepEqual(w.calls.map((x) => x.block), [1210, 1208, 1206, 1204, 1202, 1200]);
  assert.equal(w.next, null);
});

test('bad input is refused', () => {
  const vc = world([]);
  assert.throws(() => vc.list('0x12', P()), (e) => e.status === 400);
  assert.throws(() => vc.list(V, P({ from: '-1' })), (e) => e.status === 400);
  assert.throws(() => vc.list(V, P({ before: "1' OR 1=1" })), (e) => e.status === 400);
  assert.deepEqual(vc.list(V, P()).calls, []);
});
