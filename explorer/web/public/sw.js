// OysBio service worker (installable app on phones, tablets and computers; 21 December 2026).
// Rule: balances, transactions, prices, messages and every other answer of an API or a node come from the network, always.
// This worker never touches them: it answers only
//   - page loads (network first; the offline page only when the network cannot be reached at all),
//   - the offline page's own style and icon (network first), and
//   - the built files under /assets/, whose names carry a hash of their content: network first as well (the browser's own
//     cache answers them at once, they are marked immutable); its stored copy only when there is no network. A script of the
//     page can write into this store, so a stored copy never stands in for a file the network can give (final audit
//     21 Dec 2026, CL2).
// Everything else, other sites included, goes past it to the network as if it were not there.
const VERSION = 'oysbio-2';
const OFFLINE = '/offline.html';
const KEEP = [OFFLINE, '/offline.css', '/favicon/favicon.svg'];
const MAX_FILES = 400; // built files kept at most; the oldest go first

// A copy without the mark "redirected": a site with clean addresses answers /offline.html with a redirect to /offline, and a
// redirected answer cannot stand for a page load (final audit 21 Dec 2026, FL-L4).
const clean = async (r) => (r.redirected ? new Response(await r.blob(), { status: r.status, statusText: r.statusText, headers: r.headers }) : r);

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(KEEP.map(async (p) => {
    const r = await fetch(p, { cache: 'reload' });
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    await c.put(p, await clean(r));
  }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const built = (u) => /^\/(?:[a-z0-9-]+\/)?assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2|svg|png|webp|wasm)$/.test(u.pathname);

// the stored copy only when the network cannot be reached
async function orStored(req, key = req) {
  try {
    return await fetch(req);
  } catch (err) {
    const hit = await caches.match(key);
    if (hit) return hit;
    throw err;
  }
}

async function builtFile(req) {
  const res = await orStored(req);
  if (res.ok && res.status === 200 && res.type === 'basic') {
    // a store that is full or refused must never fail the answer of the network (internal review 22 Dec 2026, WF7)
    try {
      const c = await caches.open(VERSION);
      if (!(await c.match(req))) {
        await c.put(req, res.clone());
        const keys = await c.keys();
        const files = keys.filter((k) => !KEEP.includes(new URL(k.url).pathname));
        for (const k of files.slice(0, Math.max(0, files.length - MAX_FILES))) await c.delete(k);
      }
    } catch { /* the page is served all the same */ }
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin || /\/api\//.test(u.pathname)) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match(OFFLINE).then((r) => r || Response.error())));
    return;
  }
  // the offline page's style and icon (final audit 21 Dec 2026, CL1)
  if (KEEP.includes(u.pathname)) {
    e.respondWith(orStored(req, u.pathname).catch(() => Response.error()));
    return;
  }
  if (built(u)) e.respondWith(builtFile(req));
});
