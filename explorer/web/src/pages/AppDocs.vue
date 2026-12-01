<script setup>
// The OysBio App guide (app.oys.bio/docs): every feature step by step, readable before a wallet is
// connected. Source: explorer/web/src/appdocs/*.md, with live network values filled in.
// Layout: guide nav | article | "on this page" (wide screens). Tables sit full width in their own frame,
// numbered lists read as steps, and > quotes become call-outs.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { marked } from 'marked';
import Icon from '../components/Icon.vue';
import { net, explorerHref } from '../lib/net.js';
import { store, copy, isTestnet } from '../lib/store.js';
import { startTour } from '../lib/tour.js';

const files = import.meta.glob('../appdocs/*.md', { query: '?raw', import: 'default', eager: true });
const GROUPS = [
  ['Start', [['start', 'Getting started', 'zap'], ['safety', 'Safety', 'shield'], ['faq', 'Questions', 'info']]],
  ['Trade', [['dex', 'OysBio DeFi: trade, swap, market', 'activity']]],
  ['Create', [['create', 'Tokens, meme coins, NFTs, locks', 'pen'], ['nft-json', 'NFT pictures, JSON, folders', 'cube']]],
  ['Earn', [['earn', 'Stake & earn', 'coins'], ['staking', 'Validator staking', 'badgeCheck'], ['mining', 'Mining', 'activity']]],
  ['Move', [['multisig', 'Multisig', 'users'], ['multisend', 'Multi-Send', 'layers']]],
  ['More', [['supply', 'Supply & unlocks', 'gauge'], ['testnet', 'Testnet tools', 'fuel']]],
];
const DOCS = GROUPS.flatMap(([g, list]) => list.map((d) => [...d, g]));
const source = (k) => files[`../appdocs/${k}.md`] || '';
const route = useRoute();
const router = useRouter();
const doc = computed(() => (DOCS.some(([k]) => k === route.params.doc) ? route.params.doc : 'start'));
const index = computed(() => DOCS.findIndex(([k]) => k === doc.value));
const meta = computed(() => DOCS[index.value]);
const prev = computed(() => DOCS[index.value - 1] || null);
const next = computed(() => DOCS[index.value + 1] || null);
const title = computed(() => {
  const m = source(doc.value).match(/^# (.*)$/m);
  return m ? m[1] : meta.value[1];
});

const values = computed(() => {
  const n = store.stats ? store.stats.network : null;
  const symbol = n ? n.symbol : 'OYS';
  return {
    NAME: n ? n.name : 'OysBio Chain', CHAIN_ID: n ? String(n.chainId) : '…', SYMBOL: symbol, BASE_SYMBOL: symbol.replace(/^t/, ''),
    LP: 'OysBio DeFi LP (OYS-LP)', RPC_URL: n ? n.publicRpcUrl : '…', EXPLORER: explorerHref('').replace(/\/$/, '') || 'explorer.oys.bio',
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
const md = computed(() => {
  const v = values.value;
  return source(doc.value).replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => (v[k] != null ? v[k] : `{{${k}}}`));
});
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
const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  // Each table in its own full-width frame that scrolls sideways on a phone instead of being cut.
  for (const t of body.value.querySelectorAll('table')) {
    if (t.parentElement.classList.contains('ad-table')) continue;
    const w = document.createElement('div');
    w.className = 'ad-table';
    t.replaceWith(w);
    w.appendChild(t);
  }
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
watch(html, decorate);
onMounted(() => {
  decorate();
  window.addEventListener('scroll', spy, { passive: true });
});
onBeforeUnmount(() => window.removeEventListener('scroll', spy));
</script>

<template>
  <div class="ad">
    <header class="wrap ad-head">
      <nav class="ad-crumbs" aria-label="Breadcrumb"><RouterLink to="/">Home</RouterLink><span>/</span><RouterLink to="/docs">Docs</RouterLink><template v-if="doc !== 'start'"><span>/</span><span>{{ meta[1] }}</span></template></nav>
      <span class="ad-kicker"><Icon :name="meta[2]" />{{ meta[3] }} · {{ minutes }} min read</span>
      <h1>{{ title }}</h1>
      <p v-if="leadHtml" class="ad-lead" @click="onClick" v-html="leadHtml"></p>
    </header>
    <div class="wrap ad-grid">
      <nav class="ad-nav" aria-label="Guide" data-tour="docs-nav">
        <div v-for="[group, list] in GROUPS" :key="group" class="ad-group">
          <span class="ad-group-h">{{ group }}</span>
          <RouterLink v-for="[k, label, icon] in list" :key="k" :to="docPath(k)" :class="{ on: doc === k }" :data-doc="k"><Icon :name="icon" />{{ label }}</RouterLink>
        </div>
        <button type="button" class="ad-tour" data-test="docs-tour" @click="startTour('home', router)"><Icon name="zap" />Take the tour</button>
      </nav>
      <div class="ad-main">
        <article ref="body" class="card ad-doc" data-test="docs-article" @click="onClick" v-html="html" />
        <div class="ad-pager">
          <RouterLink v-if="prev" :to="docPath(prev[0])" class="ad-pg"><small>← Previous</small><b>{{ prev[1] }}</b></RouterLink><span v-else></span>
          <RouterLink v-if="next" :to="docPath(next[0])" class="ad-pg next"><small>Next →</small><b>{{ next[1] }}</b></RouterLink>
        </div>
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
.ad-head { padding-block: 28px 30px; }
.ad-crumbs { display: flex; flex-wrap: wrap; gap: 8px; color: var(--text-3); font-size: 13px; }
.ad-crumbs a { color: var(--text-2); text-decoration: none; }
.ad-crumbs a:hover { color: var(--text); }
.ad-kicker { display: inline-flex; align-items: center; gap: 8px; margin-top: 22px; padding: 6px 12px 6px 10px; border-radius: 999px; background: var(--surface); box-shadow: 0 0 0 1px var(--border); color: var(--text-2); font: 600 12.5px var(--font); }
.ad-kicker :deep(.icon) { width: 15px; height: 15px; color: var(--leaf); }
.ad-head h1 { max-width: 20em; margin: 14px 0 0; color: var(--text); font: 600 clamp(32px, 4.2vw, 52px)/1.05 var(--display); letter-spacing: -0.045em; text-wrap: balance; }
.ad-lead { max-width: 62ch; margin: 14px 0 0; color: var(--text-2); font-size: 17.5px; line-height: 1.6; }
.ad-lead :deep(a) { color: var(--brand); }

.ad-grid { display: grid; grid-template-columns: 240px minmax(0, 1fr) 200px; gap: 32px; align-items: start; }
.ad-nav { position: sticky; top: 104px; display: grid; gap: 18px; max-height: calc(100vh - 120px); overflow-y: auto; }
.ad-group { display: grid; gap: 2px; }
.ad-group-h { margin: 0 0 4px 12px; color: var(--text-3); font: 600 11.5px var(--font); letter-spacing: .06em; text-transform: uppercase; }
.ad-nav a { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 12px; color: var(--text-2); font-size: 14px; line-height: 1.3; text-decoration: none; }
.ad-nav a:hover { background: var(--surface-2); color: var(--text); }
.ad-nav a.on { background: var(--chip-on); color: var(--chip-on-fg); font-weight: 600; }
.ad-nav .icon { width: 16px; height: 16px; flex: none; }
.ad-tour { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 42px; border: 1px dashed var(--border-strong); border-radius: 14px; background: none; color: var(--brand); font: 600 13.5px var(--font); cursor: pointer; }
.ad-tour:hover { border-style: solid; background: var(--surface-2); }
.ad-tour .icon { width: 16px; height: 16px; }
.ad-main { display: grid; gap: 16px; min-width: 0; }

.ad-toc { position: sticky; top: 104px; display: grid; gap: 2px; padding-left: 16px; border-left: 1px solid var(--border); }
.ad-toc span { margin-bottom: 8px; color: var(--text-3); font: 600 11.5px var(--font); letter-spacing: .06em; text-transform: uppercase; }
.ad-toc a { position: relative; padding: 6px 0; color: var(--text-2); font-size: 13.5px; line-height: 1.35; text-decoration: none; }
.ad-toc a:hover { color: var(--text); }
.ad-toc a.on { color: var(--text); font-weight: 600; }
.ad-toc a.on::before { content: ""; position: absolute; left: -17px; top: 6px; bottom: 6px; width: 2px; border-radius: 2px; background: var(--leaf); }

/* The article */
.ad-doc { padding: 40px 48px 36px; min-width: 0; color: var(--text); font-size: 16px; line-height: 1.72; }
.ad-doc :deep(> *:first-child) { margin-top: 0; }
.ad-doc :deep(h2) { margin: 44px 0 14px; padding-top: 30px; border-top: 1px solid var(--border); font: 600 26px/1.2 var(--display); letter-spacing: -0.035em; scroll-margin-top: 110px; }
.ad-doc :deep(> h2:first-child) { padding-top: 0; border-top: 0; }
.ad-doc :deep(h3) { margin: 28px 0 10px; font: 600 19px/1.3 var(--display); letter-spacing: -0.02em; }
.ad-doc :deep(p) { max-width: 70ch; margin: 0 0 16px; }
.ad-doc :deep(strong) { font-weight: 600; }
.ad-doc :deep(a) { color: var(--brand); font-weight: 500; text-underline-offset: 3px; }
.ad-doc :deep(code) { padding: 1px 6px; border-radius: 6px; background: var(--surface-2); font: 13.5px var(--mono); overflow-wrap: anywhere; }

/* Steps */
.ad-doc :deep(ol) { max-width: 70ch; margin: 0 0 18px; padding: 0; list-style: none; counter-reset: step; }
.ad-doc :deep(ol > li) { position: relative; margin: 0; padding: 10px 0 10px 48px; counter-increment: step; }
.ad-doc :deep(ol > li + li) { border-top: 1px dashed var(--border); }
.ad-doc :deep(ol > li::before) { content: counter(step); position: absolute; left: 0; top: 9px; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: var(--chip-on); color: var(--chip-on-fg); font: 600 13.5px var(--display); }
.ad-doc :deep(ul) { max-width: 70ch; margin: 0 0 18px; padding: 0; list-style: none; }
.ad-doc :deep(ul > li) { position: relative; margin: 8px 0; padding-left: 22px; }
.ad-doc :deep(ul > li::before) { content: ""; position: absolute; left: 4px; top: .7em; width: 7px; height: 7px; border-radius: 50%; background: var(--leaf); }
.ad-doc :deep(li > p) { margin: 0; }

/* Call-outs from > quotes */
.ad-doc :deep(blockquote) { position: relative; max-width: 72ch; margin: 0 0 20px; padding: 16px 20px 16px 56px; border: 1px solid color-mix(in srgb, var(--leaf) 35%, var(--border)); border-radius: 18px; background: color-mix(in srgb, var(--leaf-soft) 70%, var(--surface)); }
.ad-doc :deep(blockquote::before) { content: "i"; position: absolute; left: 18px; top: 16px; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--leaf); color: #ffffff; font: 600 13px/1 var(--display); }
.ad-doc :deep(blockquote p) { margin: 0; }
.ad-doc :deep(blockquote p + p) { margin-top: 8px; }

/* Code */
.ad-doc :deep(pre) { position: relative; margin: 0 0 20px; padding: 18px 20px; border-radius: 18px; background: var(--deep); overflow-x: auto; }
.ad-doc :deep(pre code) { padding: 0; background: none; color: #f3f7ee; font-size: 13.5px; line-height: 1.6; white-space: pre; overflow-wrap: normal; }
.ad-doc :deep(.ad-copy) { position: absolute; top: 10px; right: 10px; padding: 4px 10px; border: 1px solid rgba(232, 246, 236, .2); border-radius: 8px; background: rgba(232, 246, 236, .06); color: rgba(232, 246, 236, .8); font: 600 11.5px var(--font); cursor: pointer; }
.ad-doc :deep(.ad-copy:hover) { color: #ffffff; }

/* Tables: full width, in their own frame */
.ad-doc :deep(.ad-table) { margin: 4px 0 24px; overflow-x: auto; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); }
.ad-doc :deep(.ad-table table) { width: 100%; min-width: 460px; border-collapse: collapse; font-size: 14.5px; line-height: 1.5; }
.ad-doc :deep(.ad-table th) { padding: 13px 18px; background: var(--surface-2); color: var(--text-2); font: 600 12.5px var(--font); letter-spacing: .03em; text-align: left; text-transform: uppercase; white-space: nowrap; }
.ad-doc :deep(.ad-table td) { padding: 13px 18px; border-top: 1px solid var(--border); vertical-align: top; }
.ad-doc :deep(.ad-table td:first-child) { color: var(--text); font-weight: 600; }
.ad-doc :deep(.ad-table tr:nth-child(even) td) { background: color-mix(in srgb, var(--surface-2) 45%, transparent); }
.ad-doc :deep(.ad-table td code) { white-space: nowrap; }

.ad-pager { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ad-pg { display: grid; gap: 4px; padding: 18px 22px; border: 1px solid var(--border); border-radius: 20px; background: var(--surface); color: var(--text); text-decoration: none; transition: border-color .2s, transform .2s; }
.ad-pg:hover { border-color: var(--border-strong); transform: translateY(-1px); color: var(--text); }
.ad-pg.next { text-align: right; }
.ad-pg small { color: var(--text-3); font-size: 12.5px; font-weight: 600; }
.ad-pg b { font: 600 17px var(--display); letter-spacing: -0.02em; }
.ad-foot { margin: 4px 0 0; color: var(--text-3); font-size: 13.5px; }

@media (max-width: 1280px) {
  .ad-grid { grid-template-columns: 230px minmax(0, 1fr); }
  .ad-toc { display: none; }
}
@media (max-width: 900px) {
  .ad-head { padding-block: 20px 22px; }
  .ad-grid { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .ad-nav { position: static; display: flex; gap: 6px; max-height: none; overflow-x: auto; padding-bottom: 4px; }
  .ad-group { display: contents; }
  .ad-group-h { display: none; }
  .ad-nav a, .ad-tour { flex: none; height: 40px; white-space: nowrap; border: 1px solid var(--border); }
  .ad-tour { padding: 0 14px; }
  .ad-doc { padding: 24px 18px; font-size: 15.5px; }
  .ad-doc :deep(h2) { font-size: 22px; }
  .ad-doc :deep(.ad-table) { margin-inline: -4px; }
}
@media (prefers-reduced-motion: reduce) {
  .ad-pg { transition: none; }
  .ad-pg:hover { transform: none; }
}
</style>
