// Runs the faucet's proof of work (scrypt, see faucet-pow-worker.js) on several Web Workers and gives { alg, ts, nonce }.
// faucet.oys.bio has the same function in website/devsite/assets/faucet.js.
export const powThreads = () => Math.max(1, Math.min(4, Math.ceil((Number(navigator.hardwareConcurrency) || 2) / 2)));

/** pow: the `pow` of GET /faucet; ts: the server's clock now; onProgress({ tries, expected, rate }) on each report. */
export function solveFaucetPow({ pow, address, ts, makeWorker, onProgress, threads = powThreads() }) {
  const head = `oysbio-faucet:${pow.chainId}:${address.toLowerCase()}:${ts}:`;
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const list = [];
    let tries = 0;
    const stop = () => { for (const w of list) w.terminate(); };
    const late = setTimeout(() => { stop(); reject(new Error('This took too long on your device. Try again later or on a faster device.')); }, (pow.windowSeconds - 30) * 1000);
    const end = (fn, v) => { clearTimeout(late); stop(); fn(v); };
    for (let i = 0; i < threads; i++) {
      const w = makeWorker();
      list.push(w);
      w.onerror = () => end(reject, new Error('The proof of work could not run in this browser. Reload the page and try again.'));
      w.onmessage = ({ data }) => {
        if (data.nonce !== undefined) return end(resolve, { alg: 'scrypt', ts, nonce: data.nonce });
        tries += data.tries;
        if (onProgress) onProgress({ tries, expected: 2 ** pow.bits, rate: tries / Math.max(0.001, (Date.now() - t0) / 1000) });
      };
      w.postMessage({ head, salt: pow.salt, N: pow.N, r: pow.r, p: pow.p, bits: pow.bits, start: i, step: threads });
    }
  });
}
