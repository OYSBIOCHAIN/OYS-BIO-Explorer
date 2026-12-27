'use strict';
// The first HTML of a page of explorer, app, dex and nft.oys.bio (27 December 2026). One Vue build serves the four hosts, so
// without this every page of every host had the same title and an empty body for a reader that runs no JavaScript (link previews,
// most answer engines, the first pass of a search engine). The server writes the title, description, canonical address, preview
// tags and structured data of the page that was asked for, and a short true text with links into #app. The browser never shows
// that text while the app starts (html.night, set before the first paint) and Vue replaces it when it mounts.
// Texts: web/src/seo-pages.json, copied into the build (dist/seo-pages.json) with the app guide as HTML. A build without that
// file is served as it was. Nothing here reads the chain or a request beyond its path: no name, message or amount of a user is
// ever printed, only the letters and digits of an address, hash or number in the path, escaped.
const fs = require('node:fs');
const path = require('node:path');

const ORIGIN = { explorer: 'https://explorer.oys.bio', app: 'https://app.oys.bio', dex: 'https://dex.oys.bio', nft: 'https://nft.oys.bio' };
const esc = (s) => String(s).replace(/[&<>"'`]/g, (c) => '&#' + c.charCodeAt(0) + ';');
const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

// The entry of a path, or null for a page that is not in the list (not found, or a page for one visitor). The browser does the
// same in web/src/lib/seo.js; test/seo-20261227.test.mjs holds the two together.
function resolve(data, kind, pathname) {
  const pages = data.pages[kind];
  if (!pages) return null;
  let p = String(pathname).replace(/\/+$/, '') || '/';
  if (p === '/' && data.home[kind]) p = data.home[kind];
  if (!Object.hasOwn(pages, p)) {
    // a guide that does not exist shows the first one (AppDocs.vue, Developers.vue)
    const guide = /^\/(docs|developers)\/[^/]+$/.exec(p);
    if (guide && Object.hasOwn(pages, '/' + guide[1])) p = '/' + guide[1];
  }
  if (Object.hasOwn(pages, p)) {
    const e = pages[p];
    return { title: e.t, description: e.d, h: e.h, x: e.x, doc: e.doc || '', guide: e.guide || '', path: p, index: e.index !== false, canonical: e.index === false ? '' : e.canonical || ORIGIN[kind] + p };
  }
  for (const r of data.detail[kind]) {
    const m = new RegExp(r.re).exec(p);
    if (!m) continue;
    const fill = (s, short) => s.replace(/\{(\d)\}/g, (_, i) => { const v = m[i] || ''; return short && v.length > 20 ? `${v.slice(0, 10)}…${v.slice(-6)}` : v.slice(0, 80); });
    return { title: fill(r.t, true), description: fill(r.d, true), h: fill(r.h), x: '', doc: '', guide: '', path: p, index: false, canonical: '' };
  }
  return null;
}

function structured(data, kind, page) {
  const site = data.sites[kind];
  const org = { '@type': 'Organization', '@id': 'https://oys.bio/#organization', name: 'OysBio', url: 'https://oys.bio/' };
  const url = page.canonical;
  if (page.path === '/' || page.path === data.home[kind]) {
    const out = [{ '@type': 'WebSite', '@id': ORIGIN[kind] + '/#website', name: site.name, url: ORIGIN[kind] + '/', description: page.description, inLanguage: 'en', publisher: { '@id': org['@id'] } }, org];
    if (kind === 'app') out.push({ '@type': 'SoftwareApplication', name: site.name, url, description: page.description, applicationCategory: 'FinanceApplication', operatingSystem: 'Any, in a web browser', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, publisher: { '@id': org['@id'] } });
    return { '@context': 'https://schema.org', '@graph': out };
  }
  // the same trail as the one above the heading of the page (PageHead, AppDocs)
  const crumbs = [[site.name, ORIGIN[kind] + '/']];
  if (page.doc) crumbs.push(['Docs', ORIGIN[kind] + '/docs']);
  if (page.path !== '/docs') crumbs.push([page.doc ? page.title : page.h.replace(/\.$/, ''), url]);
  const trail = { '@type': 'BreadcrumbList', itemListElement: crumbs.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) };
  if (!page.doc) return { '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage', name: page.title, description: page.description, url, inLanguage: 'en', isPartOf: { '@type': 'WebSite', '@id': ORIGIN[kind] + '/#website', name: site.name, url: ORIGIN[kind] + '/' } }, trail] };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'TechArticle', headline: page.title, description: page.description, url, inLanguage: 'en', image: ORIGIN[kind] + `/og/${kind}.png`, author: { '@id': org['@id'] }, publisher: { '@id': org['@id'] } },
      trail,
      org,
    ],
  };
}

