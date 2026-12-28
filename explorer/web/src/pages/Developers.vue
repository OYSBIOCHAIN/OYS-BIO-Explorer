<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { marked } from 'marked';
import Icon from '../components/Icon.vue';
import { PageHead } from '../components/Ui.js';
import { net } from '../lib/net.js';
import { store, copy } from '../lib/store.js';
import { fillDoc } from '../lib/doc-values.js';

// The pages live inside the web folder: a build that gets only explorer/web (the build box, the public repository) has them too.
// They were outside it until 22 December 2026, and builds made from explorer/web alone showed an empty page.
const files = import.meta.glob('../developers/*.md', { query: '?raw', import: 'default', eager: true });
const DOCS = [
  ['index', 'Overview'],
  ['rpc', 'JSON-RPC'],
  ['deploy', 'Deploying contracts'],
  ['api', 'Explorer API'],
  ['sdk', 'SDK'],
  ['wallets', 'Wallet integration'],
];
const source = (k) => files[`../developers/${k}.md`] || '';
const route = useRoute();
const router = useRouter();
const doc = computed(() => (DOCS.some(([k]) => k === route.params.doc) ? route.params.doc : 'index'));
const title = computed(() => (DOCS.find(([k]) => k === doc.value) || DOCS[0])[1]);

const values = computed(() => {
  const n = store.stats ? store.stats.network : null;
  const explorer = location.origin + net.path;
  const rpc = n ? n.publicRpcUrl : '';
  let ws = '';
  try {
    const u = new URL(rpc);
    if (/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && u.port) ws = `ws://${u.hostname}:${Number(u.port) + 1}`;
    else ws = rpc.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
  } catch {}
  return {
    NETWORK: net.key || 'mainnet', NAME: n ? n.name : 'OysBio Chain', CHAIN_ID: n ? String(n.chainId) : '', CHAIN_ID_HEX: n ? n.chainIdHex : '',
    SYMBOL: n ? n.symbol : 'OYS', RPC_URL: rpc, WS_URL: ws, EXPLORER: explorer, API: explorer + '/api',
  };
});

