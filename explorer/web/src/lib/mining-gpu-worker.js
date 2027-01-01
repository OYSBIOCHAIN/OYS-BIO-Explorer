// The graphics card as one more worker of the miner: the same messages as mining-worker.js.
import { createGpuSearch } from './mining-gpu.js';

let gen = 0, job = null, search = null, running = false;
const rest = (ms) => new Promise((r) => setTimeout(r, ms));
async function loop() {
  running = true;
  try {
    search ||= await createGpuSearch(navigator.gpu);
    if (!search) throw new Error('This browser offers no graphics card to this page. The processor goes on.');
    self.postMessage({ type: 'card', name: search.name });
    let mine = -1;
    while (job) {
      if (mine !== gen) { mine = gen; search.setJob(job); }
      const r = await search.run(); if (search.lost) throw new Error('The graphics card stopped. Start the miner again.');
      self.postMessage({ type: 'progress', gen: mine, hashes: r.hashes, found: r.found });
      if (r.found.length) await rest(1000); // one after the other to the relayer
    }
  } catch (e) { job = null; self.postMessage({ type: 'nocard', message: e.message }); }
  running = false;
}
self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === 'job') { job = m.job; gen = m.gen; if (!running) loop(); } else if (m.type === 'stop') job = null;
};
