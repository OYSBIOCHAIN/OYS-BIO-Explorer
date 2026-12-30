<script setup>
// The OysBio App guide (app.oys.bio/docs): every feature step by step, readable before a wallet is
// connected. Source: explorer/web/src/appdocs/*.md, with live network values filled in.
// Layout: guide nav | article | "on this page" (wide screens), on the desk the developer docs use. Tables sit
// full width in their own frame, numbered lists read as steps, and > quotes become call-outs.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { marked } from 'marked';
import { PageHead } from '../components/Ui.js';
import NotFound from './NotFound.vue';
import { net, explorerHref } from '../lib/net.js';
import { store, copy, isTestnet } from '../lib/store.js';
import { startTour } from '../lib/tour.js';
import { v2 } from '../lib/private-v2.js';
import { NETWORKS as PRIVATE_NETWORKS } from '../lib/private-tx-core.js';
import { fillDoc } from '../lib/doc-values.js';

const files = import.meta.glob('../appdocs/*.md', { query: '?raw', import: 'default', eager: true });
// private transactions: the guide of version 2 once it is open (lib/private-v2.js); the Mainnet has its own, for the trial with real coins
const GROUPS = [
  ['Start', [['start', 'Getting started'], ['safety', 'Safety'], ['faq', 'Questions']]],
  ['Trade', [['dex', 'OysBio DeFi: trade, swap, market']]],
  ['Create', [['create', 'Tokens, meme coins, NFTs, locks'], ['nft-json', 'NFT pictures, JSON, folders']]],
  ['Earn', [['earn', 'Stake & earn'], ['staking', 'Validator staking'], ['mining', 'Mining']]],
  ['Move', [['chat', 'Chat'], ['mail', 'Mail'], ['payments', 'Payments'], ['dollar', 'OysBio Dollar'], ['names', 'Wallet names'], ['multisig', 'Multisig'], ['multisend', 'Multi-Send']]],
  ['More', [['supply', 'Supply & unlocks'], ['private', 'Private transactions'], ['testnet', 'Testnet tools']]],
];
const DOCS = GROUPS.flatMap(([g, list]) => list.map((d) => [...d, g]));
const privateDoc = () => (isTestnet() ? (v2.open ? 'shielded' : 'private') : v2.open ? 'shielded-mainnet' : 'shielded');
const source = (k) => (files[`../appdocs/${k === 'private' ? privateDoc() : k}.md`] || '');
const route = useRoute();
const router = useRouter();
const doc = computed(() => (DOCS.some(([k]) => k === route.params.doc) ? route.params.doc : 'start'));
const unknown = computed(() => !!route.params.doc && doc.value !== route.params.doc);
const index = computed(() => DOCS.findIndex(([k]) => k === doc.value));
const meta = computed(() => DOCS[index.value]);
const prev = computed(() => DOCS[index.value - 1] || null);
const next = computed(() => DOCS[index.value + 1] || null);
const title = computed(() => {
  const m = source(doc.value).match(/^# (.*)$/m);
  return m ? m[1] : meta.value[1];
});

// built-in text, used when the network values are not loaded yet or are not plain text (lib/doc-values.js)
const DEFAULTS = { NAME: 'OysBio Chain', CHAIN_ID: '…', SYMBOL: 'OYS', BASE_SYMBOL: 'OYS', LP: 'OysBio DeFi LP (OYS-LP)', RPC_URL: '…', PRIVATE_VAULT: '…', EXPLORER: 'explorer.oys.bio' };
const values = computed(() => {
  const n = store.stats ? store.stats.network : null;
  const symbol = n ? String(n.symbol) : 'OYS';
  return {
    NAME: n ? n.name : null, CHAIN_ID: n ? String(n.chainId) : null, SYMBOL: symbol, BASE_SYMBOL: symbol.replace(/^t/, ''),
    LP: DEFAULTS.LP, RPC_URL: n ? n.publicRpcUrl : null, PRIVATE_VAULT: PRIVATE_NETWORKS[69797]?.vault ?? null, EXPLORER: explorerHref('').replace(/\/$/, '') || null,
  };
});

const docPath = (k) => (k === 'start' ? '/docs' : `/docs/${k}`);
const slug = (t) => t.toLowerCase().replace(/<[^>]+>|`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const renderer = new marked.Renderer();
renderer.link = function ({ href, title: t, tokens }) {
  const text = this.parser.parseInline(tokens);
  const m = /^([a-z-]+)(#[\w-]+)?$/.exec(href || '');
  if (m && DOCS.some(([k]) => k === m[1])) return `<a href="${net.path}${docPath(m[1])}${m[2] || ''}" data-route="${docPath(m[1])}${m[2] || ''}">${text}</a>`;
  if (/^\/[a-z]/.test(href || '')) return `<a href="${net.path}${href}" data-route="${href}">${text}</a>`;
  return `<a href="${href}" target="_blank" rel="noopener"${t ? ` title="${t}"` : ''}>${text} <span aria-hidden="true">↗</span></a>`;
};
renderer.heading = ({ tokens, depth }) => {
  const text = tokens.map((x) => x.raw).join('');
  return `<h${depth} id="${slug(text)}">${marked.parseInline(text)}</h${depth}>`;
};
// every value HTML-escaped, and only plain ones
const md = computed(() => fillDoc(source(doc.value), values.value, DEFAULTS));
// The first paragraph is the lead, shown under the title.
const parts = computed(() => {
  const body = md.value.replace(/^# .*\n+/, '');
  const first = body.split(/\n\n/)[0] || '';
  const isLead = first && !/^(#|\||>|- |\d+\.|```)/.test(first);
  return { lead: isLead ? first : '', rest: isLead ? body.slice(first.length) : body };
});
const leadHtml = computed(() => (parts.value.lead ? marked.parseInline(parts.value.lead.replace(/\n/g, ' '), { renderer }) : ''));
const html = computed(() => marked.parse(parts.value.rest, { renderer, gfm: true }));
const toc = computed(() => [...md.value.matchAll(/^## (.*)$/gm)].map((m) => ({ id: slug(m[1]), text: m[1].replace(/`/g, '') })));
const minutes = computed(() => Math.max(1, Math.round(md.value.split(/\s+/).length / 200)));

const body = ref(null);
const nav = ref(null);
const here = ref('');
function onClick(e) {
  const a = e.target.closest('a[data-route]');
  if (a) {
    e.preventDefault();
    router.push(a.getAttribute('data-route'));
    return;
  }
  const b = e.target.closest('button.ad-copy');
  if (b) copy(b.parentElement.querySelector('code').innerText);
}
const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
async function decorate() {
  await nextTick();
  if (!body.value) return;
  for (const pre of body.value.querySelectorAll('pre')) {
    if (pre.querySelector('.ad-copy')) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ad-copy';
    b.textContent = 'Copy';
    pre.appendChild(b);
  }
  // Each table in its own full-width frame. Its text wraps, so nothing is cut or has to be dragged sideways.
  for (const t of body.value.querySelectorAll('table')) {
    if (t.parentElement.classList.contains('ad-table')) continue;
    const w = document.createElement('div');
    w.className = 'ad-table';
    t.replaceWith(w);
    w.appendChild(t);
    // on a phone a row is a block of its own: every cell then carries the name of its column (three columns and more)
    const heads = [...t.querySelectorAll('thead th')].map((x) => x.textContent.trim());
    if (heads.length > 2) for (const tr of t.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => { if (i && heads[i] && !td.dataset.l) { td.dataset.l = heads[i]; const v = document.createElement('span'); v.append(...td.childNodes); td.append(v); } });
  }
  const on = nav.value && nav.value.querySelector('.on');
  if (on && nav.value.scrollWidth > nav.value.clientWidth) nav.value.scrollLeft += on.getBoundingClientRect().left - nav.value.getBoundingClientRect().left - 12;
  if (route.hash) document.getElementById(route.hash.slice(1))?.scrollIntoView();
  spy();
}
// Highlight the section being read in "On this page".
function spy() {
  if (!body.value) return;
  const hs = [...body.value.querySelectorAll('h2')];
  let cur = hs.length ? hs[0].id : '';
  for (const h of hs) if (h.getBoundingClientRect().top < 160) cur = h.id;
  here.value = cur;
}
let spyFrame = 0; // the headings are measured at most once a frame, not on every scroll event
const onSpy = () => { if (!spyFrame) spyFrame = requestAnimationFrame(() => { spyFrame = 0; spy(); }); };
watch(html, decorate);
onMounted(() => {
  decorate();
  window.addEventListener('scroll', onSpy, { passive: true });
});
onBeforeUnmount(() => { window.removeEventListener('scroll', onSpy); cancelAnimationFrame(spyFrame); });
</script>

<template>
<NotFound v-if="unknown" />
<div v-else>
    <PageHead :art="doc === 'start' ? 'docs' : ''" :crumbs="doc === 'start' ? ['Docs'] : [{ to: '/docs', label: 'Docs' }, meta[1]]" :title="title">
      <template #after><p v-if="leadHtml" class="ad-lead" @click="onClick" v-html="leadHtml"></p></template>
    </PageHead>
    <div class="wrap dv-grid ad-grid" :class="{ toc: toc.length > 1 }">
      <nav ref="nav" class="dv-nav ad-nav" aria-label="Guide" data-tour="docs-nav">
        <div v-for="[group, list] in GROUPS" :key="group" class="ad-group">
          <span class="ad-group-h">{{ group }}</span>
          <RouterLink v-for="[k, label] in list" :key="k" :to="docPath(k)" :class="{ on: doc === k }" :data-doc="k">{{ label }}</RouterLink>
        </div>
        <button type="button" class="btn ad-tour" data-test="docs-tour" @click="startTour('home', router)">Take the tour</button>
      </nav>
      <div class="ad-main">
        <section class="card">
          <div class="card-h"><h2>{{ meta[2] }}</h2><span class="tag-r">{{ minutes }} min read</span></div>
          <article ref="body" class="dv-doc ad-doc" data-test="docs-article" @click="onClick" v-html="html" />
        </section>
        <section class="card ad-pager" aria-label="More guides">
          <RouterLink v-if="prev" :to="docPath(prev[0])" class="ad-pg"><small>Before this</small><b>{{ prev[1] }}</b></RouterLink>
          <RouterLink v-if="next" :to="docPath(next[0])" class="ad-pg next"><small>Next</small><b>{{ next[1] }}</b></RouterLink>
        </section>
        <p class="ad-foot">For developers: JSON-RPC, contracts and the explorer API are in the <a :href="explorerHref('/developers')">developer docs <span aria-hidden="true">↗</span></a>.<template v-if="isTestnet()"> You are reading the testnet guide; the values above are the testnet's.</template></p>
      </div>
      <aside v-if="toc.length > 1" class="ad-toc" aria-label="On this page">
        <span>On this page</span>
        <a v-for="t in toc" :key="t.id" :href="`#${t.id}`" :class="{ on: here === t.id }" @click.prevent="jump(t.id)">{{ t.text }}</a>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.ad-lead :deep(a) { color: var(--t1); border-bottom: 1px solid var(--link); text-decoration: none; }
.ad-grid { display: grid; align-items: start; }
.ad-nav { position: sticky; display: grid; text-decoration: none; }
.ad-nav a { display: flex; align-items: center; line-height: 1.3; padding-block: 8px !important; text-decoration: none; }
.ad-group { display: grid; gap: 1px; }
.ad-group + .ad-group { margin-top: 12px; }
.ad-group-h { padding: 4px 14px 5px; font: 500 var(--fs-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ad-tour { justify-content: center; margin: 16px 4px 2px; }
.ad-main { display: grid; gap: 9px; min-width: 0; }

.ad-toc { display: none; }
@media (min-width: 1281px) {
  .ad-grid.dv-grid.toc.wrap { grid-template-columns: 230px minmax(0, 1fr) 190px; }
  .ad-toc { position: sticky; top: 96px; display: grid; gap: 1px; padding: 18px 14px 18px 12px; }
}
.ad-toc span { margin-bottom: 8px; font: 500 var(--fs-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ad-toc a { padding: 6px 0; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); text-decoration: none; transition: color .2s; }
.ad-toc a:hover, .ad-toc a.on { color: var(--t1); }

.ad-doc { min-width: 0; }
.ad-doc :deep(> *:first-child) { margin-top: 0; }
.ad-doc :deep(h2) { scroll-margin-top: 30px; } /* the page itself keeps 100px free for the header */
.ad-doc :deep(p) { max-width: 70ch; margin: 0 0 16px; }
.ad-doc :deep(p:last-child), .ad-doc :deep(> *:last-child) { margin-bottom: 0; }
.ad-doc :deep(strong) { font-weight: 500; }
.ad-doc :deep(a) { text-decoration: none; }
.ad-doc :deep(code) { font-family: var(--mono); overflow-wrap: anywhere; }

.ad-doc :deep(:is(ol, ul)) { max-width: 74ch; margin: 0 0 22px; padding: 0; list-style: none; border-bottom: 1px solid var(--hair); }
.ad-doc :deep(ol) { counter-reset: step; }
.ad-doc :deep(ol > li) { position: relative; margin: 0; padding: 12px 0 12px 36px; border-top: 1px solid var(--hair); counter-increment: step; }
.ad-doc :deep(ol > li::before) { content: counter(step); position: absolute; left: 0; top: 13px; font: 500 var(--fs-mono)/var(--lh-mono) var(--mono); color: var(--t3); }
.ad-doc :deep(ul > li) { margin: 0; padding: 11px 0; border-top: 1px solid var(--hair); }
.ad-doc :deep(li > p) { margin: 0; }
.ad-doc :deep(li > :is(ol, ul)) { margin: 10px 0 0; border-bottom: 0; }

.ad-doc :deep(blockquote) { max-width: 74ch; margin: 0 0 22px; padding: 16px 20px; border: 0; border-radius: 18px; background: var(--fill); color: var(--t2); }
.ad-doc :deep(blockquote p) { margin: 0; }
.ad-doc :deep(blockquote p + p) { margin-top: 8px; }

.ad-doc :deep(pre) { position: relative; margin: 0 0 22px; overflow-x: auto; border: 1px solid var(--hair); }
.ad-doc :deep(pre code) { padding: 0; white-space: pre; overflow-wrap: normal; }
.ad-doc :deep(.ad-copy) { position: absolute; top: 10px; right: 10px; padding: 5px 12px; border: 1px solid var(--hair-2); border-radius: 999px; background: #0a2925; color: var(--t2); font: 500 var(--fs-label) var(--font); cursor: pointer; }
.ad-doc :deep(.ad-copy:hover) { color: var(--t1); }

.ad-doc :deep(.ad-table) { margin: 4px 0 26px; overflow-x: auto; }
.ad-doc :deep(.ad-table table) { width: 100%; border-collapse: collapse; line-height: 1.55; }
.ad-doc :deep(.ad-table th) { letter-spacing: .08em; text-align: left; text-transform: uppercase; white-space: nowrap; }
.ad-doc :deep(.ad-table td) { vertical-align: top; white-space: normal; }
.ad-doc :deep(.ad-table td:first-child) { color: var(--t1); }
.ad-doc :deep(.ad-table:has(+ ul) tbody tr:last-child), .ad-doc :deep(.ad-table:has(+ ul) tbody tr:last-child td) { border-bottom: 0; }
.ad-doc :deep(.ad-table table:has(tr > :nth-child(3)) td:first-child) { font-weight: 500; }
@media (min-width: 721px) { .ad-doc :deep(.ad-table td:first-child) { min-width: 148px; } }

.ad-pager { display: flex; overflow: hidden; }
.ad-pg { flex: 1 1 0; display: grid; gap: 5px; padding: 22px 26px 24px; color: var(--t1); text-decoration: none; transition: background-color .2s; }
.ad-pg + .ad-pg { border-left: 1px solid var(--hair); }
.ad-pg:hover { background: rgba(232, 246, 236, .035); }
.ad-pg.next { text-align: right; }
.ad-pg small { font: 500 var(--fs-label) var(--mono); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--t3); }
.ad-pg b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.ad-foot { margin: 0; padding: 14px 26px 16px; color: var(--t3); font-size: var(--fs-small); }
.ad-foot a { color: var(--t2); }

/* On a phone the Copy button has a line of its own above the code, so it never covers the command. */
@media (max-width: 720px) {
  .ad-doc.ad-doc :deep(pre) { padding-top: 58px; }
  .ad-doc.ad-doc :deep(.ad-copy) { min-height: 40px; padding: 0 16px; }
  /* a table of three columns and more: the name of the column and its value share a line, a long value goes under the name */
  .ad-doc.ad-doc.ad-doc :deep(.ad-table td[data-l]) { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 16px; margin-top: 8px; }
  .ad-doc.ad-doc.ad-doc :deep(.ad-table td[data-l]::before) { margin: 0; }
}
@media (max-width: 900px) {
  .ad-nav { position: static; display: flex; }
  .ad-group { display: contents; }
  .ad-group-h { display: none; }
  .ad-tour { flex: none; order: 9; margin: 0 2px; height: 40px; white-space: nowrap; }
  .ad-main { gap: 6px; }
  .ad-pg { padding: 18px; }
  .ad-pg b { font-size: var(--fs-body); }
  .ad-foot { padding: 12px 18px 14px; }
}
</style>
