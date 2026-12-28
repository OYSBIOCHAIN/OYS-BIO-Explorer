// The page side of the proof worker of private transactions version 2 (shielded-worker.js). The circuit files are named in
// /shielded-circuits.json on this site: { circuits: { S: { wasm, zkey }, L: { wasm, zkey } } }, each { file, bytes, sha256 } (other fields are
// not read), the files themselves under /vendor/shielded/. A file there is kept by browsers for a year, so a new one needs a new name:
// S.<the first 16 letters of its SHA-256>.zkey, as scripts/setup.mjs export names it.
// The list must match the SHA-256 values built into this script (shielded-pins.js, OYS-932); the worker checks the bytes against them too.
import { pinned } from './shielded-pins.js';
import { SHIELDED_NEXT, setOf } from './shielded-pins.js';

let worker = null, seq = 0, manifest = null;
const waiting = new Map();

function get() {
  if (worker) return worker;
  worker = new Worker(new URL('./shielded-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data || {}, w = waiting.get(m.id);
    if (!w) return;
    if (m.progress) return w.onProgress(m);
    waiting.delete(m.id);
    if (m.ok) w.resolve(m.result); else w.reject(new Error(m.error || 'The proof could not be made.'));
  };
  worker.onerror = (e) => {
    const err = new Error(`The proof could not be made${e && e.message ? `: ${e.message}` : '.'}`);
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    worker = null;
  };
  return worker;
}

export async function circuits() {
  if (!manifest) {
    const r = await fetch(new URL('/shielded-circuits.json', location.origin), { credentials: 'omit', cache: 'no-store' });
    if (!r.ok) throw new Error('The circuit files are not on this site yet.');
    const m = await r.json().catch(() => null);
    // an entry that is missing or not an object is refused with the message below, not a TypeError (audit 25 Dec 2026)
    const good = (f) => !!f && typeof f === 'object' && typeof f.file === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(f.file) && Number.isSafeInteger(f.bytes) && f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256);
    if (!['S', 'L'].every((s) => good(m?.circuits?.[s]?.wasm) && good(m.circuits[s].zkey))) throw new Error('The list of the circuit files on this site cannot be read. Nothing was proven.');
    // OYS-932: the list must name exactly the files whose SHA-256 is fixed in this page's script (shielded-pins.js)
    if (!['S', 'L'].every((s) => pinned(s, 'wasm', m.circuits[s].wasm) && pinned(s, 'zkey', m.circuits[s].zkey))) throw new Error('The circuit files on this site are not the ones this page expects. Nothing was proven.');
    manifest = m;
  }
  return manifest;
}
const at = (f) => ({ url: new URL(`/vendor/shielded/${f.file}`, location.origin).href, bytes: f.bytes, sha256: f.sha256 });

// told: the hash of the verification key that the service checks this shape with (/info circuits). input: of buildOrder. onProgress({ progress: 'download', name, got, total } | { progress: 'prove' }). Returns { proof, ms }.
export async function prove(shape, input, onProgress = () => {}, told = null) {
  const set = setOf(shape, told);
  if (!set) throw new Error('The service uses newer proving keys than this page. Load the page again. Nothing was sent.');
  const c = set === 'next' ? SHIELDED_NEXT[shape] : (await circuits()).circuits[shape];
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject, onProgress });
    get().postMessage({ id, op: 'prove', input, wasm: at(c.wasm), zkey: at(c.zkey) });
  });
}
// the worker holds the spending key of the last order and the circuit files; it goes when the page is left
export function stop() { if (worker) { worker.terminate(); worker = null; } for (const w of waiting.values()) w.reject(new Error('stopped')); waiting.clear(); }
