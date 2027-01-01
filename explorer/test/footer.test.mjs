// The footer of explorer, app, dex and nft.oys.bio: the shared map, the same one oys.bio has, and no second footer beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHAIN, MAIL, SITES, SLOGAN, footerGroups } from '../web/src/lib/footer-links.js';
import { CODE } from '../web/src/lib/code-links.js';

const at = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const read = (p) => fs.readFileSync(at(p), 'utf8').replace(/\r\n/g, '\n');

test('oys.bio carries the same map and the same look', (t) => {
  if (!fs.existsSync(at('../website/src/site/footer-links.js'))) return t.skip('website/ is not next to this folder');
  assert.equal(read('../website/src/site/footer-links.js'), read('web/src/lib/footer-links.js'));
  assert.equal(read('../website/src/site/footer.css'), read('web/src/styles/footer.css'));
});

test('both shells use the shared footer and nothing else', () => {
  assert.match(read('web/src/App.vue'), /<SiteFooter :site="dex \? 'dex' : app \? 'app' : 'explorer'" \/>/);
  assert.match(read('web/src/nft/NftApp.vue'), /<SiteFooter site="nft">/);
  assert.match(read('web/src/airdrop/AirdropApp.vue'), /<SiteFooter site="airdrop" :inert="!!gate \|\| touring">/);
  for (const f of ['web/src/App.vue', 'web/src/nft/NftApp.vue', 'web/src/airdrop/AirdropApp.vue']) assert.doesNotMatch(read(f), /<footer/);
  for (const f of ['app', 'oysbio', 'night']) assert.doesNotMatch(read(`web/src/styles/${f}.css`), /footer\.site|\.foot-(row|cols|base|mark)/);
});

test('every link stays on the network of the visitor, none twice', () => {
  const pages = new Set([...read('web/src/router.js').matchAll(/path: '(\/[a-z]*)/g)].map((m) => m[1]));
  for (const s of ['explorer', 'app', 'dex', 'nft', 'airdrop']) for (const testnet of [false, true]) {
    assert.ok(SITES[s]);
    const links = footerGroups(s, { testnet }).flatMap((g) => g.links);
    assert.equal(new Set(links.map((l) => l.href)).size, links.length);
    for (const l of links) {
      const m = /^https:\/\/(app|dex|nft|explorer|explorer-testnet)\.oys\.bio(\/testnet)?(\/[a-z]*)/.exec(l.href);
      if (!m) continue;
      assert.ok(pages.has(m[3]), `${l.href} is no page of the router`);
      assert.equal(!!m[2] || m[1] === 'explorer-testnet', testnet, l.href);
    }
  }
});

test('the slogan stands once, above the year', () => {
  assert.equal(SLOGAN, '$OYS - Powering a healthier world');
  assert.equal(read('web/src/components/SiteFooter.vue').split('{{ SLOGAN }}').length, 2);
  for (const s of ['explorer', 'app', 'dex', 'nft', 'airdrop']) assert.ok(!SITES[s].say.join(' ').includes('healthier'), s);
});

test('the words about the network and the addresses stay as they are', () => {
  const src = read('web/src/components/SiteFooter.vue') + read('web/src/lib/footer-links.js');
  assert.match(src, /is the public test network of OysBio Chain\. Its coin, \{\{ sym \}\}, has no value and the network may be reset\./);
  assert.match(src, /OysBio Chain is an EVM-compatible Proof of Authority network\. \$OYS is its native coin, used for network fees and OysBio services\./);
  assert.match(src, /Chain ID \{\{ chainId \}\}\{\{ testnet \? ' · Testnet' : '' \}\}/);
  assert.match(read('web/src/nft/NftApp.vue'), /This is the test network: NFTs and \{\{ sym\(\) \}\} here have no value, and it may be reset\./);
  assert.deepEqual(MAIL, { contact: CODE.contact, security: CODE.security });
  assert.deepEqual([CHAIN.mainnet.id, CHAIN.testnet.id], [69797, 69798]);
});