const renderer = new marked.Renderer();
renderer.link = function ({ href, title: t, tokens }) {
  const text = this.parser.parseInline(tokens);
  const m = /^([a-z-]+)(#[\w-]+)?$/.exec(href || '');
  if (m && (DOCS.some(([k]) => k === m[1]) || m[1] === 'faucet')) {
    const to = m[1] === 'faucet' ? '/faucet' : `/developers/${m[1]}`;
    return `<a href="${net.path}${to}${m[2] || ''}" data-route="${to}${m[2] || ''}">${text}</a>`;
  }
  if (/^\/[a-z]/.test(href || '')) return `<a href="${net.path}${href}" data-route="${href}">${text}</a>`;
  return `<a href="${href}" target="_blank" rel="noopener"${t ? ` title="${t}"` : ''}>${text}</a>`;
};
renderer.heading = ({ tokens, depth }) => {
  const text = tokens.map((x) => x.raw).join('');
  const id = text.toLowerCase().replace(/<[^>]+>|`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `<h${depth} id="${id}">${marked.parseInline(text)}</h${depth}>`;
};
const html = computed(() => {
  // every value HTML-escaped, and only plain ones; others keep the built-in text (AW1)
  const md = fillDoc(source(doc.value), values.value, { NETWORK: 'mainnet', NAME: 'OysBio Chain', SYMBOL: 'OYS' });
  return marked.parse(md.replace(/^# .*\n/, ''), { renderer, gfm: true });
});

const body = ref(null);
function onClick(e) {
  const a = e.target.closest('a[data-route]');
  if (a) {
    e.preventDefault();
    router.push(a.getAttribute('data-route'));
    return;
  }
  const b = e.target.closest('button.dv-copy');
  if (b) copy(b.parentElement.querySelector('code').innerText);
}
async function decorate() {
  await nextTick();
  if (!body.value) return;
  for (const pre of body.value.querySelectorAll('pre')) {
    if (pre.querySelector('.dv-copy')) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dv-copy';
    b.textContent = 'Copy';
    pre.appendChild(b);
  }
  // phones show a wide table as one block per row: every cell then needs the name of its column
  for (const t of body.value.querySelectorAll('table')) {
    const heads = [...t.querySelectorAll('thead th')].map((x) => x.textContent.trim());
    if (heads.length < 3) continue;
    for (const tr of t.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => { if (i && heads[i]) td.dataset.l = heads[i]; });
  }
  if (route.hash) document.getElementById(route.hash.slice(1))?.scrollIntoView();
}
watch(html, decorate);
onMounted(decorate);
</script>

<template>
  <div>
    <PageHead :art="doc === 'index' ? 'developers' : ''" :crumbs="doc === 'index' ? ['Developers'] : [{ to: '/developers', label: 'Developers' }, title]" :title="doc === 'index' ? 'Build on OysBio Chain' : title" />
    <div class="wrap dv-grid">
      <nav class="dv-nav" aria-label="Developer docs">
        <RouterLink v-for="[k, label] in DOCS" :key="k" :to="k === 'index' ? '/developers' : `/developers/${k}`" :class="{ on: doc === k }">{{ label }}</RouterLink>
        <RouterLink to="/faucet"><Icon name="download" />Testnet faucet</RouterLink>
        <RouterLink to="/verify"><Icon name="badgeCheck" />Verify a contract</RouterLink>
      </nav>
      <article ref="body" class="card dv-doc" @click="onClick" v-html="html" />
    </div>
  </div>
</template>

<style scoped>
.dv-grid { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 20px; align-items: start; }
.dv-nav { position: sticky; top: 84px; display: grid; gap: 2px; }
.dv-nav a { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 8px; color: var(--text-2); font-size: var(--fs-small); text-decoration: none; }
.dv-nav a:hover { background: var(--surface-2); color: var(--text); }
.dv-nav a.on { background: var(--brand-soft); color: var(--brand); font-weight: 600; }
.dv-nav .icon { width: 15px; height: 15px; }
.dv-doc { padding: 26px 30px; min-width: 0; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--text); }
.dv-doc :deep(h2) { font: 600 var(--fs-h3)/var(--lh-h3) var(--display); margin: 30px 0 10px; }
.dv-doc :deep(h2:first-child), .dv-doc :deep(p:first-child) { margin-top: 0; }
.dv-doc :deep(h3) { font: 600 var(--fs-body)/var(--lh-body) var(--display); margin: 22px 0 8px; }
.dv-doc :deep(p), .dv-doc :deep(ul), .dv-doc :deep(ol) { margin: 0 0 12px; max-width: 78ch; }
.dv-doc :deep(li) { margin: 4px 0; }
.dv-doc :deep(a) { color: var(--brand); }
.dv-doc :deep(code) { font: var(--fs-mono) var(--mono); background: var(--surface-2); padding: 1px 5px; border-radius: 5px; overflow-wrap: anywhere; }
.dv-doc :deep(pre) { position: relative; margin: 0 0 16px; padding: 14px 16px; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--border); overflow-x: auto; }
.dv-doc :deep(pre code) { background: none; padding: 0; font-size: var(--fs-mono); line-height: var(--lh-mono); overflow-wrap: normal; white-space: pre; }
.dv-doc :deep(.dv-copy) { position: absolute; top: 8px; right: 8px; font: 600 var(--fs-label) var(--body); padding: 3px 9px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--text-2); cursor: pointer; opacity: .8; }
.dv-doc :deep(.dv-copy:hover) { opacity: 1; color: var(--text); }
.dv-doc :deep(table) { display: block; overflow-x: auto; border-collapse: collapse; margin: 0 0 16px; font-size: var(--fs-small); max-width: 100%; }
/* Cells wrap inside the card (the app's data tables are nowrap); a minimum width keeps short labels on one line. */
.dv-doc :deep(th), .dv-doc :deep(td) { border: 1px solid var(--border); padding: 7px 10px; text-align: left; vertical-align: top; white-space: normal; min-width: 12ch; }
.dv-doc :deep(th) { background: var(--surface-2); font-weight: 600; }
/* On a phone the Copy button has a line of its own above the code, so it never covers the command. */
@media (max-width: 720px) {
  .dv-doc.dv-doc.dv-doc :deep(pre) { padding-top: 58px; }
  .dv-doc.dv-doc.dv-doc :deep(.dv-copy) { min-height: 40px; padding: 0 16px; }
}
@media (max-width: 860px) {
  .dv-grid { grid-template-columns: 1fr; }
  .dv-nav { position: static; display: flex; flex-wrap: wrap; gap: 6px; }
  .dv-doc { padding: 18px 16px; }
}
</style>
