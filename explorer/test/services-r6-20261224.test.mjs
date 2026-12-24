// Internal review round 6 (24 Dec 2026), lane services.
//   NEW-services-01: a listed OysBio name was bought straight from the market, without the name buy guard (OYS-1172), whenever
//     /api/names did not answer or left the guard out: the page took "is this a name?" and "which guard?" from that answer only.
//     Now the Names contract is pinned too (nft/name-guard.js) and a name on a network with a pinned guard is bought through that
//     guard or not at all.
//   NEW-services-02: OysBio Chat took names as recipients (a message may carry a payment) and showed them as "checked on the
//     chain" without the warnings of OYS-1158/1159 (a look-alike name held by another address, a holder that changed in the last
//     90 days). resolveChatName now returns them (warn) and the page shows them; a public message or a group change to such a name
//     goes out only on a second press.
//   NEW-contracts-01 (found by lane contracts, fixed here): the explorer's Market page sold OysBio names without their kind,
//     expiry or renewal note and without the tick of the NFT site, and nft/lib.js gave the name buy guard a reading taken at
//     the click. The page now shows them (nft/name-shown.js), needs the tick for a risky name, passes what it showed, and
//     lib.js sends nothing for a name without it.
// lib/chat-client.js and nft/lib.js run with their API and wallet replaced (module hooks); the pages are read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const require = createRequire(path.join(HERE, '..', 'web', 'package.json'));
const { encodeFunctionResult, decodeFunctionData, parseAbi } = require('viem');
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const reg = (net) => JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', net, 'contracts.json'), 'utf8'));
const lc = (s) => String(s).toLowerCase();

