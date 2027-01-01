// The GHAI logo in the bars of explorer, app, dex and nft.oys.bio: next to the brand, to oys.bio/ghai, with one heartbeat.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const read = (p) => fs.readFileSync(at(p), 'utf8').replace(/\r\n/g, '\n');
const link = read('web/src/components/GhaiLink.vue'), css = read('web/src/styles/ghai-button.css');

test('both shells carry it once, right after the brand', () => {
  for (const f of ['web/src/App.vue', 'web/src/nft/NftApp.vue', 'web/src/airdrop/AirdropApp.vue']) {
    assert.equal(read(f).split('<GhaiLink />').length, 2, f);
    assert.match(read(f), /<span class="brand-label">[^\n]*<\/span>\n      <\/RouterLink>\n      <GhaiLink \/>\n/, f);
  }
});

test('it leads to the GHAI page and has a name', () => {
  assert.match(link, /<a class="gh-btn" href="https:\/\/oys\.bio\/ghai" aria-label="GHAI, Global Health Access Initiative"/);
  assert.doesNotMatch(link, / style=/);
});

test('the beat runs only for visitors who did not ask for less motion', () => {
  const a = css.indexOf('@media (prefers-reduced-motion: no-preference) {'), b = css.indexOf('\n}\n', a);
  assert.ok(a > 0);
  assert.match(css.slice(a, b), /\.gh-mark \{ animation: gh-beat 1s /);
  assert.doesNotMatch(css.slice(0, a) + css.slice(b) + link.slice(link.indexOf('<style>')), /animation/);
});

test('drawing and rhythm are those of oys.bio', async (t) => {
  if (!fs.existsSync(at('../website/src/site/ghai/mark.js'))) return t.skip('website/ is not next to this folder');
  assert.equal(css, read('../website/src/site/ghai/button.css'));
  const { GATE, SPARK, WORD, BUTTON } = await import(new URL('../../website/src/site/ghai/mark.js', import.meta.url));
  for (const s of [`d="${GATE}"`, `d="${SPARK}"`, `d="${WORD}"`, `viewBox="${BUTTON.gate}"`, `viewBox="${BUTTON.word}"`, `href="${BUTTON.page}"`, `aria-label="${BUTTON.label}"`]) assert.ok(link.includes(s), s);
});
