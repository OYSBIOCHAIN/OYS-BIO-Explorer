// The web app is built from explorer/web alone (the build box on Validator 2, the public repository's CI), so nothing it
// imports at build time may come from outside that folder: an import.meta.glob that reaches out finds no file there and
// the page is built empty, without an error. That happened to the Developers page until 22 December 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const SRC = path.join(WEB, 'src');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? files(p) : /\.(vue|js|mjs|ts)$/.test(e.name) ? [p] : [];
});

test('every import.meta.glob of the web app stays inside explorer/web', () => {
  const globs = [];
  for (const f of files(SRC)) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/import\.meta\.glob\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/g)) {
      for (const g of m[1].match(/'[^']*'|"[^"]*"/g)) {
        const pattern = g.slice(1, -1);
        if (!pattern.startsWith('.')) continue;
        const target = path.resolve(path.dirname(f), pattern.replace(/[*{].*$/, ''));
        globs.push(path.relative(WEB, f));
        assert.ok(!path.relative(WEB, target).startsWith('..'), `${path.relative(WEB, f)}: ${pattern} leaves explorer/web`);
      }
    }
  }
  assert.ok(globs.includes(path.join('src', 'pages', 'Developers.vue')), 'the Developers page was checked');
});

test('the Developers page has a non-empty page for every entry of its menu', () => {
  const vue = fs.readFileSync(path.join(SRC, 'pages', 'Developers.vue'), 'utf8');
  const menu = [...vue.slice(vue.indexOf('const DOCS = ['), vue.indexOf('];', vue.indexOf('const DOCS = ['))).matchAll(/\['([a-z-]+)', '/g)].map((m) => m[1]);
  assert.deepEqual(menu, ['index', 'rpc', 'deploy', 'api', 'sdk', 'wallets']);
  for (const k of menu) {
    const md = fs.readFileSync(path.join(SRC, 'developers', `${k}.md`), 'utf8');
    assert.ok(md.length > 500 && /^# /m.test(md), `developers/${k}.md is empty or has no title`);
  }
});
