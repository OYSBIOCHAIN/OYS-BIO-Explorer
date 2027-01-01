// Page side of the miner: runs one Web Worker per thread, gives every worker its own random nonce
// prefix, measures the hash rate and hands found solutions to the page.
import { reactive } from 'vue';
export const cores = () => Math.max(1, Math.min(64, Number(globalThis.navigator && navigator.hardwareConcurrency) || 2));

function randomPrefix() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function createMiner({ onFound, onError }) {
  let workers = [];
  let gen = 0;
  let job = null;
  let samples = []; // [time, hashes]
  let card = null; // the worker of the graphics card, beside the threads
  // Reactive, so the page's figures (rate, expected per day, share) follow it.
  const state = reactive({ running: false, threads: 0, hashes: 0, rate: 0, gpu: false, card: '', cardNote: '' });

  function send(w) {
    w.postMessage({ type: 'job', gen, job: { ...job.base, prefix: randomPrefix() } });
  }

  function onMessage(e) {
    const m = e.data || {};
    if (m.type === 'error') {
      if (onError) onError(new Error(m.message));
      return;
    }
    if (m.type === 'card') { state.card = m.name; return; }
    if (m.type === 'nocard') { state.cardNote = m.message; dropCard(); return; }
    if (m.type !== 'progress') return;
    state.hashes += m.hashes;
    const t = performance.now();
    samples.push([t, m.hashes]);
    while (samples.length && t - samples[0][0] > 5000) samples.shift();
    const span = samples.length > 1 ? Math.max(1000, t - samples[0][0]) : 1000;
    state.rate = (samples.reduce((a, s) => a + s[1], 0) / span) * 1000;
    if (m.found && m.found.length && job && m.gen === gen) for (const f of m.found) onFound({ ...job.meta, ...f });
  }

  function dropCard() { if (card) card.terminate(); card = null; state.card = ''; }
  function setCard() {
    if (!state.gpu || !state.running) { dropCard(); return; }
    if (!card) {
      state.cardNote = '';
      card = new Worker(new URL('./mining-gpu-worker.js', import.meta.url), { type: 'module' });
      card.onmessage = onMessage;
      card.onerror = () => { state.cardNote = 'The graphics card does not start here. The processor goes on.'; dropCard(); };
    }
    send(card);
  }

  function setThreads(n) {
    n = Math.max(1, Math.min(cores(), n | 0));
    while (workers.length > n) workers.pop().terminate();
    while (workers.length < n) {
      const w = new Worker(new URL('./mining-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = onMessage;
      w.onerror = (e) => onError && onError(new Error(e.message || 'A mining thread stopped.'));
      workers.push(w);
      if (job && state.running) send(w);
    }
    state.threads = workers.length;
  }

  return {
    state,
    /** base: { challenge, beneficiary, feeRecipient, feeBps, target }; meta is returned with each solution. */
    start(base, meta, threads) {
      job = { base, meta };
      gen++;
      samples = [];
      state.running = true;
      setThreads(threads);
      for (const w of workers) send(w);
      setCard();
    },
    update(base, meta) {
      if (!state.running) return;
      job = { base, meta };
      gen++;
      for (const w of workers) send(w);
      if (card) send(card);
    },
    /** The graphics card on or off, also while it runs. */
    setGpu(on) { state.gpu = !!on; setCard(); },
    setThreads(n) {
      if (state.running) setThreads(n);
    },
    stop() {
      for (const w of workers) w.terminate();
      workers = [];
      dropCard();
      job = null;
      gen++;
      state.running = false;
      state.threads = 0;
      state.rate = 0;
      samples = [];
    },
  };
}

export function rateText(h) {
  const v = Number(h) || 0;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + ' GH/s';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + ' MH/s';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + ' kH/s';
  return Math.round(v) + ' H/s';
}

export function bigText(n) {
  const v = Number(n) || 0;
  if (v >= 1e12) return (v / 1e12).toFixed(2) + ' T';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + ' G';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + ' M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + ' k';
  return String(Math.round(v));
}
