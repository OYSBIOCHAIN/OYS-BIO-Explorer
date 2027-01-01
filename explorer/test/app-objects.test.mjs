// The four platforms on the home page of app.oys.bio (web/src/lib/app-objects.js, components/AppPlatform.vue, pages/AppHome.vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { OBJECTS, objectOf, plan } from '../web/src/lib/app-objects.js';
import { SPOTS, spotOf } from '../web/src/lib/spot-objects.js';
const src = (p) => fs.readFileSync(new URL('../web/src/' + p, import.meta.url), 'utf8');
const home = src('pages/AppHome.vue'), platform = src('components/AppPlatform.vue'), sign = src('components/AppSign.vue');
const ROWS = ['trade', 'swap', 'bridge', 'liquidity', 'market', 'earn', 'mining', 'staking', 'multisig', 'multisend', 'token', 'meme', 'nft', 'lock', 'portfolio', 'airdrop', 'revoke', 'supply', 'faucet', 'private', 'private-pool', 'privacy'];

test('every app of the list has an object and a sign of its own', () => {
  for (const k of ROWS) {
    assert.ok(home.includes(`key: '${k}'`), `${k} is in the list`);
    assert.ok(OBJECTS.includes(k), `${k} has an object`);
    assert.match(sign, new RegExp(`^ {2}'?${k}'?: `, 'm'), `${k} has a sign`);
    for (const wide of [false, true]) { const o = objectOf(k, wide); assert.ok(o.thing.length > 3); assert.doesNotMatch(JSON.stringify(o), /NaN|undefined|Infinity/); }
  }
});
test('on a platform no two apps share a place, however many there are; an odd list gives its first app two places', () => {
  for (let n = 1; n <= 8; n++) {
    const keys = ROWS.slice(0, n), p = plan(keys);
    assert.deepEqual(p.cells.map((c) => c.key).sort(), [...keys].sort());
    assert.equal(new Set(p.cells.map((c) => `${c.x}|${c.y}`)).size, n);
    assert.deepEqual(p.cells.filter((c) => c.wide).map((c) => c.key), n % 2 && n > 1 ? [keys[0]] : []);
    assert.deepEqual(p.cells.map((c) => c.far), p.cells.map((c) => c.far).sort((a, b) => a - b), 'drawn from the back to the front');
    for (const c of p.cells) assert.ok(c.x > p.box[0] && c.x < p.box[0] + p.box[2] && c.y > p.box[1] && c.y < p.box[1] + p.box[3]);
  }
});
test('the drawing is for the eye only and stands still by itself; the list is what the keyboard and a screen reader use', () => {
  assert.match(home, /<div class="gp-v" aria-hidden="true">/);
  assert.match(home, /class="ga-r"[^>]*:data-test="r\.hook" :aria-label="say\(r\)"/);
  assert.doesNotMatch(platform + src('lib/app-objects.js'), /requestAnimationFrame|setInterval|@keyframes|<text|v-html|fetch\(/);
  assert.match(platform, /prefers-reduced-motion: reduce/);
});
test('a page that needs no wallet opens at once from the app home, the others connect first', () => {
  assert.match(home, /if \(acct\.value \|\| !needsWallet\(a\.to\.split\(\/\[\/\?#\]\/\)\[1\]\)\) return router\.push\(a\.to\);/);
  assert.equal('/bridge?x=1'.split(/[/?#]/)[1], 'bridge');
});

// The drawings beside page titles and in quiet states (web/src/components/AppSpot.vue, lib/spot-objects.js).
const root = new URL('../web/src/', import.meta.url);
const files = fs.readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.vue'));

test('every drawing a page asks for exists', () => {
  const asked = new Set();
  for (const f of files) for (const [tag] of src(f).matchAll(/<(?:Spot|PageHead|ErrorState)\s[^>]*/g)) {
    for (const [, k] of tag.matchAll(/\s(?:k|art)="([a-z-]+)"/g)) asked.add(k);
    for (const [, x] of tag.matchAll(/\s:(?:k|art)="([^"]*)"/g)) for (const [, k] of x.matchAll(/[?:] '([a-z-]+)'/g)) asked.add(k);
  }
  assert.ok(asked.size > 15);
  for (const k of asked) assert.ok(SPOTS.includes(k), k);
  for (const k of ['token', 'meme', 'nft', 'lock']) assert.ok(SPOTS.includes(k), `Studio shows ${k} when it is made`);
});
test('an object is made of plain paths, once', () => {
  for (const k of SPOTS) { const o = spotOf(k); assert.ok(o.thing.length > 3, k); assert.doesNotMatch(JSON.stringify(o), /NaN|undefined|Infinity/); assert.equal(spotOf(k), o); }
});
test('it is for the eye only, holds no word, and stands still for a visitor who asked for less motion', () => {
  const v = src('components/AppSpot.vue'), all = v + src('lib/spot-objects.js');
  assert.match(v, /aria-hidden="true" focusable="false"/);
  assert.doesNotMatch(all, /requestAnimationFrame|setInterval|<text|v-html|fetch\(/);
  const [still, moving] = v.split('@media (prefers-reduced-motion: no-preference)');
  assert.doesNotMatch(still.slice(still.indexOf('<style')), /animation:/);
  assert.match(moving, /animation: as-round/);
});
