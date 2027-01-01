'use strict';
// Cloudflare Turnstile, the part on our side: is a token good, was it made for this purpose and on one of our hosts. Anything
// unclear counts as "no". Without both keys the check is not ready, and nobody can join.
const crypto = require('node:crypto');

function createTurnstile({ siteKey = '', secret = '', hosts = [], action, fetchImpl = fetch, now = () => Date.now(), url = 'https://challenges.cloudflare.com/turnstile/v0/siteverify', maxAgeMs = 5 * 60_000 }) {
  const seen = new Map(); // used tokens as sha256, until they are too old anyway
  async function ask(token) {
    const body = JSON.stringify({ secret, response: token, idempotency_key: crypto.randomUUID() }); // the same key for a repeated question
    for (let n = 1; n <= 2; n++) {
      try {
        const r = await fetchImpl(url, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(6000) });
        if (r.status >= 500 || r.status === 429) continue;
        const a = await r.json();
        if (a && typeof a.success === 'boolean') return a;
      } catch { /* asked once more, then "down" */ }
    }
    return null;
  }
  return {
    siteKey, ready: () => !!(siteKey && secret && hosts.length),
    // null: good. 'again': the visitor needs a new token. 'down': the trouble is not theirs
    async verify(token) {
      const t = now();
      for (const [k, at] of seen) { if (t - at < 2 * maxAgeMs) break; seen.delete(k); }
      if (typeof token !== 'string' || !/^[\w.-]{10,2048}$/.test(token)) return 'again';
      const mark = crypto.createHash('sha256').update(token).digest('hex');
      if (seen.has(mark)) return 'again';
      seen.set(mark, t);
      const a = await ask(token);
      if (!a) return 'down';
      if (!a.success) return (a['error-codes'] || []).some((e) => ['missing-input-secret', 'invalid-input-secret', 'bad-request', 'internal-error'].includes(e)) ? 'down' : 'again';
      const age = t - Date.parse(a.challenge_ts);
      return hosts.includes(a.hostname) && a.action === action && age > -60_000 && age < maxAgeMs ? null : 'again';
    },
  };
}
module.exports = { createTurnstile };
