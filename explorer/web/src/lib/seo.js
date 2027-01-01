// The title, description, canonical address and robots mark of the page on screen, when a visitor moves inside the app. The first
// page of a visit already has them from the server (explorer/lib/seo.js, which reads the same ../seo-pages.json).
// Mainnet only: the Testnet keeps its short titles and is not in the index of search engines.
import { net, onAirdropHost, onAppHost, onDexHost, onNftHost } from './net.js';

export function resolveSeo(data, kind, pathname) {
  const pages = data.pages[kind];
  let p = String(pathname).replace(/\/+$/, '') || '/';
  if (p === '/' && data.home[kind]) p = data.home[kind];
  if (!Object.hasOwn(pages, p)) {
    const guide = /^\/(docs|developers)\/[^/]+$/.exec(p);
    if (guide && Object.hasOwn(pages, '/' + guide[1])) p = '/' + guide[1];
  }
  const e = Object.hasOwn(pages, p) ? pages[p] : null;
  if (e) return { title: e.t, description: e.d, index: e.index !== false, canonical: e.index === false ? '' : e.canonical || `https://${kind}.oys.bio${p}` };
  for (const r of data.detail[kind]) {
    const m = new RegExp(r.re).exec(p);
    if (!m) continue;
    const fill = (s) => s.replace(/\{(\d)\}/g, (_, i) => { const v = m[i] || ''; return v.length > 20 ? `${v.slice(0, 10)}…${v.slice(-6)}` : v; });
    return { title: fill(r.t), description: fill(r.d), index: false, canonical: '' };
  }
  return null;
}

function tag(selector, make, value, attr) {
  let el = document.head.querySelector(selector);
  if (!value) return el && el.remove();
  if (!el) {
    el = document.createElement(make[0]);
    el.setAttribute(make[1], make[2]);
    document.head.appendChild(el);
  }
  el.setAttribute(attr, value);
}

let data = null;
export function useSeo(router) {
  router.afterEach(async (to) => {
    if (net.key !== 'mainnet') return;
    try {
      data ??= (await import('../seo-pages.json')).default;
    } catch {
      return; // the page works without it
    }
    if (router.currentRoute.value.fullPath !== to.fullPath) return; // the visitor is already on another page
    const s = resolveSeo(data, onAppHost() ? 'app' : onDexHost() ? 'dex' : onNftHost() ? 'nft' : onAirdropHost() ? 'airdrop' : 'explorer', to.path);
    // an address keeps the title of its page (Address.vue shows its OysBio name there)
    if (s && to.name !== 'address') document.title = s.title;
    if (s) tag('meta[name="description"]', ['meta', 'name', 'description'], s.description, 'content');
    tag('link[rel="canonical"]', ['link', 'rel', 'canonical'], s ? s.canonical : '', 'href');
    tag('meta[name="robots"]', ['meta', 'name', 'robots'], s && s.index ? '' : 'noindex, follow', 'content');
  });
  return router;
}
