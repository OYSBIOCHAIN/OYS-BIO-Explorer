// The announced rule for free names stands wherever a free name can be moved, listed or bought, and never beside a bought one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { freeRule, nameShown } from '../web/src/nft/name-shown.js';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const free = { held: true, kind: 'Free', status: 'active', expiry: 1830000000, at: 1798000000, mintBlock: 5, keepFee: '1000', registrantOnly: true };

test('the rule says from when, for which wallet and what makes the name work again', () => {
  assert.match(freeRule(), /^From 4 January 2027 at the earliest, a free name works only in the wallet that registered it\./);
  assert.match(freeRule('1,000 tOYS'), /moved or sold, it stops working until its new holder makes it permanent for 1,000 tOYS, paid once\.$/);
});
test('the Market page gives it for a free name only', () => {
  assert.equal(nameShown(free, 'OYS').rule, freeRule('1,000 OYS'));
  for (const k of [undefined, { error: 'x' }, { ...free, held: false }, { ...free, kind: 'Bought', permanent: true }]) assert.equal(nameShown(k).rule, undefined);
  assert.match(read('web/src/pages/Market.vue'), /v-if="shown\(l\)\.rule" data-test="mk-name-rule"/);
});
test('the names page, the NFT page and the checkout show it', () => {
  const names = read('web/src/pages/Names.vue');
  assert.match(names, /!forever\(x\)\)" class="nm-warn" data-test="names-transfer-rule">\{\{ freeRule\(price\) \}\}/, 'before a free name is moved');
  assert.match(names, /data-test="names-received-free">.*\{\{ freeRule\(price\) \}\}<\/span>/, 'beside a free name that was received');
  assert.match(names, /data-test="names-free-rule">.*https:\/\/oys\.bio\/announcements/);
  assert.match(read('web/src/nft/components/NBuy.vue'), /v-if="kind && kind\.kind === 'Free'" class="pg-small" data-test="n-name-rule"/);
  assert.match(read('web/src/nft/pages/Item.vue'), /v-if="freeName" class="pg-small" data-test="n-name-rule"/);
});

test('a late answer for the account before is dropped on the Market page and on an NFT account page', async () => {
  const cut = (f, from) => { const s = read(f); const i = s.indexOf(from); return s.slice(i, s.indexOf('\n}\n', i) + 2); };
  const run = async (code, name, scope, change) => {
    let give;
    const fn = new Function(...Object.keys(scope), 'api', `${code}\nreturn ${name};`)(...Object.values(scope), () => new Promise((r) => { give = r; }));
    const p = fn();
    change();
    give({ nfts: [], late: true });
    await p;
  };
  const wallet = { account: '0xa' }, held = { value: 'new' };
  const scope = { wallet, held, info: { value: { enabled: true } }, loadMedia() {} };
  const market = cut('web/src/pages/Market.vue', 'async function loadHeld() {');
  await run(market, 'loadHeld', scope, () => { wallet.account = '0xb'; });
  assert.equal(held.value, 'new');
  await run(market, 'loadHeld', scope, () => {});
  assert.equal(held.value.late, true);
  const who = { value: '0xa' }, data = { value: null }, err = { value: '' };
  const account = cut('web/src/nft/pages/Account.vue', 'async function load() {');
  await run(account, 'load', { who, data, err }, () => { who.value = '0xb'; });
  assert.equal(data.value, null);
  await run(account, 'load', { who, data, err }, () => {});
  assert.equal(data.value.late, true);
});
