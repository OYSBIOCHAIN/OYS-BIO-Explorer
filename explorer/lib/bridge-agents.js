'use strict';
// Audit continuous-20261225 AG-7 (26 Dec 2026): the bridge health (lib/bridge.js) only turned "slow" once a transfer had
// waited ten minutes, so a stopped relayer or a validator that stopped signing went unseen while nobody bridged. The
// explorer on the server that runs the bridge agents now reads their own metrics (local addresses only) every 20 seconds:
//   up        the agent answers (1) or not (0)
//   signLag   a validator: messages it has seen on its chain and not signed yet (observed minus processed checkpoint)
//   relayLag  the relayer: for the origin furthest behind, the newest tree index minus the lowest checkpoint index it has
//             read from a validator (a validator that has not signed what the relayer must deliver)
// Configured by BRIDGE_AGENT_METRICS: "name=http://127.0.0.1:<port>/metrics,..." (nothing else is accepted). Pure
// functions; explorer/test/continuous-20261226-ag.test.mjs tests them.

const URL_OK = /^http:\/\/127\.0\.0\.1:\d{2,5}\/metrics$/;
const NAME_OK = /^[a-z0-9][a-z0-9-]{0,39}$/;

function agentList(raw) {
  const out = [];
  const seen = new Set();
  for (const part of String(raw || '').split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    const url = part.slice(i + 1).trim();
    if (!NAME_OK.test(name) || !URL_OK.test(url) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, url });
  }
  return out;
}

// One sample line of the Prometheus text format: name, labels, value (null for anything else).
function sample(line) {
  const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(-?[0-9.eE+-]+|NaN|\+Inf|-Inf)(\s+\d+)?$/.exec(line.trim());
  if (!m) return null;
  const labels = {};
  for (const lm of String(m[3] || '').matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) labels[lm[1]] = lm[2];
  const value = Number(m[4]);
  return Number.isFinite(value) ? { name: m[1], labels, value } : null;
}

function agentFigures(text) {
  const observed = {};
  const processed = {};
  const tree = {};
  const seenByRelayer = {};
  for (const line of String(text || '').split('\n')) {
    if (!line || line[0] === '#') continue;
    const s = sample(line);
    if (!s) continue;
    if (s.name === 'hyperlane_latest_checkpoint' && s.labels.chain) {
      if (s.labels.phase === 'validator_observed') observed[s.labels.chain] = s.value;
      else if (s.labels.phase === 'validator_processed') processed[s.labels.chain] = s.value;
    } else if (s.name === 'hyperlane_latest_tree_insertion_index' && s.labels.origin) {
      tree[s.labels.origin] = s.value;
    } else if (s.name === 'hyperlane_observed_validator_latest_index' && s.labels.origin) {
      const o = s.labels.origin;
      seenByRelayer[o] = seenByRelayer[o] == null ? s.value : Math.min(seenByRelayer[o], s.value);
    }
  }
  let signLag = null;
  for (const chain of Object.keys(observed)) {
    if (processed[chain] == null) continue;
    const lag = Math.max(0, observed[chain] - processed[chain]);
    signLag = signLag == null ? lag : Math.max(signLag, lag);
  }
  let relayLag = null;
  for (const origin of Object.keys(tree)) {
    if (seenByRelayer[origin] == null) continue;
    const lag = Math.max(0, tree[origin] - seenByRelayer[origin]);
    relayLag = relayLag == null ? lag : Math.max(relayLag, lag);
  }
  return { signLag, relayLag };
}

module.exports = { agentList, agentFigures };