// The text of a page for a reader without JavaScript. The heading of a guide is in the guide itself.
function body(data, kind, page, prefix) {
  const link = ([to, name]) => `<li><a href="${esc(/^https:/.test(to) ? to : prefix + to)}">${esc(name)}</a></li>`;
  const site = data.sites[kind];
  const doc = page.doc && data.docs ? data.docs[page.doc] || '' : '';
  const table = kind === 'explorer' && page.path === '/' ? `<table><tbody>${data.table.map(([a, b]) => `<tr><th scope="row">${esc(a)}</th><td>${esc(b)}</td></tr>`).join('')}</tbody></table>` : '';
  const guide = page.guide ? `<p><a href="${kind === 'app' ? prefix : ORIGIN.app}/docs/${esc(page.guide)}">Read the guide</a></p>` : '';
  // email_off: Cloudflare would replace the example address in a guide with a script
  return `<div class="seo"><!--email_off--><p>${esc(site.name)}</p><main>${doc || `<h1>${esc(page.h || page.title)}</h1>${page.x ? `<p>${esc(page.x)}</p>` : ''}`}${table}${guide}</main>`
    + `<nav aria-label="Pages"><ul>${site.links.map(link).join('')}</ul></nav>`
    + `<nav aria-label="OysBio sites"><ul>${data.elsewhere.filter(([u]) => !u.startsWith(ORIGIN[kind])).map(link).join('')}</ul></nav><!--/email_off--></div>`;
}

const STYLE = '<style>.night .seo{display:none}.seo{max-width:46rem;margin:2rem auto;padding:0 1rem;font:16px/1.6 system-ui,sans-serif}</style>';

// html: dist/index.html. testnet: a page of the Testnet (its own host, or /testnet/ on the app, DEX and NFT hosts); the Testnet is
// a copy with test coins and stays out of the index of search engines.
function shell(html, data, { kind, pathname, testnet = false, prefix = '' }) {
  const known = resolve(data, kind, pathname);
  const site = data.sites[kind];
  const page = known || { title: site.name, description: `This page of ${site.name} is not for search engines.`, h: site.name, x: '', doc: '', guide: '', path: pathname, index: false, canonical: '' };
  const index = page.index && !testnet;
  const title = testnet ? `${site.name} Testnet` : page.title;
  const description = testnet ? `${site.name} for OysBio Chain Testnet. Test coins have no value.` : page.description;
  const url = index ? page.canonical : '';
  const image = `${ORIGIN[kind]}/og/${kind}.png`;
  const ld = index && page.canonical.startsWith(ORIGIN[kind]) ? structured(data, kind, page) : null;
  const head = [
    index ? `<link rel="canonical" href="${esc(url)}">` : '<meta name="robots" content="noindex, follow">',
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${esc(site.name)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    url ? `<meta property="og:url" content="${esc(url)}">` : '',
    `<meta property="og:image" content="${image}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    `<meta property="og:image:alt" content="${esc(site.name)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${image}">`,
    ld ? `<script type="application/ld+json">${json(ld)}</script>` : '',
    STYLE,
  ].filter(Boolean).join('\n  ');
  // replacements as functions: a "$" in a text is never read as a pattern
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${esc(description)}">`)
    .replace('</head>', () => `  ${head}\n</head>`)
    .replace('<div id="app"></div>', () => `<div id="app">${testnet ? '' : body(data, kind, page, prefix)}</div>`);
}

// Answers of the API that an indexable page is drawn from. A search engine that runs the page obeys robots.txt for these too:
// with all of /api/ closed it could not even learn which of the four sites it was on (web/src/lib/net.js resolveNetwork).
const API_OPEN = ['networks', 'stats', 'charts', 'chainstats', 'blocks', 'txs', 'tokens', 'accounts', 'validators', 'contracts', 'governance', 'status', 'prices', 'market', 'nft-image', 'swap', 'bridge$', 'names$', 'names/status', 'studio$', 'solc/versions'];

function robots(text, kind, testnet) {
  const open = API_OPEN.map((a) => `Allow: /api/${a}`).join('\n');
  return text.trimEnd().replace(/^Allow: \/$/m, () => `${open}\nAllow: /`) + (testnet ? '\n' : `\n\nSitemap: ${ORIGIN[kind]}/sitemap.xml\n`);
}

function sitemap(data, kind) {
  const rows = Object.entries(data.pages[kind]).filter(([, e]) => e.index !== false && e.map !== false && !e.canonical);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.map(([p, e]) => `  <url><loc>${esc(ORIGIN[kind] + p)}</loc><lastmod>${esc(e.updated)}</lastmod></url>`).join('\n')}\n</urlset>\n`;
}

// dist/seo-pages.json, read again only when a new build is installed; null when there is none or it cannot be read
function reader(dir) {
  const file = path.join(dir, 'seo-pages.json');
  let mark = '', data = null;
  return () => {
    try {
      const s = fs.statSync(file);
      const now = `${s.mtimeMs}:${s.size}`;
      if (now !== mark) {
        mark = now;
        data = null;
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (j && j.pages && j.sites && j.detail && j.home) data = j;
      }
    } catch {
      mark = '';
      data = null;
    }
    return data;
  };
}

module.exports = { ORIGIN, API_OPEN, resolve, shell, robots, sitemap, reader };
