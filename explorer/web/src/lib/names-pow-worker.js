// One Names proof-of-work thread. The page sends a job ({ kind: 'name' | 'commit', ..., bits }) and a start nonce of
// its own (each thread a range of its own); the thread hashes in slices of about a fifth of a second, reports how many
// hashes it did, and sends the nonce it finds. The page checks every nonce with names.js before it uses it.
import { createJobSearch } from './names-pow-core.js';

let search = null;
let gen = 0;

function slice() {
  if (!search) return;
  const mine = gen;
  const t0 = performance.now();
  const before = search.tries;
  let hit = null;
  while (hit === null && performance.now() - t0 < 200) hit = search.next(4096);
  if (mine !== gen || !search) return;
  self.postMessage({ type: 'progress', gen: mine, hashes: search.tries - before, ms: performance.now() - t0 });
  if (hit !== null) {
    search = null;
    self.postMessage({ type: 'found', gen: mine, nonce: hit.toString() });
    return;
  }
  setTimeout(slice, 0);
}

self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === 'job') {
    try {
      search = createJobSearch(m.job, BigInt(m.start || 0));
      gen = m.gen;
    } catch (err) {
      search = null;
      self.postMessage({ type: 'error', gen: m.gen, message: err.message });
      return;
    }
    setTimeout(slice, 0);
  } else if (m.type === 'stop') {
    search = null;
    gen++;
  }
};
