// dist/seo-pages.json for explorer/lib/seo.js: src/seo-pages.json, and the app guide (src/appdocs) as plain HTML with the public
// Mainnet values, so that app.oys.bio/docs can be read without JavaScript. The page itself renders the same files (AppDocs.vue).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { fillDoc } from './src/lib/doc-values.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const VALUES = { NAME: 'OysBio Chain', CHAIN_ID: '69797', SYMBOL: 'OYS', BASE_SYMBOL: 'OYS', LP: 'OysBio DeFi LP (OYS-LP)', RPC_URL: 'https://rpc.oys.bio', PRIVATE_VAULT: '0x1a0f22d8bf6542006d4011925b016489992d2817', EXPLORER: 'https://explorer.oys.bio' };
const SITE = { trade: 'dex', swap: 'dex', bridge: 'dex', liquidity: 'dex', market: 'nft' };

export function guideHtml(name) {
  const file = name === 'private' ? 'shielded-mainnet' : name; // on Mainnet, as AppDocs.vue privateDoc()
  const md = fillDoc(fs.readFileSync(path.join(here, 'src/appdocs', file + '.md'), 'utf8').replace(/\r\n/g, '\n'), VALUES);
  if (/\{\{/.test(md)) throw new Error(`${file}.md has a value the build does not know`);
  const slug = (t) => t.toLowerCase().replace(/<[^>]+>|`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const renderer = new marked.Renderer();
  renderer.heading = ({ tokens, depth }) => {
    const text = tokens.map((x) => x.raw).join('');
    return `<h${depth} id="${slug(text)}">${marked.parseInline(text)}</h${depth}>`;
  };
  renderer.link = function ({ href, tokens }) {
    const text = this.parser.parseInline(tokens);
    const guide = /^([a-z-]+)(#[\w-]+)?$/.exec(href || '');
    const tool = /^\/([a-z]+)/.exec(href || '');
    const to = guide ? (guide[1] === 'start' ? '/docs' : '/docs/' + guide[1]) + (guide[2] || '') : tool && SITE[tool[1]] ? `https://${SITE[tool[1]]}.oys.bio${tool[1] === 'market' ? '/' : href}` : href;
    return `<a href="${to}">${text}</a>`;
  };
  return marked.parse(md, { renderer, gfm: true });
}

export function seoData() {
  const data = JSON.parse(fs.readFileSync(path.join(here, 'src/seo-pages.json'), 'utf8'));
  data.docs = Object.fromEntries(Object.values(data.pages.app).filter((e) => e.doc).map((e) => [e.doc, guideHtml(e.doc)]));
  return data;
}

export function seoPages() {
  return { name: 'oysbio-seo-pages', apply: 'build', generateBundle() { this.emitFile({ type: 'asset', fileName: 'seo-pages.json', source: JSON.stringify(seoData()) }); } };
}
