'use strict';
// Fixed-window rate limits per client key. The map of counters has a hard size: when it is full, windows that are over are
// dropped first, then the least recently used counters. A client that rotates many IPv6 /64 blocks therefore only pushes out its
// own oldest counters (each hit moves a counter to the end of the map), and memory stays bounded between the periodic sweeps.

function createRateLimiter({ httpError, maxKeys = 50000, now = () => Date.now() } = {}) {
  const hits = new Map();
  let swept = 0;
  const cap = Math.max(1, Math.floor(Number(maxKeys) || 50000));

  function sweep() {
    const s = now() / 1000;
    for (const [k, h] of hits) if (Math.floor(s / h.w) !== h.t) hits.delete(k);
  }

  function makeRoom() {
    if (hits.size < cap) return;
    if (now() - swept >= 1000) { swept = now(); sweep(); } // a full table is looked through at most once a second
    // still full: drop the least recently used counters (Map keeps insertion order; hits re-insert)
    for (const k of hits.keys()) {
      if (hits.size < cap) break;
      hits.delete(k);
    }
  }

  // key: bucket + '|' + client key; max per window of windowSec seconds
  function hit(key, max, windowSec) {
    const t = Math.floor(now() / 1000 / windowSec);
    const h = hits.get(key);
    if (!h || h.t !== t) {
      if (h) hits.delete(key);
      else makeRoom();
      hits.set(key, { t, n: 1, w: windowSec });
      return;
    }
    hits.delete(key); // move to the end: most recently used
    hits.set(key, h);
    if (++h.n > max) throw httpError(429, 'Too many requests. Wait a minute and try again.');
  }

  return { hit, sweep, size: () => hits.size, cap };
}

// How many bytes one client may have stored in a day (a fixed window). take() counts them or refuses with 429.
function createByteBudget({ httpError, maxBytes, message, maxKeys = 20000, now = () => Date.now() }) {
  const used = new Map();
  return {
    take(key, bytes) {
      const day = Math.floor(now() / 86400e3), h = used.get(key);
      const n = (h && h.day === day ? h.n : 0) + bytes;
      if (n > maxBytes) throw httpError(429, message);
      used.delete(key);
      used.set(key, { day, n });
      if (used.size > maxKeys) used.delete(used.keys().next().value);
    },
  };
}

module.exports = { createRateLimiter, createByteBudget };