const apiStub = 'data:text/javascript,' + encodeURIComponent('export const api = (p) => globalThis.__chatApi(p); export const post = () => { throw new Error("no post here"); };');
const walletStub = 'data:text/javascript,' + encodeURIComponent('export const rpcCall = (m, p) => globalThis.__chatRpc(m, p); export const sendTransaction = () => { throw new Error("no send here"); }; export const waitForReceipt = async () => null;');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (c.parentURL && c.parentURL.endsWith('/web/src/lib/chat-client.js')) {
    if (s === './api.js') return { url: ${JSON.stringify(apiStub)}, shortCircuit: true };
    if (s === './wallet.js') return { url: ${JSON.stringify(walletStub)}, shortCircuit: true };
  }
  return next(s, c);
}`));
// every module is loaded before the first test is declared (with --test-force-exit a top-level await between tests ends the file early)
const chat = await import('../web/src/lib/chat-client.js');
const guard = await import(pathToFileURL(path.join(HERE, '..', 'web', 'src', 'nft', 'name-guard.js')).href);
const guardModule = async () => guard;
const { FUNDS } = await import('../web/src/lib/pins.js');
// NEW-contracts-01: nft/lib.js runs with its API, wallet, names info, vue and formatting replaced (module hooks)
const MK = { api: [], sent: [], chainId: 69797, names: { contract: '', buyGuard: '', buyGuardMarket: '' } };
globalThis.__mk = MK;
const mkStubs = {
  vue: 'export const reactive = (x) => x;',
  '../lib/api.js': 'export const api = async (p) => { globalThis.__mk.api.push(p); return globalThis.__mk.kind; };',
  '../lib/net.js': "export const apiBase = () => '';",
  '../lib/wallet.js': "export const wallet = { account: '0x' + '11'.repeat(20) }; export const sendTransaction = async (tx) => { globalThis.__mk.sent.push(tx); return '0x' + 'ab'.repeat(32); }; export const waitForReceipt = async () => ({ status: '0x1' }); export const walletError = (e) => String(e && e.message); export const network = async () => ({ chainId: globalThis.__mk.chainId });",
  '../lib/dex.js': 'export const num = (v) => String(v);',
  '../lib/oys-names.js': 'export const namesInfo = globalThis.__mk.names; export const loadNamesContract = async () => globalThis.__mk.names; export const isNamesContract = (c) => !!c && String(c).toLowerCase() === String(globalThis.__mk.names.contract).toLowerCase();',
};
register('data:text/javascript,' + encodeURIComponent(`const S = ${JSON.stringify(Object.fromEntries(Object.entries(mkStubs).map(([k, v]) => [k, 'data:text/javascript,' + encodeURIComponent(v)])))};
export async function resolve(s, c, next) {
  if (c.parentURL && c.parentURL.endsWith('/web/src/nft/lib.js') && S[s]) return { url: S[s], shortCircuit: true };
  return next(s, c);
}`));
const nftLib = await import('../web/src/nft/lib.js');
const shownMod = await import(pathToFileURL(path.join(HERE, '..', 'web', 'src', 'nft', 'name-shown.js')).href);

// ---------------------------------------------------------------- NEW-services-01

test('NEW-services-01: the pinned Names contract of each network is the registry one, and the one its buy guard is bound to', async () => {
  const { NAMES_PINS } = await guardModule();
  for (const net of ['mainnet', 'testnet']) {
    const r = reg(net);
    const id = Number(r.chainId);
    assert.equal(NAMES_PINS[id], lc(r.contracts.OysBioNames.address), `${net} Names`);
    const g = r.contracts.OysBioNameBuyGuard;
    assert.ok(g, `${net} has its guard in the registry`);
    assert.equal(lc(g.names), NAMES_PINS[id], `${net} guard is bound to the pinned Names`);
    assert.equal(lc(g.address), FUNDS[id].nameBuyGuard, `${net} guard pin`);
    assert.equal(lc(g.market), FUNDS[id].nftMarket, `${net} guard market`);
  }
  assert.notEqual(NAMES_PINS[69797], NAMES_PINS[69798]);
});

test('NEW-services-01: a name is bought through the pinned guard or not at all; other NFTs go to the market', async () => {
  const { nameBuyPlan, NAMES_PINS } = await guardModule();
  for (const id of [69797, 69798]) {
    const names = NAMES_PINS[id];
    const guard = FUNDS[id].nameBuyGuard;
    const market = FUNDS[id].nftMarket;
    const good = { contract: names, buyGuard: guard, buyGuardMarket: market };
    assert.deepEqual(nameBuyPlan(id, names, good, market), { guard });
    assert.deepEqual(nameBuyPlan(id, names.toUpperCase().replace('0X', '0x'), good, market), { guard }, 'any letter case');
    // the old fall-backs: /api/names did not answer, or answered without the guard -> nothing is sent (was: the market directly)
    for (const served of [{}, null, { contract: '', buyGuard: '', buyGuardMarket: '' }, { contract: names, buyGuard: '', buyGuardMarket: '' }]) {
      const p = nameBuyPlan(id, names, served, market);
      assert.ok(p.refuse && /could not be confirmed/.test(p.refuse) && /Nothing was sent/.test(p.refuse), JSON.stringify([served, p]));
    }
    assert.match(nameBuyPlan(id, names, { ...good, buyGuard: '0x' + '12'.repeat(20) }, market).refuse, /another name buy guard contract than this page knows/);
    assert.match(nameBuyPlan(id, names, { ...good, buyGuard: FUNDS[id === 69797 ? 69798 : 69797].nameBuyGuard }, market).refuse, /another name buy guard/);
    assert.match(nameBuyPlan(id, names, { ...good, buyGuardMarket: '0x' + '34'.repeat(20) }, market).refuse, /another market/);
    // a server that names another Names contract: neither the pinned one nor the one it names is bought
    const other = '0x' + '56'.repeat(20);
    assert.match(nameBuyPlan(id, names, { ...good, contract: other }, market).refuse, /another OysBio Names contract/);
    assert.match(nameBuyPlan(id, other, { ...good, contract: other }, market).refuse, /another OysBio Names contract/);
    // not a name: bought from the market as before, whatever /api/names says
    for (const served of [good, {}, null]) assert.deepEqual(nameBuyPlan(id, '0x' + '78'.repeat(20), served, market), { guard: null });
  }
  // a network without a pinned guard: from the market, and a guard the server names there is refused
  const funds = { 7: { nameBuyGuard: null, nftMarket: '0x' + '9a'.repeat(20) } };
  const pins = { 7: '0x' + 'bc'.repeat(20) };
  assert.deepEqual(nameBuyPlan(7, pins[7], {}, funds[7].nftMarket, funds, pins), { guard: null });
  assert.match(nameBuyPlan(7, pins[7], { contract: pins[7], buyGuard: '0x' + 'de'.repeat(20), buyGuardMarket: funds[7].nftMarket }, funds[7].nftMarket, funds, pins).refuse, /does not know/);
});

test('NEW-services-01: the market pages decide the guard with the pins before anything is sent', () => {
  const lib = src('web/src/nft/lib.js');
  const buy = lib.slice(lib.indexOf('export async function buy(')).split('\nexport ')[0];
  assert.match(buy, /const guard = await pinnedNameGuard\(marketAddr, item\.collection\);/);
  assert.doesNotMatch(buy, /isNamesContract\(item\.collection\) \?/, 'no longer only from /api/names');
  assert.ok(buy.indexOf('pinnedNameGuard') < buy.indexOf('send('), 'decided before the first send');
  const pin = lib.slice(lib.indexOf('export async function pinnedNameGuard(')).split('\nexport ')[0];
  assert.match(pin, /await loadNamesContract\(\)\.catch\(\(\) => \{\}\);/);
  assert.match(pin, /const plan = nameBuyPlan\(\(await network\(\)\)\.chainId, collection, namesInfo, marketAddr\);/);
  assert.match(pin, /if \(plan\.refuse\) throw new Error\(plan\.refuse\);\n\s*return plan\.guard;/);
  assert.match(lib, /import \{ nameBuyPlan \} from '\.\/name-guard\.js';/);
  // the explorer's own market page buys through the same function
  assert.match(src('web/src/pages/Market.vue'), /txHash\.value = await buyItem\(info\.value\.address, l, \(\) => \{\}, expect\);/);
});

// ---------------------------------------------------------------- NEW-services-02

const ABI = parseAbi(['function addressOf(string name) view returns (address)']);
const A = '0x' + '1a'.repeat(20);
const B = '0x' + '2b'.repeat(20);
const C = '0x' + '3c'.repeat(20);
const P = '0x' + '4d'.repeat(20);
const NAMES = '0x' + '6b'.repeat(20);
const SINCE = Date.UTC(2026, 11, 20) / 1000;
const extras = (name, address) => ({
  name, address,
  lookalikes: [{ name: 'arn0d07', address: C, status: 'active' }, { name: 'bad name', address: C }, { name: 'arnodo7', address: 'nope' }, { name: 'arnod07', address: C }, { name: 'amod07x', address }],
  holder: { block: 1, since: SINCE, how: 'transfer', previous: P, recent: true },
});

test('NEW-services-02: nameWarnings gives the look-alike and new-holder warnings for that very name and address only', () => {
  assert.equal(typeof chat.nameWarnings, 'function');
  const w = chat.nameWarnings('arnod07', A, extras('arnod07', A));
  assert.equal(w.length, 2, JSON.stringify(w));
  assert.match(w[0], /^Careful: arn0d07 \(0x3c3c3c…3c3c3c\) looks almost the same as arnod07 and points to another address\. Check that arnod07 \(0x1a1a1a…1a1a1a\) is the one you mean\.$/);
  assert.doesNotMatch(w[0], /bad name|arnodo7|amod07x/, 'bad entries, the name itself and the same address are left out');
  assert.match(w[1], /^arnod07 changed hands on 2026-12-20; before that it pointed to 0x4d4d4d…4d4d4d\. Messages and payments now go to 0x1a1a1a…1a1a1a: compare the full address with the person\.$/);
  // another name or address in the answer, no answer, or nothing to say: no warning (never an error)
  assert.deepEqual(chat.nameWarnings('arnod07', A, extras('arnod07', B)), []);
  assert.deepEqual(chat.nameWarnings('arnod07', A, extras('other07', A)), []);
  for (const r of [null, undefined, 'x', 7, { name: 'arnod07', address: A }, { name: 'arnod07', address: A, lookalikes: null, holder: null }, { name: 'arnod07', address: A, lookalikes: [], holder: { recent: false, since: SINCE } }]) {
    assert.deepEqual(chat.nameWarnings('arnod07', A, r), [], JSON.stringify(r));
  }
  const many = chat.nameWarnings('arnod07', A, { name: 'arnod07', address: A, lookalikes: ['arn0d07', 'arnodo7', 'amod07a', 'amod07b', 'amod07c', 'amod07d', 'amod07e'].map((n) => ({ name: n, address: C })) });
  assert.equal(many.length, 1);
  assert.match(many[0], /^Careful: arn0d07 .*amod07c \(0x3c3c3c…3c3c3c\) look almost the same as arnod07 and point to another address/);
  assert.doesNotMatch(many[0], /amod07d|amod07e/, 'at most five');
});

test('NEW-services-02: on a web page resolveChatName returns the warnings of /api/names/resolve with the address', async () => {
  chat.pinNames(null);
  globalThis.__chatRpc = () => { throw new Error('the web page does not read the chain itself here'); };
  globalThis.__chatApi = async (p) => {
    const name = new URL(p, 'https://x').searchParams.get('name');
    if (name === 'arnod07') return extras('arnod07', A);
    if (name === 'plain07') return { name, address: B, lookalikes: [], holder: { recent: false } };
    if (name === 'noextra') return { name, address: B, lookalikes: null, holder: null };
    throw Object.assign(new Error('no'), { status: 404 });
  };
  const r = await chat.resolveChatName('ArNod07');
  assert.equal(r.address, A);
  assert.equal(r.warn.length, 2);
  assert.match(r.warn[0], /arn0d07/);
  assert.match(r.warn[1], /changed hands on 2026-12-20/);
  assert.deepEqual((await chat.resolveChatName('arnod07')).warn, r.warn, 'kept with the address for a minute');
  assert.deepEqual(await chat.resolveChatName('plain07'), { name: 'plain07', address: B, warn: [] });
  assert.deepEqual(await chat.resolveChatName('noextra'), { name: 'noextra', address: B, warn: [] });
});

test('NEW-services-02: OysBio Wallet takes the address from its node and only the warnings from the explorer, within 5 s', async () => {
  chat.pinNames(NAMES);
  const asked = [];
  globalThis.__chatRpc = async (method, params) => {
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to, NAMES);
    const { args } = decodeFunctionData({ abi: ABI, data: params[0].data });
    const to = { walletn1: A, walletn2: A, walletn3: A, walletn4: B }[args[0]] || '0x' + '0'.repeat(40);
    return encodeFunctionResult({ abi: ABI, functionName: 'addressOf', result: to });
  };
  globalThis.__chatApi = async (p) => {
    asked.push(p);
    const name = new URL(p, 'https://x').searchParams.get('name');
    if (name === 'walletn1') return extras(name, A);
    if (name === 'walletn2') return extras(name, C); // the explorer says another address: no warning taken from it, the node's address stays
    if (name === 'walletn3') throw new Error('explorer down');
    return new Promise(() => {}); // never answers
  };
  const r1 = await chat.resolveChatName('walletn1');
  assert.equal(r1.address, A);
  assert.equal(r1.warn.length, 2);
  assert.deepEqual(await chat.resolveChatName('walletn2'), { name: 'walletn2', address: A, warn: [] });
  assert.deepEqual(await chat.resolveChatName('walletn3'), { name: 'walletn3', address: A, warn: [] });
  const t0 = Date.now();
  assert.deepEqual(await chat.resolveChatName('walletn4'), { name: 'walletn4', address: B, warn: [] });
  const took = Date.now() - t0;
  assert.ok(took >= 4500 && took < 9000, `an explorer that does not answer holds the name up for about 5 s only (${took} ms)`);
  await assert.rejects(chat.resolveChatName('unknown1'), /not registered/);
  assert.ok(!asked.some((p) => p.includes('unknown1')), 'a name the node does not resolve is not asked about');
  chat.pinNames(null);
});

test('NEW-services-02: the chat page shows the warnings and sends to a warned name only on a second press', () => {
  const v = src('web/src/pages/Chat.vue');
  assert.match(v, /function noteName\(r\) \{\n\s*typedNames\.value = \{ \.\.\.typedNames\.value, \[r\.address\]: r\.name \};\n\s*nameWarn\.value = \{ \.\.\.nameWarn\.value, \[r\.address\]: Array\.isArray\(r\.warn\) \? r\.warn : \[\] \};/);
  assert.equal([...v.matchAll(/await chat\.resolveChatName\((t|p|to)\);\n\s*noteName\(r\);/g)].length, 3, 'every place a name is typed or linked');
  // the header of the conversation
  assert.match(v, /<p v-for="w in warnOf\(sel\)" :key="w" class="ct-warn" role="note" data-test="chat-name-warn">\{\{ w \}\}<\/p>/);
  // the second press
  const wo = v.slice(v.indexOf('function warnedOnce('), v.indexOf('function warnedOnce(') + 500);
  assert.match(wo, /if \(nameSure\.value === k\) \{ nameSure\.value = ''; return ''; \}/);
  assert.match(wo, /Press again to go on\./);
  const quick = v.slice(v.indexOf('async function sendQuick('), v.indexOf('async function sendQuick(') + 2200);
  assert.ok(quick.indexOf('warnedOnce([to])') > quick.indexOf('to = await resolveTo(typed)') && quick.indexOf('warnedOnce([to])') < quick.indexOf('chat.sendPublic('), 'public message: after the name, before the send');
  const create = v.slice(v.indexOf('async function createGroup('), v.indexOf('function followGroup('));
  assert.ok(create.indexOf('warnedOnce(members)') > 0 && create.indexOf('warnedOnce(members)') < create.indexOf('chat.createGroup('), 'new group');
  const change = v.slice(v.indexOf('async function changeMembers('), v.indexOf('async function copyLink('));
  assert.ok(change.indexOf('warnedOnce(add)') > 0 && change.indexOf('warnedOnce(add)') < change.indexOf('chat.addMembers('), 'added members');
  assert.match(change, /chat\.addMembers\(\{ keys: keys\.value, me: me\.value, g: G\.g, add, onStep: gStep \}\)/);
  for (const t of [v, src('web/src/lib/chat-client.js'), src('web/src/nft/name-guard.js')]) assert.doesNotMatch(t, /\bN[E]AR\b|quantum-[s]afe|F[i]refox|\bE[d]ge\b|\bd[r]aft\b|\bO[B]C\b/);
});

// ---------------------------------------------------------------- NEW-contracts-01

const ME = '0x' + '11'.repeat(20);
const kindOf = (o = {}) => ({ name: 'arnod07', held: true, status: 'active', owner: '0x' + '22'.repeat(20), kind: 'Free', permanent: false, expiry: 1798761600, graceEnds: 1801353600, at: 1790000000, registrantOnly: true, registrant: '0x' + '22'.repeat(20), mintBlock: 777, keepFee: '1000', ...o });

test('NEW-contracts-01 (2): nft/lib.js buy sends nothing for a name without the kind the page showed, and never reads it at the click', async () => {
  const { NAMES_PINS } = guard;
  for (const id of [69797, 69798]) {
    Object.assign(MK, { chainId: id, api: [], sent: [], kind: kindOf() });
    Object.assign(MK.names, { contract: NAMES_PINS[id], buyGuard: FUNDS[id].nameBuyGuard, buyGuardMarket: FUNDS[id].nftMarket });
    const item = { collection: NAMES_PINS[id], tokenId: '12345', priceWei: '1000' };
    for (const e of [null, undefined, {}, { mintBlock: null, permanent: false }]) {
      await assert.rejects(nftLib.buy(FUNDS[id].nftMarket, item, () => {}, e), /Open this name again: its kind was not shown, so nothing was sent\./);
    }
    assert.deepEqual(MK.sent, [], 'nothing sent');
    assert.ok(!MK.api.some((p) => p.startsWith('/names/kind')), 'no reading at the click stands in for the page');
    // with what the page showed: through the pinned guard, exactly that registration
    await nftLib.buy(FUNDS[id].nftMarket, item, () => {}, { mintBlock: 777, permanent: false });
    assert.equal(MK.sent.length, 1);
    assert.equal(lc(MK.sent[0].to), FUNDS[id].nameBuyGuard);
    assert.equal(MK.sent[0].value, 1000n);
    const d = decodeFunctionData({ abi: nftLib.GUARD, data: MK.sent[0].data });
    assert.deepEqual([d.functionName, d.args], ['buy', [12345n, 777n, false]]);
    // any other NFT: straight from the market, no kind needed
    MK.sent = [];
    await nftLib.buy(FUNDS[id].nftMarket, { collection: '0x' + '33'.repeat(20), tokenId: '5', priceWei: '9' });
    assert.equal(lc(MK.sent[0].to), FUNDS[id].nftMarket);
    assert.equal(decodeFunctionData({ abi: nftLib.MKT, data: MK.sent[0].data }).functionName, 'buy');
  }
});

test('NEW-contracts-01 (1): the Market page buys a name only with the kind it showed to this buyer, read again just before', () => {
  const { nameReady, nameStill } = shownMod;
  const shown = kindOf({ buyer: { address: ME, renewal: 'in-time', freeRenewalFrom: 0, renewOpensAt: 1790000000 } });
  assert.deepEqual(nameReady(shown, false, ME), { expect: { mintBlock: 777, permanent: false } });
  assert.deepEqual(nameReady(kindOf({ kind: 'Bought', permanent: true, mintBlock: 9, buyer: { address: ME, renewal: 'never-needed' } }), false, ME), { expect: { mintBlock: 9, permanent: true } });
  // not shown yet, shown for another wallet or without one, still loading, unreadable: nothing is sent, the kind is read and shown
  for (const k of [undefined, null, { loading: true }, kindOf(), kindOf({ buyer: { address: '0x' + '44'.repeat(20), renewal: 'in-time' } }), { error: 'x' }]) {
    const r = nameReady(k, true, ME);
    assert.ok(r.refuse && r.reload && /Nothing was sent/.test(r.refuse) && !r.expect, JSON.stringify(k));
  }
  assert.ok(nameReady(shown, false, '').reload, 'no wallet: nothing is sent');
  // not held, or no registration block: refused
  assert.match(nameReady(kindOf({ held: false, kind: null, buyer: { address: ME } }), true, ME).refuse, /not held any more/);
  assert.match(nameReady(kindOf({ mintBlock: null, buyer: { address: ME, renewal: 'in-time' } }), true, ME).refuse, /not held any more, or its registration could not be read/);
  // a risky name needs the tick
  for (const renewal of ['make-permanent', 'late', 'lost']) {
    const k = kindOf({ buyer: { address: ME, renewal, renewOpensAt: 1800000000 } });
    assert.match(nameReady(k, false, ME).refuse, /tick the box first\. Nothing was sent\./);
    assert.deepEqual(nameReady(k, true, ME), { expect: { mintBlock: 777, permanent: false } });
  }
  // the second reading: the same name or nothing
  assert.equal(nameStill(shown, { ...shown, at: shown.at + 60 }), '');
  for (const [f, v] of [['mintBlock', 778], ['kind', 'Bought'], ['expiry', 1], ['owner', ME], ['permanent', true], ['held', false]]) {
    assert.match(nameStill(shown, { ...shown, [f]: v }), /changed since this page showed it/, f);
  }
  assert.match(nameStill(shown, null), /could not be read again/);
  assert.match(nameStill(shown, { error: 'x' }), /could not be read again/);
  // the page: nameExpect before the purchase, its result handed to buy
  const mk = src('web/src/pages/Market.vue');
  const b = mk.slice(mk.indexOf('const buy = (l) => run(key(l), async () => {'), mk.indexOf('const cancel = (x)'));
  assert.match(b, /const expect = await nameExpect\(l\);\n\s*txHash\.value = await buyItem\(info\.value\.address, l, \(\) => \{\}, expect\);/);
  const ne = mk.slice(mk.indexOf('async function nameExpect(l) {'), mk.indexOf('async function send('));
  assert.match(ne, /const ready = nameReady\(kinds\[k\], !!acks\[k\], me\(\)\);/);
  assert.match(ne, /if \(ready\.refuse\) throw new Error\(ready\.refuse\);/);
  assert.match(ne, /const now = await readKind\(l\)\.catch\(\(\) => null\);\n\s*const why = nameStill\(kinds\[k\], now\);/);
  assert.match(ne, /return ready\.expect;/);
  assert.ok(ne.indexOf('nameReady(') < ne.indexOf('readKind(l).catch') && ne.indexOf('nameStill(') < ne.indexOf('return ready.expect'));
  assert.match(mk, /since this page showed it\. Nothing was bought\./);
  assert.doesNotMatch(mk, /since the list was read/);
});

test('NEW-contracts-01 (3): a Market card shows the kind, expiry and renewal note of a name and needs the tick for a risky one', () => {
  const { nameShown, day } = shownMod;
  const b = (renewal, o = {}) => ({ address: ME, renewal, freeRenewalFrom: 0, renewOpensAt: 1800000000, ...o });
  assert.deepEqual(nameShown(undefined), { line: 'Reading the kind of this name…', note: '', tick: false, ok: false });
  assert.deepEqual(nameShown(kindOf({ kind: 'Bought', permanent: true, buyer: b('never-needed') })), { line: 'Bought · never expires', note: '', tick: false, ok: true });
  const free = nameShown(kindOf({ buyer: b('in-time') }));
  assert.equal(free.line, `Free · expires ${day(1798761600)}`);
  assert.equal(free.note, 'Your free renewal: open now.');
  assert.deepEqual([free.tick, free.ok], [false, true]);
  const keep = nameShown(kindOf({ buyer: b('make-permanent') }), 'OYS');
  assert.match(keep.note, /renews free only for the wallet that registered it\. If you buy it, keep it by paying 1,000 OYS once to make it permanent before/);
  assert.equal(keep.tick, true);
  const grace = nameShown(kindOf({ status: 'grace', buyer: b('make-permanent') }));
  assert.match(grace.line, /\(expired: in its grace period until /);
  assert.match(grace.note, /If you buy it, you lose it on /);
  assert.equal(grace.tick, true);
  assert.match(nameShown(kindOf({ buyer: b('late') })).note, /Your free renewal opens only on .*It stops resolving in between\./);
  assert.match(nameShown(kindOf({ buyer: b('lost') })).note, /You would lose this name\./);
  assert.equal(nameShown(kindOf({ buyer: b('lost') })).tick, true);
  assert.match(nameShown(kindOf()).note, /keep it by paying 1,000 OYS once/, 'no wallet yet: the 1.6.0 note');
  assert.match(nameShown(kindOf({ registrantOnly: false })).note, /Connect your wallet/);
  assert.deepEqual(nameShown({ error: 'The kind of this name could not be read right now.' }), { line: 'The kind of this name could not be read right now.', note: 'Its kind and expiry are not shown, so it is not sold here right now.', tick: false, ok: false });
  assert.deepEqual(nameShown(kindOf({ held: false, kind: null })), { line: 'Not held', note: 'This name is not held any more. Do not buy it.', tick: false, ok: false });
  // the page
  const mk = src('web/src/pages/Market.vue');
  assert.match(mk, /import \{ nameShown, nameReady, nameStill \} from '\.\.\/nft\/name-shown\.js';/);
  assert.match(mk, /<div v-if="isName\(l\)" class="mk-name" data-test="mk-name-kind">/);
  assert.match(mk, /data-test="mk-name-line">\{\{ shown\(l\)\.line \}\}<\/small>/);
  assert.match(mk, /<small v-if="shown\(l\)\.note" :class="\{ 'mk-unv': shown\(l\)\.tick \}" data-test="mk-name-note">\{\{ shown\(l\)\.note \}\}<\/small>/);
  assert.match(mk, /<label v-if="shown\(l\)\.tick && !mine\(l\)" class="mk-ack"><input v-model="acks\[key\(l\)\]" type="checkbox" data-test="mk-name-ack">/);
  assert.match(mk, /data-test="buy"/);
  assert.match(mk, /:disabled="!!busy \|\| \(!wallet\.account && !hasWallet\(\)\) \|\| \(isName\(l\) && shown\(l\)\.tick && !acks\[key\(l\)\]\)" data-test="buy"/);
  // read when the list loads and when the wallet changes, for that buyer
  const load = mk.slice(mk.indexOf('async function load() {'), mk.indexOf('async function loadHeld('));
  assert.match(load, /loadKinds\(\)\.catch\(\(\) => \{\}\);/);
  assert.match(mk, /watch\(\(\) => wallet\.account, \(\) => \{ loadHeld\(\); loadKinds\(\)\.catch\(\(\) => \{\}\); \}\);/);
  assert.match(mk, /const readKind = \(l\) => api\(`\/names\/kind\?name=\$\{encodeURIComponent\(nameOfToken\(l\.tokenId\)\)\}\$\{wallet\.account \? `&buyer=\$\{me\(\)\}` : ''\}`\);/);
  assert.match(mk, /\.slice\(0, 40\);/, 'at most 40 names read per load');
  for (const t of [mk, src('web/src/nft/name-shown.js'), src('web/src/nft/lib.js')]) assert.doesNotMatch(t, /\bN[E]AR\b|quantum-[s]afe|F[i]refox|\bE[d]ge\b|\bd[r]aft\b|\bO[B]C\b/);
});
