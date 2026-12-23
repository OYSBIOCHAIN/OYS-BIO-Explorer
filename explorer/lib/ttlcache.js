'use strict';
// A small in-memory cache with a time to live and a cap on its entries: the oldest entry goes first when the cap is
// reached (continuous audit 22 Dec 2026, F1/F2: Safe answers and address CSV files are kept a few seconds). With lru, an
// entry that is read moves to the back, so the least recently used goes first (names lookups, NAMES-08).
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

module.exports = { createTtlCache };
