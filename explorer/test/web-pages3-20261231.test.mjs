// Pages: figures that belong to another window, market or account, values that are no longer read, and calls that move no coins.
// The script part of each page runs with the real Vue and made-up answers of the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as format from '../web/src/lib/format.js';
import * as folio from '../web/src/lib/portfolio-core.js';
import * as outcome from '../web/src/lib/tx-outcome.js';

const SRC = process.env.PAGES_SRC ? new URL(process.env.PAGES_SRC) : new URL('../web/src/', import.meta.url);
const read = (f) => fs.readFileSync(fileURLToPath(new URL(f, SRC)), 'utf8').replace(/\r\n/g, '\n');
const need = createRequire(new URL('../web/package.json', import.meta.url));
const { ref, reactive, computed, watch, nextTick } = need('vue');
const { parse, compileScript, compileTemplate } = need('vue/compiler-sfc');
const NIGHT = { ref, reactive, computed, watch, nextTick, watchEffect: () => {}, defineAsyncComponent: () => null, onMounted: () => {}, onBeforeUnmount: () => {} };

// the names a page declares, after its imports are taken from `give` (what is not given is an empty function)
function run(file, give, wanted) {
  const code = /<script setup>\n([\s\S]*?)<\/script>/.exec(read(file))[1];
  const names = [];
  const body = code.replace(/^import\s+'[^']+';$/gm, '').replace(/import\.meta\.url/g, "''").replace(/^import\s+([\s\S]*?)\s+from\s+'[^']+';$/gm, (_, what) => { for (const n of what.replace(/[{}]/g, ',').split(',')) { const x = n.trim().split(/\s+as\s+/).pop(); if (x) names.push(x); } return ''; });
  const all = { ...Object.fromEntries(names.map((n) => [n, () => {}])), ...NIGHT, ...give };
  const have = wanted.filter((w) => new RegExp(`(?:const|let|function) ${w}\\b`).test(body));
  return new Function(...Object.keys(all), `${body}\nreturn { ${have.join(', ')} };`)(...Object.values(all));
}
const later = () => { const p = {}; p.promise = new Promise((ok, no) => { p.ok = ok; p.no = no; }); return p; };
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const live = { document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }, setInterval: () => 0, clearInterval: () => {}, location: { host: 'x' } };

test('Stats: figures keep the name of their own window', async () => {
  const route = reactive({ query: { days: '30' } });
  const asks = {};
  const page = run('pages/Stats.vue', { ...live, useRoute: () => route, useRouter: () => ({}), NO_ANSWER: /^never$/, api: (p) => (asks[p.split('=')[1]] = later()).promise }, ['load', 's', 'winText', 'failed', 'loading']);
  const first = page.load();
  route.query = { days: '7' };
  await nextTick(); // the page asks for the new window
  asks[7].ok({ window: '7', network: {}, sums: {}, totals: {}, daily: [] });
  await settle();
  asks[30].ok({ window: '30', network: {}, sums: {}, totals: {}, daily: [] });
  await first;
  assert.equal(page.s.value.window, '7', 'the late answer of the window before is dropped');
  route.query = { days: 'all' };
  await nextTick();
  asks.all.no(new Error('busy'));
  await settle();
  assert.equal(page.failed.value, true);
  assert.equal(page.winText.value, 'last 7 days', 'the figures are still those of 7 days');
});

