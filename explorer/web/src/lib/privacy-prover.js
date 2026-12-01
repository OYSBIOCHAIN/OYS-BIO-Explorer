// Page side of the proof worker (privacy-worker.js).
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
    manifest = await r.json();
  }
  return manifest;
}
const url = (f) => new URL('/vendor/privacy/' + f.file, location.origin).href;

export async function prove(kind, input, onProgress) {
  const c = (await circuits()).circuits[kind];
  return ask({ op: 'prove', input, wasm: url(c.wasm), zkey: url(c.zkey) }, onProgress);
}

export async function verify(kind, { proof, publicSignals }) {
  const c = (await circuits()).circuits[kind];
  return ask({ op: 'verify', vkey: url(c.vkey), proof, publicSignals });
}

export async function warm(kind) {
  const c = (await circuits()).circuits[kind];
  return ask({ op: 'warm', urls: [url(c.wasm), url(c.zkey)] });
}
