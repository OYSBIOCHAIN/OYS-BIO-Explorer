// Owner, 28 December 2026: the supply opens without a wallet, and the replaced names collection is not on the NFT home page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
test('the supply page needs no wallet', () => {
  const net = src('web/src/lib/net.js');
  for (const s of ['APP_PAGES', 'OPEN_PAGES']) assert.match(net, new RegExp(`export const ${s} = new Set\\(\\[[^\\]]*'supply'`));
  assert.doesNotMatch(src('web/src/pages/Supply.vue'), /wallet\.js|sendTransaction|signMessage/, 'it only reads');
});
test('only replaced contracts of OysBio are kept off the NFT home page, never the one in use', () => {
  const reg = JSON.parse(src('../chain/mainnet/contracts.json')), text = JSON.stringify(reg).toLowerCase();
  const names = Object.values(reg).flatMap((v) => (v && typeof v === 'object' ? [v, ...Object.values(v)] : [])).find((v) => v && Array.isArray(v.previous) && v.previous.some((p) => p.version === '1.5.0' && /^0xc9f1/i.test(p.address)));
  assert.ok(names, 'the names contract is in the list of contracts');
  const retired = [...src('web/src/nft/lib.js').match(/RETIRED = new Set\(\[([^\]]*)\]/)[1].matchAll(/0x[0-9a-f]{40}/g)].map((m) => m[0]);
  assert.ok(retired.length > 0);
  for (const a of retired) { assert.ok(text.includes(a)); assert.ok(names.previous.some((p) => p.address.toLowerCase() === a)); assert.notEqual(String(names.address).toLowerCase(), a); }
  assert.match(src('web/src/nft/pages/Home.vue'), /const ranked = computed\(\(\) => \(market\.collections \|\| \[\]\)\.filter\(\(c\) => !RETIRED\.has\(c\.address\)\)\.sort\(/);
  assert.doesNotMatch(src('web/src/nft/pages/Collections.vue'), /RETIRED/, 'the full list still has it');
});
