// Runs in a Web Worker: makes the zero-knowledge proof of an order of private transactions version 2, so the page stays responsive. What it
// gets (the spending key among it) stays in this tab; the circuit files come from this site and are checked against their SHA-256 first.
// The SHA-256 values are fixed in this script when it is built (shielded-pins.js, OYS-932), not only taken from the list on the site.
import * as snarkjs from 'snarkjs';
import { PINNED_SHA256 } from './shielded-pins.js';

const files = new Map(); // in the memory of the worker only
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function file(f, id, name) {
  if (files.has(f.url)) return files.get(f.url);
  const r = await fetch(f.url, { credentials: 'omit' });
  if (!r.ok) throw new Error(`The circuit file could not be loaded (${r.status}).`);
  const total = f.bytes || Number(r.headers.get('content-length')) || 0;
  const parts = [];
  let got = 0, told = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (got - told > 1 << 20) { told = got; self.postMessage({ id, progress: 'download', name, got, total }); }
  }
  const all = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  // OYS-932: the digest must match the value asked for, and that value must be one fixed in this script when it was built
  const digest = hex(await crypto.subtle.digest('SHA-256', all));
  if (digest !== f.sha256 || !PINNED_SHA256.has(digest)) throw new Error('A circuit file is not the one this page expects. Nothing was proven.');
  files.set(f.url, all);
  self.postMessage({ id, progress: 'download', name, got, total: got });
  return all;
}

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.op === 'prove') {
      const wasm = await file(m.wasm, m.id, 'wasm');
      const zkey = await file(m.zkey, m.id, 'zkey');
      self.postMessage({ id: m.id, progress: 'prove' });
      const t0 = performance.now();
      // snarkjs would spread the work over helper workers made from blob: URLs, which the security policy of the site does not allow
      const { proof } = await snarkjs.groth16.fullProve(m.input, wasm, zkey, undefined, undefined, { singleThread: true });
      self.postMessage({ id: m.id, ok: true, result: { proof, ms: Math.round(performance.now() - t0) } });
    } else throw new Error('unknown request');
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
