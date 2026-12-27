// Runs in a Web Worker: makes and checks zero-knowledge proofs so the page stays responsive.
// The secrets it receives stay inside this browser; the circuit files come from this explorer.
// Each file is checked against its SHA-256 before use; the value must be one fixed in this script when it was built (privacy-pins.js),
// not only the one named by the list on the site (continuous audit 25 Dec 2026, J1; the same check as OYS-932 for version 2).
import * as snarkjs from 'snarkjs';
import { PINNED_SHA256 } from './privacy-pins.js';

const files = new Map(); // in the memory of the worker only
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function file(f) {
  if (!f || typeof f.url !== 'string' || typeof f.sha256 !== 'string') throw new Error('A circuit file is not the one this page expects. Nothing was proven.');
  if (!files.has(f.url)) {
    const r = await fetch(f.url, { credentials: 'omit' });
    if (!r.ok) throw new Error(`Could not download ${f.url} (${r.status}).`);
    const all = new Uint8Array(await r.arrayBuffer());
    const digest = hex(await crypto.subtle.digest('SHA-256', all));
    if (digest !== f.sha256 || !PINNED_SHA256.has(digest)) throw new Error('A circuit file is not the one this page expects. Nothing was proven.');
    files.set(f.url, { sha256: digest, all });
  }
  const got = files.get(f.url);
  if (got.sha256 !== f.sha256) throw new Error('A circuit file is not the one this page expects. Nothing was proven.');
  return got.all;
}

// snarkjs normally spreads the maths over helper workers that it starts from blob: URLs, which the
// explorer's Content-Security-Policy does not allow. Proving is asked to stay on this one thread;
// verifying has no such option, so it is handed a single-threaded curve through the cache it checks.
let single = null;
async function useSingleThread() {
  if (!single) single = await snarkjs.curves.getCurveFromName('bn128', { singleThread: true });
  globalThis.curve_bn128 = single;
}

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.op === 'prove') {
      self.postMessage({ id: m.id, progress: 'download' });
      const [wasm, zkey] = await Promise.all([file(m.wasm), file(m.zkey)]);
      self.postMessage({ id: m.id, progress: 'prove' });
      const t0 = Date.now();
      const out = await snarkjs.groth16.fullProve(m.input, wasm, zkey, undefined, undefined, { singleThread: true });
      self.postMessage({ id: m.id, ok: true, result: { proof: out.proof, publicSignals: out.publicSignals, ms: Date.now() - t0 } });
    } else if (m.op === 'verify') {
      const vkey = JSON.parse(new TextDecoder().decode(await file(m.vkey)));
      await useSingleThread();
      const good = await snarkjs.groth16.verify(vkey, m.publicSignals, m.proof);
      self.postMessage({ id: m.id, ok: true, result: good === true });
    } else if (m.op === 'warm') {
      if (!Array.isArray(m.files)) throw new Error('unknown request');
      await Promise.all(m.files.map((f) => file(f)));
      self.postMessage({ id: m.id, ok: true, result: true });
    } else {
      throw new Error('unknown request');
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
