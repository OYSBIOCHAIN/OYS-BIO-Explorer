// Runs in a Web Worker: makes and checks zero-knowledge proofs so the page stays responsive.
// The secrets it receives stay inside this browser; the circuit files come from this explorer.
import * as snarkjs from 'snarkjs';

const files = new Map();
async function file(url) {
  if (!files.has(url)) {
    const r = await fetch(url, { credentials: 'omit' });
    if (!r.ok) throw new Error(`Could not download ${url} (${r.status}).`);
    files.set(url, new Uint8Array(await r.arrayBuffer()));
  }
  return files.get(url);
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
      await Promise.all(m.urls.map(file));
      self.postMessage({ id: m.id, ok: true, result: true });
    } else {
      throw new Error('unknown request');
    }
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String((err && err.message) || err) });
  }
};
