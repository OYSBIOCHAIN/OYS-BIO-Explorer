'use strict';
// The calls inside a transaction (debug_traceTransaction with the callTracer), read from the node over its socket, for the index and
// for the transaction page. What a trace holds is up to whoever sent the transaction: a contract that calls an address a few thousand
// times with a long input makes an answer of hundreds of megabytes for 0.0004 OYS. Such an answer is dropped while it comes in, and a
// transaction whose trace ends the connection again and again is left without its internal transfers: it must not stop the index.
const net = require('node:net');
const { flattenCalls } = require('./decode.js');

const MAX_ANSWER = 48 * 1024 * 1024; // characters; 30,000,000 gas of calls without a long input stay below it
const TIMEOUT_MS = 20_000;
const LOST_MAX = 3; // traces of one transaction that got no answer although the way to the node was open
const HARD_TIMES = 3; // transactions given up in HARD_MS; from then on one lost trace is enough
const HARD_MS = 10 * 60_000;
const VIEWS = 4;
const KEPT = 300;
// The trace door is busy or away: asked again, and the batch is indexed again, never stored without its internal transfers.
const TRANSIENT = /busy|IPC closed|IPC timeout|ECONNREFUSED|ECONNRESET|EPIPE|ENOENT/i;

function createTraces({ path, meta, setMeta, log, maxAnswer = MAX_ANSWER, timeoutMs = TIMEOUT_MS, pauseMs = 1000, now = Date.now }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let conn = null;
  let connecting = null;
  let lastId = 0;

  function connect() {
    return new Promise((resolve, reject) => {
      const sock = net.connect(path);
      const state = { sock, pending: new Map(), parts: [], size: 0, skip: false };
      const failAll = (why) => {
        // lost: the question was on its way when the connection ended
        for (const p of state.pending.values()) p.reject(Object.assign(new Error(why), { lost: true }));
        state.pending.clear();
        state.parts = [];
        if (conn === state) conn = null;
      };
      const answer = (id) => { const p = state.pending.get(id); state.pending.delete(id); return p; };
      const line = (text) => {
        if (!text.trim()) return;
        let msg;
        try { msg = JSON.parse(text); } catch { return; }
        const p = answer(msg.id);
        if (!p) return;
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      };
      sock.setEncoding('utf8');
      sock.once('connect', () => { conn = state; resolve(state); });
      sock.on('error', (e) => { reject(e); failAll(e.message); });
      sock.on('close', () => { reject(new Error('IPC closed')); failAll('IPC closed'); });
      sock.on('data', (chunk) => {
        let at = 0;
        while (at < chunk.length) {
          const i = chunk.indexOf('\n', at);
          const part = chunk.slice(at, i < 0 ? chunk.length : i);
          at = i < 0 ? chunk.length : i + 1;
          if (!state.skip) {
            state.parts.push(part);
            state.size += part.length;
            if (state.size > maxAnswer) {
              const m = /"id":(\d+)/.exec(state.parts.join('').slice(0, 200));
              const p = m && answer(Number(m[1]));
              if (p) p.reject(Object.assign(new Error('the answer of the node is too large'), { tooLarge: true }));
              state.parts = [];
              state.skip = true;
            }
          }
          if (i < 0) break;
          const text = state.parts.join('');
          const whole = !state.skip;
          state.parts = [];
          state.size = 0;
          state.skip = false;
          if (whole) line(text);
        }
      });
    });
  }

  async function call(method, params) {
    const c = conn || (await (connecting = connecting || connect().finally(() => { connecting = null; })));
    const id = ++lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        c.pending.delete(id);
        reject(Object.assign(new Error('IPC timeout'), { lost: true }));
      }, timeoutMs);
      c.pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      c.sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  const version = () => call('web3_clientVersion', []);
  const trace = (hash) => call('debug_traceTransaction', [hash, { tracer: 'callTracer' }]);

  const lost = new Map(); // hash -> traces that got no answer
  function countLost(hash) {
    const n = (lost.get(hash) || 0) + 1;
    lost.delete(hash);
    lost.set(hash, n);
    if (lost.size > 1000) lost.delete(lost.keys().next().value);
    return n;
  }
  const given = []; // when transactions were given up
  const left = (hash) => meta('untraced:' + hash) != null;
  function giveUp(hash, why) {
    setMeta('untraced:' + hash, '1');
    lost.delete(hash);
    given.push(now());
    log(`Trace of ${hash} given up (${why}); it is stored without its internal transfers`);
    return null;
  }
  const lostMax = () => {
    while (given.length && given[0] < now() - HARD_MS) given.shift();
    return given.length >= HARD_TIMES ? 1 : LOST_MAX;
  };

  // for the index: the trace, or null when the node cannot give it. Throws while the node is away.
  async function forIndex(hash) {
    if (left(hash)) return null;
    for (let i = 0; ; i++) {
      let asked = false;
      try {
        // after a lost trace the way to the node is tried first: a node or a door that is away says nothing about the transaction
        if (lost.has(hash)) await version();
        asked = true;
        const t = await trace(hash);
        lost.delete(hash);
        return t;
      } catch (e) {
        if (e.tooLarge) return giveUp(hash, e.message);
        if (asked && e.lost && countLost(hash) >= lostMax()) return giveUp(hash, e.message);
        if (!TRANSIENT.test(e.message)) {
          log(`Trace failed for ${hash}: ${e.message}`);
          return null;
        }
        if (i >= 3) throw new Error(`the trace of ${hash} cannot be read now (${e.message}); this batch is indexed again`);
        await sleep(pauseMs * (i + 1));
      }
    }
  }

  // For a transaction page that the index has no internal transfers of: at most 4 at a time, the rest of the page comes without
  // them, and the last 300 are kept (a page view must not crowd out the index). One that got no answer is not asked again.
  const views = { busy: 0, kept: new Map() };
  async function forView(hash, blockHash) {
    const key = `${hash}:${blockHash}`;
    const hit = views.kept.get(key);
    if (hit) return hit;
    if (views.busy >= VIEWS || lost.has(hash) || left(hash)) return [];
    views.busy++;
    try {
      const calls = flattenCalls(await trace(hash));
      views.kept.set(key, calls);
      if (views.kept.size > KEPT) views.kept.delete(views.kept.keys().next().value);
      return calls;
    } catch (e) {
      if (e.lost || e.tooLarge) countLost(hash);
      return [];
    } finally {
      views.busy--;
    }
  }

  return { version, forIndex, forView, close: () => { if (conn) conn.sock.destroy(); } };
}

module.exports = { createTraces, MAX_ANSWER, LOST_MAX };
