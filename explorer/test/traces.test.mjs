// The traces of transactions (lib/traces.js) against a small stand-in for the trace door: answers that are too large or kill the
// connection must not stop the index, and a node that is away must not cost a transaction its internal transfers.
//   node --test explorer/test/traces.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTraces } = require('../lib/traces.js');
const H = (n) => '0x' + n.toString(16).padStart(64, '0');
const PAID = { type: 'CALL', calls: [{ type: 'CALL', from: '0xAA', to: '0xBB', value: '0x5' }] };
let made = 0;

// answer(q, socket): the text to send back, or nothing
async function door(answer) {
  const file = process.platform === 'win32' ? `\\\\.\\pipe\\oys-traces-${process.pid}-${++made}` : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oys-tr-')), 'd.ipc');
  const asked = [], open = new Set();
  let server = null;
  const up = () => new Promise((r) => {
    server = net.createServer((c) => {
      open.add(c);
      c.on('close', () => open.delete(c));
      c.on('error', () => {});
      let buf = '';
      c.on('data', (d) => {
        buf += d;
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const q = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          if (q.method === 'web3_clientVersion') { c.write(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: 'v' }) + '\n'); continue; }
          asked.push(q.params[0]);
          const a = answer(q, c);
          if (a) c.write(a);
        }
      });
    }).listen(file, r);
  });
  const down = () => new Promise((r) => { server.close(() => r()); for (const c of open) c.destroy(); });
  await up();
  return { file, asked, up, down };
}
function make(file, more = {}) {
  const kept = new Map(), said = [];
  const t = createTraces({ path: file, meta: (k) => kept.get(k) ?? null, setMeta: (k, v) => kept.set(k, v), log: (m) => said.push(m), pauseMs: 5, ...more });
  return { ...t, kept, said };
}
const ok = (q, result) => JSON.stringify({ jsonrpc: '2.0', id: q.id, result }) + '\n';

test('answers come back in pieces and out of order, and a refusal of the node is no reason to stop', async () => {
  const held = [];
  const d = await door((q, c) => {
    if (q.params[0] === H(3)) return JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { message: 'execution timeout' } }) + '\n';
    held.push(q);
    if (held.length < 2) return;
    const all = ok(held[1], { n: 2 }) + ok(held[0], { n: 1 });
    c.write(all.slice(0, 15));
    setTimeout(() => c.write(all.slice(15, 60)), 10);
    setTimeout(() => c.write(all.slice(60)), 20);
  });
  const t = make(d.file);
  assert.deepEqual(await Promise.all([t.forIndex(H(1)), t.forIndex(H(2))]), [{ n: 1 }, { n: 2 }]);
  assert.equal(await t.forIndex(H(3)), null);
  assert.equal(t.kept.size, 0);
  t.close(); await d.down();
});

test('an answer that is too large is dropped at once, and the connection serves the others', async () => {
  const d = await door((q) => (q.params[0] === H(9) ? ok(q, 'f'.repeat(400_000)) : ok(q, PAID)));
  const t = make(d.file, { maxAnswer: 100_000 });
  const [big, small] = await Promise.all([t.forIndex(H(9)), t.forIndex(H(1))]);
  assert.equal(big, null);
  assert.deepEqual(small, PAID);
  assert.deepEqual(d.asked.filter((h) => h === H(9)).length, 1);
  assert.ok(t.kept.has('untraced:' + H(9)));
  assert.equal(await t.forIndex(H(9)), null, 'after a restart of the index too');
  assert.deepEqual(await t.forView(H(9), '0xb'), []);
  assert.equal(d.asked.filter((h) => h === H(9)).length, 1, 'nobody asks for it again');
  t.close(); await d.down();
});

test('a transaction whose trace ends the connection every time is given up, the next ones are traced', async () => {
  const d = await door((q, c) => { if (q.params[0] === H(66)) { c.destroy(); return; } return ok(q, PAID); });
  const t = make(d.file);
  assert.equal(await t.forIndex(H(66)), null);
  assert.equal(d.asked.length, 3);
  assert.match(t.said.join('\n'), /given up/);
  assert.deepEqual(await t.forIndex(H(1)), PAID);
  t.close(); await d.down();
});

test('many such transactions: from the fourth on one lost trace is enough', async () => {
  const d = await door((q, c) => { c.destroy(); });
  const t = make(d.file);
  for (let n = 1; n <= 5; n++) assert.equal(await t.forIndex(H(n)), null);
  assert.equal(d.asked.length, 3 * 3 + 2);
  t.close(); await d.down();
});

test('a node that is away costs no transaction its internal transfers', async () => {
  let kill = true;
  const d = await door((q, c) => { if (kill) { kill = false; c.destroy(); return; } return ok(q, PAID); });
  const t = make(d.file);
  const first = t.forIndex(H(5)); // the node goes away while it answers, and stays away
  await new Promise((r) => setTimeout(r, 3));
  await d.down();
  await assert.rejects(first, /indexed again/);
  for (let i = 0; i < 4; i++) await assert.rejects(t.forIndex(H(5)), /indexed again/);
  assert.equal(t.kept.size, 0);
  await d.up();
  assert.deepEqual(await t.forIndex(H(5)), PAID);
  t.close(); await d.down();
});

test('the transaction page asks once for a trace that gets no answer', async () => {
  const d = await door((q, c) => { if (q.params[0] === H(7)) { c.destroy(); return; } return ok(q, PAID); });
  const t = make(d.file);
  assert.deepEqual(await t.forView(H(7), '0xb'), []);
  assert.deepEqual(await t.forView(H(7), '0xb'), []);
  assert.equal(d.asked.length, 1);
  assert.equal((await t.forView(H(1), '0xb'))[0].value, '5');
  t.close(); await d.down();
});

test('no answer at all within the time counts as lost', async () => {
  const d = await door(() => {});
  const t = make(d.file, { timeoutMs: 40 });
  assert.equal(await t.forIndex(H(8)), null);
  assert.equal(d.asked.length, 3);
  t.close(); await d.down();
});
