// OysBio Names: runs a proof of work (the name's or the reservation's) on several Web Workers at once, each on a nonce
// range of its own, stops them all at the first nonce found, and checks that nonce with names.js before it is used.
// Without Web Workers (or when one fails) it falls back to the slower search of names.js on the page itself.
import { powHash, commitPowHash, powOk, minePow, mineCommitPow } from './names.js';

/** The number of threads: one per processor core the browser reports, at most 8, at least 1. */
export function powThreads() {
  const c = Number((globalThis.navigator && globalThis.navigator.hardwareConcurrency) || 1) | 0;
  return Math.max(1, Math.min(8, c));
}

/** True when the nonce meets the job's work (the same hashes the contract and the relay check). */
export function powJobOk(job, nonce) {
  if (job.kind === 'commit') return powOk(commitPowHash(job.commitment, job.owner, job.chainId, job.contract, job.day, nonce), job.bits);
  return powOk(powHash(job.name, job.owner, job.chainId, job.contract, nonce, job.round || 0), job.bits);
}

/**
 * Starts a job: { kind: 'name', name, owner, chainId, contract, round, bits } or { kind: 'commit', commitment, owner,
 * chainId, contract, day, bits }. Returns { promise, stats, cancel() }: the promise gives { nonce (BigInt), tries, ms };
 * stats holds { bits, tries, rate (hashes a second, all threads), threads, done }; onProgress(stats) runs on each report.
 */
export function startPow(job, { onProgress, threads = powThreads() } = {}) {
  const plain = { ...job, chainId: String(job.chainId), round: String(job.round || 0), day: job.day === undefined ? undefined : String(job.day), bits: Number(job.bits) };
  const stats = { bits: plain.bits, tries: 0, rate: 0, threads: 0, done: false };
  const t0 = Date.now();
  let workers = [];
  let ended = false;
  let slow = false;
  let resolveFn;
  let rejectFn;
  const promise = new Promise((ok, no) => { resolveFn = ok; rejectFn = no; });
  const stopAll = () => { for (const w of workers) w.terminate(); workers = []; stats.threads = 0; };
  const finish = (nonce) => {
    if (ended) return;
    ended = true;
    stopAll();
    stats.done = true;
    resolveFn({ nonce, tries: stats.tries, ms: Date.now() - t0 });
    if (onProgress) onProgress(stats);
  };
  const fail = (e) => {
    if (ended) return;
    ended = true;
    stopAll();
    rejectFn(e);
  };
  // the page's own search (names.js), one thread
  const fallback = () => {
    if (ended || slow) return;
    slow = true;
    stopAll();
    stats.threads = 1;
    const prog = (t) => {
      stats.tries = t;
      stats.rate = t / Math.max(0.001, (Date.now() - t0) / 1000);
      if (onProgress) onProgress(stats);
      return !ended;
    };
    const base = { owner: plain.owner, chainId: plain.chainId, contract: plain.contract, onProgress: prog };
    // started a turn later: onProgress never runs before startPow has returned
    const p = new Promise((ok) => setTimeout(ok, 0)).then(() => (plain.kind === 'commit'
      ? mineCommitPow({ ...base, commitment: plain.commitment, bits: plain.bits, day: Number(plain.day) }).then((r) => BigInt(r.workNonce))
      : minePow({ ...base, name: plain.name, difficulty: plain.bits, round: BigInt(plain.round) }).then((r) => r.powNonce)));
    p.then(finish, fail);
  };
  // each thread's own rate from its last slice (hashes over its own time); the rate is their sum
  const rates = [];
  const onMessage = (i) => (e) => {
    const m = e.data || {};
    if (ended || slow) return;
    if (m.type === 'progress') {
      stats.tries += m.hashes;
      if (m.ms > 0) rates[i] = (m.hashes / m.ms) * 1000;
      stats.rate = rates.reduce((x, r) => x + (r || 0), 0);
      if (onProgress) onProgress(stats);
    } else if (m.type === 'found') {
      const nonce = BigInt(m.nonce);
      if (powJobOk(plain, nonce)) finish(nonce);
      else fallback();
    } else if (m.type === 'error') {
      fallback();
    }
  };
  if (!(plain.bits > 0)) {
    setTimeout(() => finish(0n), 0);
  } else if (typeof Worker === 'undefined') {
    fallback();
  } else {
    try {
      for (let i = 0; i < threads; i++) {
        const w = new Worker(new URL('./names-pow-worker.js', import.meta.url), { type: 'module' });
        w.onmessage = onMessage(i);
        w.onerror = () => fallback();
        workers.push(w);
        w.postMessage({ type: 'job', gen: 1, job: plain, start: (BigInt(i) << 40n).toString() });
      }
      stats.threads = workers.length;
    } catch {
      fallback();
    }
  }
  return {
    promise,
    stats,
    cancel() { fail(new Error('stopped')); },
  };
}

/** Seconds a job of `bits` takes on average at `rate` hashes a second (0 while the rate is not known). */
export function powSeconds(bits, rate) {
  return rate > 0 ? 2 ** Number(bits) / rate : 0;
}
