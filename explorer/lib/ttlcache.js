'use strict';
// A small in-memory cache with a time to live and a cap on its entries: the oldest entry goes first when the cap is reached. With
// lru, an entry that is read moves to the back, so the least recently used goes first.
function createTtlCache({ ttlMs, max, now = Date.now, lru = false }) {
  const m = new Map(); // key -> { at, value }
  function get(key) {
    const e = m.get(key);
    if (!e) return undefined;
    if (now() - e.at >= ttlMs) { m.delete(key); return undefined; }
    if (lru) { m.delete(key); m.set(key, e); }
    return e.value;
  }
  function set(key, value) {
    m.delete(key);
    m.set(key, { at: now(), value });
    while (m.size > max) m.delete(m.keys().next().value);
    return value;
  }
  return { get, set, delete: (key) => m.delete(key), clear: () => m.clear(), get size() { return m.size; } };
}

// Answers of long reads on the thread that serves visitors: keep(key, read) gives the kept answer for `ttlMs`, and for at least
// twenty times as long as it took to read, so one kind of read never takes more than a twentieth of the thread for one key.
function createCostCache({ ttlMs, max, now = Date.now }) {
  const m = new Map(); // key -> { until, value }
  function keep(key, read) {
    const e = m.get(key), t = now();
    if (e && t < e.until) return e.value;
    const value = read(), end = now();
    m.delete(key);
    m.set(key, { until: end + Math.max(ttlMs, 20 * (end - t)), value });
    while (m.size > max) m.delete(m.keys().next().value);
    return value;
  }
  return { keep, clear: () => m.clear(), get size() { return m.size; } };
}

module.exports = { createTtlCache, createCostCache };