test('Trade: a chart and trades are never shown under the name of another market', async () => {
  const pair = (address) => ({ address, base: 'b', quote: 'q', liquidityUsd: 1 });
  const dex = reactive({ info: { enabled: true, pairs: [pair('0xa'), pair('0xb')] } });
  let down = false;
  const page = run('pages/Trade.vue', { ...live, dex, useRoute: () => ({ query: {} }), useRouter: () => ({ replace() {} }), wallet: { account: '' }, net: { list: [] }, isTestnet: () => false,
    api: async (p) => { if (down) throw new Error('busy'); return p.includes('candles') ? { candles: [{ c: 1 }] } : { trades: [{ tx: '0x1' }] }; } }, ['pairAddr', 'candles', 'trades', 'loadMarket', 'chartNow', 'tradesNow']);
  page.pairAddr.value = '0xa';
  await settle();
  assert.equal(page.candles.value.length, 1);
  assert.equal(page.chartNow.value && page.tradesNow.value, true);
  down = true;
  page.pairAddr.value = '0xb';
  await settle();
  assert.equal(page.chartNow.value || page.tradesNow.value, false, 'those of market a are not market b');
  down = false;
  await page.loadMarket();
  assert.equal(page.chartNow.value && page.tradesNow.value, true);
  assert.match(read('pages/Trade.vue'), /v-if="!chartNow"[^\n]*<PriceChart v-else /);
});

test('Portfolio: a chain with tokens that could not be read is named', () => {
  const data = { chains: [{ key: 'base', name: 'Base', ok: true, partial: true, assets: [] }, { key: 'x', name: 'X', ok: true, partial: false, assets: [] }], prices: { assets: {}, fiat: { usd: 1 } } };
  const page = run('pages/Portfolio.vue', { ...live, ...folio, ...format, ASSETS: { fiats: [{ code: 'usd', symbol: '$', decimals: 2 }] }, localStorage: { getItem: () => null }, wallet: reactive({ account: '' }), isTestnet: () => false }, ['data', 'partly', 'unreadable']);
  page.data.value = data;
  assert.deepEqual(page.partly.value.map((c) => c.name), ['Base']);
  assert.match(read('pages/Portfolio.vue'), /v-if="partly\.length"[^\n]*The total may be too low/);
});

