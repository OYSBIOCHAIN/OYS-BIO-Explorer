// The floor behind the first screen of app.oys.bio (web/src/lib/app-ground.js, pages/AppHome.vue): the promises that a picture does not show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = (p) => fs.readFileSync(new URL('../web/src/' + p, import.meta.url), 'utf8');
const home = src('pages/AppHome.vue'), ground = src('lib/app-ground.js');

test('the first paint does not wait for the floor, and the film is gone', () => {
  assert.match(home, /import\('\.\.\/lib\/app-ground\.js'\)\.then/, 'loaded after the page is mounted');
  assert.doesNotMatch(home, /^import .*app-ground/m);
  assert.doesNotMatch(home, /rings\.(mp4|webp)|<video/);
});
test('it is a picture for the eye only: nothing to read, nothing to click, nothing asked from the network', () => {
  assert.match(home, /<div ref="groundEl" class="ag" aria-hidden="true" \/>/);
  assert.match(home, /\.ag \{[^}]*pointer-events: none/);
  assert.doesNotMatch(ground, /fillText|strokeText|fetch\(|WebSocket|innerHTML/);
});
test('the clock rests: hidden tab, off the screen, reduced motion, data saving, and after leaving the page', () => {
  assert.match(ground, /const may = \(\) => !dead && seen && !document\.hidden && !still\(\);/);
  assert.match(ground, /prefers-reduced-motion: reduce/);
  assert.match(ground, /saveData/);
  assert.match(home, /onBeforeUnmount\(\(\) => \{ gone = true; offBlock\(\); if \(floor\) floor\.remove\(\);/);
  // one picture of the clock writes nothing to the page and measures nothing in it
  const tick = ground.slice(ground.indexOf('  function light('), ground.indexOf('  const paint =')) + ground.slice(ground.indexOf('  function tick('), ground.indexOf('  const go ='));
  assert.ok(tick.length > 800);
  assert.doesNotMatch(tick, /\.style|classList|getBoundingClientRect|offset(Width|Height|Top)|client(Width|Height)/);
});
