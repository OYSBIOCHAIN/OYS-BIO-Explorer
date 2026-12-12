'use strict';
// A budget per explorer process for the requests that carry OysBio's NEAR Intents 1Click partner key (OYS-313,
// 12 December 2026). The per-IP limits stay; this caps what all callers together can spend of the key in one minute, so
// many addresses cannot use it up. Estimates (dry quotes anyone can ask for without signing in) have their own, smaller
// share, so a flood of them never takes the room of real quotes and status checks of people who are paying.
//   INTENTS_NEAR_KEY_ESTIMATES_PER_MIN   dry quotes, all callers together (default 60)
//   INTENTS_NEAR_KEY_CALLS_PER_MIN       every request with the key (default 300)
const WINDOW_MS = 60_000;

function limitFrom(env, name, fallback) {
  const v = Number(env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

function createKeyBudget({ env = process.env, now = () => Date.now() } = {}) {
  const limits = { estimate: limitFrom(env, 'INTENTS_NEAR_KEY_ESTIMATES_PER_MIN', 60), all: limitFrom(env, 'INTENTS_NEAR_KEY_CALLS_PER_MIN', 300) };
  const used = { estimate: [], all: [] };
  const trim = (list, t) => { while (list.length && t - list[0] >= WINDOW_MS) list.shift(); };
  return {
    limits,
    /** true and counted when a request of this kind ('estimate', 'quote' or 'status') may use the key now */
    take(kind) {
      const t = now();
      trim(used.all, t);
      trim(used.estimate, t);
      if (used.all.length >= limits.all) return false;
      if (kind === 'estimate' && used.estimate.length >= limits.estimate) return false;
      used.all.push(t);
      if (kind === 'estimate') used.estimate.push(t);
      return true;
    },
  };
}

// one budget per process, shared by the bridge page (xchain.js) and the private payments router (intents-remote.js)
let shared = null;
const sharedKeyBudget = () => (shared = shared || createKeyBudget());

module.exports = { createKeyBudget, sharedKeyBudget };