test('Status: without an answer the page stops saying that all is well, and says nothing about validators it was not told of', async () => {
  let answer = { head: { secondsAgo: 2, timestamp: 1 }, network: { blockPeriod: 3 }, validators: { total: 4, active: 4 } };
  const page = run('pages/Status.vue', { ...live, api: async () => { if (!answer) throw new Error('no answer'); return answer; } }, ['load', 'late', 'headTone', 'sealers']);
  await page.load();
  assert.equal(page.headTone.value, 'b-ok');
  assert.equal(page.sealers.value[1], 'all validators active');
  const good = answer;
  answer = null;
  for (let i = 0; i < 4; i++) await page.load();
  assert.equal(page.late.value, true);
  assert.equal(page.headTone.value, '');
  assert.notEqual(page.sealers.value[0], 'b-ok');
  answer = { ...good, validators: { total: 0, active: 0 } };
  await page.load();
  assert.equal(page.late.value, false);
  assert.equal(page.sealers.value[1], 'not reported by the node');
  assert.match(read('pages/Validators.vue'), /!known \? 'The node did not report/);
});

test('Revoke: an approval given again after its revoke can be revoked again', async () => {
  const a = { kind: 'token', token: '0x' + '11'.repeat(20), spender: '0x' + '22'.repeat(20), active: true, lastBlock: 5 };
  let list = [a];
  const page = run('pages/Revoke.vue', { ...live, ...outcome, useRoute: () => ({ query: {} }), useRouter: () => ({}), wallet: reactive({ account: '0x' + '33'.repeat(20) }),
    api: async () => ({ approvals: list }), sendTransaction: async () => '0xhash', waitForReceipt: async () => ({ status: '0x1', blockNumber: '0xa' }), walletError: (e) => e.message }, ['revoke', 'ended']);
  await page.revoke(a);
  assert.equal(page.ended(a).hash, '0xhash', 'a server that is a block behind still shows it as active');
  assert.equal(page.ended({ ...a, active: false, lastBlock: 10 }).hash, '0xhash');
  assert.equal(page.ended({ ...a, lastBlock: 11 }), null, 'approved again: the button is back');
});

test('Faucet: a failed reading after a request leaves the page and its result', async () => {
  let down = false;
  const page = run('pages/Faucet.vue', { ...live, api: async () => { if (down) throw new Error('busy'); return { limits: {} }; } }, ['load', 'info', 'error']);
  await page.load();
  down = true;
  await page.load();
  assert.equal(page.error.value, '');
  assert.ok(page.info.value);
});

test('App home: a balance below 0.0001 is a figure, and a late answer for the account before is dropped', async () => {
  const src = read('pages/AppHome.vue');
  const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
  const asks = {}, acct = ref('0xa'), balance = ref(null);
  const names = { computed, acct, balance, units: format.units, api: (p) => (asks[p] = later()).promise };
  const page = new Function(...Object.keys(names), `${cut('const balanceText', 'async function checkChain')}\nreturn { balanceText, loadBalance };`)(...Object.values(names));
  const one = page.loadBalance();
  acct.value = '0xb';
  const two = page.loadBalance();
  asks['/address/0xb'].ok({ balance: '1000' });
  await two;
  assert.equal(page.balanceText.value, '<0.0001');
  asks['/address/0xa'].ok({ balance: '5000000000000000000' });
  await one;
  assert.equal(page.balanceText.value, '<0.0001', 'not the 5 OYS of the other account');
});

test('Transaction: a call that only runs the code of another contract moved no coins', async () => {
  const pay = { value: '7', from: '0xa', to: '0xproxy', type: 'CALL', error: null };
  const calls = [pay, { ...pay, from: '0xproxy', to: '0xcode', type: 'DELEGATECALL' }, { ...pay, type: 'CALLCODE' }, { ...pay, type: 'CREATE2' }];
  const { movesCoins } = await import(new URL('lib/internal-calls.js', SRC)).catch(() => ({}));
  const page = run('pages/Tx.vue', { useRoute: () => ({ params: {}, query: {} }), useLoad: () => ({ data: ref({ status: 1, internals: calls }), error: ref(null) }), movesCoins }, ['valueMoves']);
  assert.deepEqual(page.valueMoves.value.map((c) => c.type), ['CALL', 'CREATE2']);
  assert.match(read('components/InternalTable.vue'), /v-if="movesCoins\(c\)"/);
});

test('Block: nothing is called burnt before the page knows whether a fee vault gets the fees', async () => {
  const store = reactive({ stats: null }), base = { number: 900000, baseFee: '10', gasUsed: 21000 };
  const page = run('pages/Blocks.vue', { store, feeVaultAt: () => null, useLoad: () => ({ data: ref(null) }) }, ['burnt']);
  assert.equal(page.burnt(base), null);
  store.stats = {};
  assert.equal(page.burnt(base), '210000');
  assert.match(read('pages/Block.vue'), /v-else-if="known" icon="flame"/);
  for (const f of ['App.vue', 'nft/NftApp.vue']) assert.match(read(f), /catch \{\n {4}retryStats\(\);/);
});

test('Token: the supply of today is not called the highest there can be', () => assert.doesNotMatch(read('pages/Token.vue'), /Max total supply/));

test('the changed pages compile', () => {
  for (const f of ['pages/Tx.vue', 'pages/Token.vue', 'pages/Stats.vue', 'pages/Trade.vue', 'pages/Portfolio.vue', 'pages/Status.vue', 'pages/Validators.vue', 'pages/Block.vue', 'pages/Blocks.vue', 'pages/Revoke.vue', 'pages/Faucet.vue', 'pages/AppHome.vue', 'components/InternalTable.vue', 'App.vue', 'nft/NftApp.vue']) {
    const { descriptor, errors } = parse(read(f), { filename: f });
    assert.deepEqual(errors, [], f);
    const { bindings } = compileScript(descriptor, { id: 'x' });
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename: f, id: 'x', compilerOptions: { bindingMetadata: bindings } }).errors, [], f);
  }
});
