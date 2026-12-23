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
// OYS-762 (23 Dec 2026): the store's name carries the build. main.js registers /sw.js?v=<hash of the built main script>,
// so every build that changes the page installs a new worker with a new store, and the old store (an older offline page
// included) is removed on activate. Without a build mark the name stays 'oysbio-3'.
const BUILD = (new URL(self.location.href).searchParams.get('v') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
const VERSION = BUILD ? `oysbio-3-${BUILD}` : 'oysbio-3';
const OFFLINE = '/offline.html';
const KEEP = [OFFLINE, '/offline.css', '/favicon/favicon.svg'];
const MAX_FILES = 400; // built files kept at most; the oldest go first
// OYS-762: and at most MAX_BYTES in all (a .wasm file is large); a single file above MAX_ONE is never stored
const MAX_BYTES = 60 * 1024 * 1024;
const MAX_ONE = 16 * 1024 * 1024;
const SIZE = 'x-oysbio-bytes';
// OYS-756: the sha256 of every built file of this build, written into this file by the build (vite.config.js, swManifest).
// A script of the page can write into the store, but not into this worker: a stored copy is served offline only when its
// bytes have the hash the build gave that file. Without a manifest (a copy of this file outside a build) nothing changes.
const MANIFEST = /*__OYSBIO_SW_MANIFEST__*/null;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function genuine(u, hit) {
  if (!MANIFEST) return true;
  const want = MANIFEST[u.pathname.replace(/^\/(?:[a-z0-9-]+\/)?assets\//, 'assets/')];
  if (!want) return false;
  try {
    return hex(await crypto.subtle.digest('SHA-256', await hit.clone().arrayBuffer())) === want;
  } catch {
    return false;
  }
}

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

// the stored copy only when the network cannot be reached (a built file: only a copy with the hash of the build, OYS-756)
async function orStored(req, key = req, check = null) {
  try {
    return await fetch(req);
  } catch (err) {
    const hit = await caches.match(key);
    if (hit && (!check || (await check(hit)))) return hit;
    throw err;
  }
}

async function builtFile(req) {
  const res = await orStored(req, req, (hit) => genuine(new URL(req.url), hit));
  if (res.ok && res.status === 200 && res.type === 'basic') {
    // a store that is full or refused must never fail the answer of the network (internal review 22 Dec 2026, WF7)
    try {
      const c = await caches.open(VERSION);
      if (!(await c.match(req))) {
        const body = await res.clone().blob();
        if (body.size <= MAX_ONE) {
          const headers = new Headers(res.headers);
          headers.set(SIZE, String(body.size));
          await c.put(req, new Response(body, { status: res.status, statusText: res.statusText, headers }));
          const keys = await c.keys();
          const files = keys.filter((k) => !KEEP.includes(new URL(k.url).pathname));
          let drop = Math.max(0, files.length - MAX_FILES);
          // sizes, newest first: the oldest files go until the rest fits in MAX_BYTES
          let total = 0;
          for (let i = files.length - 1; i >= drop; i--) {
            const hit = await c.match(files[i]);
            total += Number((hit && hit.headers.get(SIZE)) || 0);
            if (total > MAX_BYTES) { drop = i + 1; break; }
          }
          for (const k of files.slice(0, drop)) await c.delete(k);
        }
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
