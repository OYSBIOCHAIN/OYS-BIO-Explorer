'use strict';
// Continuous audit 26 Dec 2026 (AC-2): who may hold the explorer's live connections (/api/live, server-sent events).
// Before, the only limits were 2000 in all and 20 per client (an IPv6 /64). One /48, which one subscriber or one free
// tunnel broker account holds (65,536 /64s), could take all 2000; every new visitor then got 429, and a browser's
// EventSource does not try again after a refusal, so the explorer stayed without live updates until a reload.
// Now there is also a limit per network (an IPv6 /48; an IPv4 address is its own network), and when every slot is held a
// newcomer takes the oldest connection of the network that holds the most, if that network still holds more than the
// newcomer's network afterwards (a fair share). The browser whose connection was closed reconnects on its own.
//
//   const slots = createLiveSlots({ max, perIp, perNet });
//   const release = slots.admit(clientKey, netKey, onEvict);  // null = refused; release() is safe to call twice
function createLiveSlots({ max = 2000, perIp = 20, perNet = 100 } = {}) {
  const byIp = new Map(); // client key -> open connections
  const byNet = new Map(); // network key -> Set of tickets, oldest first
  let total = 0;
  let evicted = 0;

  function admit(ip, net, onEvict) {
    const mine = byIp.get(ip) || 0;
    const ours = byNet.get(net);
    const ourCount = ours ? ours.size : 0;
    if (mine >= perIp || ourCount >= perNet) return null;
    if (total >= max) {
      let big = null;
      let bigCount = 0;
      for (const [k, s] of byNet) if (k !== net && s.size > bigCount) { big = s; bigCount = s.size; }
      if (!big || bigCount <= ourCount + 1) return null;
      const victim = big.values().next().value;
      victim.release();
      evicted++;
      try { victim.onEvict(); } catch { /* the connection is gone already */ }
    }
    const t = { done: false, onEvict: typeof onEvict === 'function' ? onEvict : () => {} };
    t.release = () => {
      if (t.done) return;
      t.done = true;
      total--;
      const left = (byIp.get(ip) || 1) - 1;
      if (left > 0) byIp.set(ip, left);
      else byIp.delete(ip);
      const s = byNet.get(net);
      if (s) {
        s.delete(t);
        if (!s.size) byNet.delete(net);
      }
    };
    byIp.set(ip, mine + 1);
    if (ours) ours.add(t);
    else byNet.set(net, new Set([t]));
    total++;
    return t.release;
  }

  return {
    admit,
    get total() { return total; },
    get evicted() { return evicted; },
    countIp: (ip) => byIp.get(ip) || 0,
    countNet: (net) => (byNet.get(net) ? byNet.get(net).size : 0),
  };
}

module.exports = { createLiveSlots };
