'use strict';
// Guard for /api/call, the eth_call the explorer runs for anyone (Read contract, DEX quotes, multisig simulation) on
// its own node, outside the RPC gateway's credits (audit 3 Dec 2026, OYS-245). The count limit alone (240 calls a
// minute per client) still let one client keep the node busy with heavy calls of up to 30M gas each. Here:
//   - each client runs at most `perClient` calls at once; more wait in its own line (at most `clientWaiting`),
//     so a contract page that reads 30 view functions at once still gets all 30 answers, a few at a time;
//   - each client gets `msPerMinute` of node time a minute (wall time of its calls); a client past it gets 429
//     until the next minute;
//   - the whole explorer runs at most `total` calls at once; more wait (at most `totalWaiting`, for `waitMs`);
//   - all clients' lines together hold at most `clientsWaiting` calls, so many addresses (an IPv6 range has plenty)
//     cannot pile up memory; above it 503.
// A client is the key the caller passes (the IP, an IPv6 /64 counted as one, as the other limits of the explorer).
// Ordinary use stays far below every limit: a view call takes a few milliseconds.

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function createGate(max, maxWaiting, waitMs, busyMessage) {
  let running = 0;
  const line = [];
  return {
    get running() { return running; },
    get waiting() { return line.length; },
    idle: () => running === 0 && line.length === 0,
    enter() {
      if (running < max) {
        running++;
        return Promise.resolve();
      }
      if (line.length >= maxWaiting) return Promise.reject(httpError(503, busyMessage));
      return new Promise((resolve, reject) => {
        const w = { resolve, timer: null };
        w.timer = setTimeout(() => {
          const i = line.indexOf(w);
          if (i >= 0) line.splice(i, 1);
          reject(httpError(503, busyMessage));
        }, waitMs);
        line.push(w);
      });
    },
    // the slot passes straight to the next one in line; running drops only when nobody waits
    leave() {
      const w = line.shift();
      if (w) {
        clearTimeout(w.timer);
        w.resolve();
      } else running--;
    },
  };
}

function createCallGuard({
  perClient = 4, clientWaiting = 100, total = 16, totalWaiting = 200, waitMs = 15000, clientsWaiting = 2000,
  msPerMinute = 15000, now = Date.now,
} = {}) {
  const busy = 'Contract calls are busy. Try again in a few seconds.';
  const all = createGate(total, totalWaiting, waitMs, busy);
  const clients = new Map(); // key -> gate
  const spent = new Map(); // key -> { minute, ms }
  let inClientLines = 0; // calls waiting in the clients' own lines
  const minute = () => Math.floor(now() / 60000);
  const used = (key) => {
    const s = spent.get(key);
    return s && s.minute === minute() ? s.ms : 0;
  };
  const charge = (key, ms) => {
    const m = minute();
    const s = spent.get(key);
    if (!s || s.minute !== m) spent.set(key, { minute: m, ms });
    else s.ms += ms;
  };
  const prune = setInterval(() => {
    const m = minute();
    for (const [k, s] of spent) if (s.minute !== m) spent.delete(k);
  }, 120000);
  if (prune.unref) prune.unref();

  async function run(key, fn) {
    if (used(key) >= msPerMinute) throw httpError(429, 'Too many heavy contract calls from this address. Wait a minute and try again.');
    let gate = clients.get(key);
    if (!gate) {
      gate = createGate(perClient, clientWaiting, waitMs, 'Too many contract calls at once from this address. Try again in a few seconds.');
      clients.set(key, gate);
    }
    const queues = gate.running >= perClient;
    if (queues && inClientLines >= clientsWaiting) {
      if (gate.idle()) clients.delete(key);
      throw httpError(503, busy);
    }
    if (queues) inClientLines++;
    try {
      await gate.enter();
    } catch (e) {
      if (gate.idle()) clients.delete(key);
      throw e;
    } finally {
      if (queues) inClientLines--;
    }
    try {
      // checked again: the calls that ran while this one waited count too
      if (used(key) >= msPerMinute) throw httpError(429, 'Too many heavy contract calls from this address. Wait a minute and try again.');
      await all.enter();
      const started = now();
      try {
        return await fn();
      } finally {
        charge(key, Math.max(1, now() - started));
        all.leave();
      }
    } finally {
      gate.leave();
      if (gate.idle()) clients.delete(key);
    }
  }

  return {
    run,
    stats: () => ({ running: all.running, waiting: all.waiting + inClientLines, clients: clients.size }),
    used,
  };
}

module.exports = { createCallGuard, createGate };
