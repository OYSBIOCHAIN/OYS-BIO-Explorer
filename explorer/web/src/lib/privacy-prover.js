// Page side of the proof worker (privacy-worker.js).
// The circuit files are checked against the SHA-256 values fixed in this script when it is built (privacy-pins.js), here for the list on
// the site and in the worker for the downloaded bytes (continuous audit 25 Dec 2026, J1; the same check as OYS-932 for version 2).
import { KINDS, PARTS, pinned } from './privacy-pins.js';
let worker = null;
let seq = 0;
const waiting = new Map();
let manifest = null;

function get() {
  if (worker) return worker;
  worker = new Worker(new URL('./privacy-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data || {};
    const w = waiting.get(m.id);
    if (!w) return;
    if (m.progress) return w.onProgress && w.onProgress(m.progress);
    waiting.delete(m.id);
    if (m.ok) w.resolve(m.result);
    else w.reject(new Error(m.error || 'The proof could not be made.'));
  };
  worker.onerror = (e) => {
    const err = new Error(`The proof worker stopped${e && e.message ? `: ${e.message}` : '.'}`);
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    worker = null;
  };
  return worker;
}

function ask(message, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject, onProgress });
    get().postMessage({ id, ...message });
  });
}

export async function circuits() {
  if (!manifest) {
    const r = await fetch('/privacy-circuits.json', { credentials: 'omit', cache: 'no-store' });
    if (!r.ok) throw new Error('The circuit files are not installed on this explorer.');
    const m = await r.json().catch(() => null);
    const good = (f) => !!f && typeof f === 'object' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(f?.file) && Number.isSafeInteger(f.bytes) && f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256);
    if (!KINDS.every((k) => PARTS.every((p) => good(m?.circuits?.[k]?.[p])))) throw new Error('The list of the circuit files on this site cannot be read. Nothing was proven.');
    // J1 (25 Dec 2026), as OYS-932: the list must name exactly the files whose SHA-256 is fixed in this page's script (privacy-pins.js)
    if (!KINDS.every((k) => PARTS.every((p) => pinned(k, p, m.circuits[k][p])))) throw new Error('The circuit files on this site are not the ones this page expects. Nothing was proven.');
    manifest = m;
  }
  return manifest;
}
const at = (f) => ({ url: new URL('/vendor/privacy/' + f.file, location.origin).href, bytes: f.bytes, sha256: f.sha256 });
const circuit = async (kind) => {
  if (!KINDS.includes(kind)) throw new Error('unknown circuit');
  return (await circuits()).circuits[kind];
};

export async function prove(kind, input, onProgress) {
  const c = await circuit(kind);
  return ask({ op: 'prove', input, wasm: at(c.wasm), zkey: at(c.zkey) }, onProgress);
}

export async function verify(kind, { proof, publicSignals }) {
  const c = await circuit(kind);
  return ask({ op: 'verify', vkey: at(c.vkey), proof, publicSignals });
}

export async function warm(kind) {
  const c = await circuit(kind);
  return ask({ op: 'warm', files: [at(c.wasm), at(c.zkey)] });
}
