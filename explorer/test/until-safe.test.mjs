// The pages of a block and of a transaction read themselves again until they are safe (web/src/lib/until-safe.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (f) => fs.readFileSync(fileURLToPath(new URL(`../web/src/${f}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
/** The module with a made-up Vue, store, clock and document. */
function make(first) {
  const s = { blocks: new Set(), up: [], down: [], ticks: [], shown: new Set(), reads: 0, cleared: 0 }, store = { connected: true, liveBlock: null }, document = { hidden: false, addEventListener: (_, f) => s.shown.add(f), removeEventListener: (_, f) => s.shown.delete(f) };
  const code = src('lib/until-safe.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const m = new Function('onMounted', 'onUnmounted', 'onBlock', 'store', 'setInterval', 'clearInterval', 'document', `${code}\nreturn { untilSafe, onTop };`)((f) => s.up.push(f), (f) => s.down.push(f), (f) => { s.blocks.add(f); return () => s.blocks.delete(f); }, store, (f) => { s.ticks.push(f); return 1; }, () => { s.cleared++; }, document);
  const page = { data: { value: first }, loading: { value: false }, reload: async () => { s.reads++; if (s.next) page.data.value = s.next(s.reads); } };
  const turn = () => new Promise((r) => setImmediate(r));
  return { ...m, s, store, document, page, block: async () => { for (const f of s.blocks) f({}); await turn(); }, tick: async () => { for (const f of s.ticks) f(); await turn(); }, show: async () => { for (const f of s.shown) f(); await turn(); }, mount: () => s.up.forEach((f) => f()), leave: () => s.down.forEach((f) => f()) };
}
const waits = (x) => !!x.finality && !x.finality.safe, block = (safe, hash = '0xa') => ({ hash, finality: { safe } });

test('a block that is not safe yet is read with every new block, and never again once it is safe', async () => {
  const p = make(block(false)); p.untilSafe(p.page, waits); p.mount(); p.s.next = (n) => block(n >= 3);
  for (let i = 0; i < 6; i++) await p.block();
  assert.equal(p.s.reads, 3); assert.equal(p.page.data.value.finality.safe, true);
  p.leave(); assert.equal(p.s.blocks.size + p.s.shown.size, 0); assert.equal(p.s.cleared, 1);
});

test('a safe block, a page that still loads, and a hidden tab are not read; back on the tab it is read at once', async () => {
  const a = make(block(true)); a.untilSafe(a.page, waits); a.mount(); await a.block(); await a.show(); assert.equal(a.s.reads, 0);
  const b = make(block(false)); b.untilSafe(b.page, waits); b.mount(); b.page.loading.value = true; await b.block(); assert.equal(b.s.reads, 0);
  b.page.loading.value = false; b.document.hidden = true; await b.block(); assert.equal(b.s.reads, 0); b.document.hidden = false; await b.show(); assert.equal(b.s.reads, 1);
});

test('without the live connection the clock takes over, and a long wait asks less often', async () => {
  const p = make(block(false)); p.untilSafe(p.page, waits); p.mount(); await p.tick(); assert.equal(p.s.reads, 0, 'the live connection works'); p.store.connected = false; await p.tick(); assert.equal(p.s.reads, 1);
  for (let i = 0; i < 99; i++) await p.block(); assert.equal(p.s.reads, 46, '40, then the blocks 50, 60 … 100');
  p.page.data.value = block(false, '0xb'); await p.block(); assert.equal(p.s.reads, 47, 'another block begins anew');
});

test('blocks on top grow with the live head and never shrink; both pages use it', () => {
  const p = make(null); assert.equal(p.onTop(100, 2), 2); p.store.liveBlock = 105; assert.equal(p.onTop(100, 2), 5); assert.equal(p.onTop(100, 9), 9); assert.equal(p.onTop(200, 0), 0);
  for (const f of ['pages/Block.vue', 'pages/Tx.vue']) { assert.match(src(f), /untilSafe\(page, \(x\) => /); assert.match(src(f), /group\(onTop\(/); }
  assert.match(src('pages/Tx.vue'), /x\.block == null \|\|/, 'a transaction that is not in a block yet is read too');
});
