'use strict';
// A budget per explorer process for the requests that carry OysBio's Intents 1Click partner key (OYS-313,
// 12 December 2026). The per-IP limits stay; this caps what all callers together can spend of the key in one minute, so
// many addresses cannot use it up. Estimates (dry quotes anyone can ask for without signing in) have their own, smaller
// share, so a flood of them never takes the room of real quotes and status checks of people who are paying. Status checks have
// one too, and those for a deposit address this server has not quoted a small one (audit of 21 December 2026).
//   INTENTS_NEAR_KEY_ESTIMATES_PER_MIN   dry quotes, all callers together (default 60)
//   INTENTS_NEAR_KEY_CALLS_PER_MIN       every request with the key (default 300); of these 60% for status, 12% for 'lookup'
const WINDOW_MS = 60_000;

function limitFrom(env, name, fallback) {
  const v = Number(env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

function createKeyBudget({ env = process.env, now = () => Date.now() } = {}) {
  const limits = { estimate: limitFrom(env, 'INTENTS_NEAR_KEY_ESTIMATES_PER_MIN', 60), all: limitFrom(env, 'INTENTS_NEAR_KEY_CALLS_PER_MIN', 300) };
  limits.status = Math.max(1, Math.floor(limits.all * 0.6));
  limits.lookup = Math.max(1, Math.floor(limits.all * 0.12));
  const used = { estimate: [], status: [], lookup: [], all: [] };
  const trim = (list, t) => { while (list.length && t - list[0] >= WINDOW_MS) list.shift(); };
  return {
    limits,
    /** true and counted when a request of this kind ('estimate', 'quote', 'status', or 'lookup': the status of an address we did not quote) may use the key now */
    take(kind) {
      const t = now();
      for (const list of Object.values(used)) trim(list, t);
      if (used.all.length >= limits.all) return false;
      const own = kind !== 'all' && used[kind];
      if (own && own.length >= limits[kind]) return false;
      used.all.push(t);
      if (own) own.push(t);
      return true;
    },
  };
}

// one budget per process, shared by the bridge page (xchain.js) and the private payments router (intents-remote.js)
let shared = null;
const sharedKeyBudget = () => (shared = shared || createKeyBudget());

module.exports = { createKeyBudget, sharedKeyBudget };
