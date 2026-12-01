// One mining thread. The page sends a job (challenge, address, relayer, fee, target and a random
// nonce prefix of its own); the worker hashes in slices of about a quarter of a second and reports
// how many hashes it did and any solutions it found, so the page can show the hash rate live.
import { createSearch } from './mining-core.js';

let search = null;
let gen = 0;
let running = false;

function slice() {
  if (!search) {
    running = false;
    return;
  }
  const mine = gen;
  const t0 = performance.now();
  let hashes = 0;
  const found = [];
  while (performance.now() - t0 < 250) {
    for (const f of search.run(1024)) found.push(f);
    hashes += 1024;
  }
  self.postMessage({ type: 'progress', gen: mine, hashes, ms: performance.now() - t0, found });
  setTimeout(slice, 0);
}

self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === 'job') {
    try {
      search = createSearch(m.job);
      gen = m.gen;
    } catch (err) {
      search = null;
      self.postMessage({ type: 'error', message: err.message });
      return;
    }
    if (!running) {
      running = true;
      slice();
    }
  } else if (m.type === 'stop') {
    search = null;
  }
};
