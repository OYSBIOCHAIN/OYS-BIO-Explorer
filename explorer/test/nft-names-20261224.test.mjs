// OysBio Names on the NFT market (nft.oys.bio) and the explorer, 24 Dec 2026 (Names 1.5.0 live on the Mainnet): a name is an
// ERC-721 token whose ID is the name itself. The pages read the names contract of their own network from that network's
// /api/names (never a fixed address), show the name where the long token ID would be, show the Expiry trait as a date,
// mark the official collection, and keep the checks of the checkout (NBuy) bound to that contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameOfToken, tokenOfName, traitText, sameAddress, NAME_DATE_TRAITS } from '../web/src/lib/name-token.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const book = (net) => JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', net, 'contracts.json'), 'utf8'));

test('a name and its token ID: both ways, the live examples, and nothing that is not a name', () => {
  // a name on the Testnet (1.5.0) and the test name of the Mainnet deployment, as the explorer lists them
  assert.equal(nameOfToken('52221644032698577946440548491733429411301171220713544144771273875961333940224'), 'stg0sq9a');
  assert.equal(nameOfToken('44963463896728225929566276545551328726438305251008448941004595340631020142592'), 'chk0khao');
  for (const n of ['abcde', 'arnod07', 'a1b2c3d4e5', '00000', 'zzzzzzzzzz']) {
    const id = tokenOfName(n);
    assert.match(id, /^\d{1,78}$/);
    assert.equal(nameOfToken(id), n, n);
    assert.equal(nameOfToken(BigInt(id)), n, 'a bigint as well');
  }
  assert.equal(tokenOfName(' ArNod07 '), tokenOfName('arnod07'), 'case and spaces of typed text do not matter');
  // too short, too long, a hyphen, an upper-case letter in the ID, a byte after the end, numbers of other collections
  for (const bad of ['abcd', 'abcdefghijk', 'ab-cd', '']) assert.equal(tokenOfName(bad), '', bad);
  const upper = BigInt('0x' + Buffer.from('ABCDE').toString('hex').padEnd(64, '0')).toString();
  const gap = BigInt('0x' + (Buffer.from('abcde').toString('hex') + '00' + '61').padEnd(64, '0')).toString();
  for (const bad of ['0', '1', '115', upper, gap, (2n ** 256n).toString(), '-1', 'x', null, undefined]) assert.equal(nameOfToken(bad), '', String(bad));
  assert.equal(sameAddress('0xAbC', '0xabc'), true);
  assert.equal(sameAddress('', ''), false);
});

test('traits: a date trait as a day (UTC), the Expiry of a name also without a display type; other values unchanged', () => {
  assert.equal(traitText({ type: 'Expiry', value: '1829570679', display: 'date' }), '23 Dec 2027');
  assert.equal(traitText({ type: 'Expiry', value: 1829570679 }, true), '23 Dec 2027');
  assert.equal(traitText({ type: 'Expiry', value: '1829570679' }), '1829570679', 'not a date unless the metadata or the caller says so');
  assert.equal(traitText({ type: 'Expiry', value: 'Never' }, true), 'Never', 'a bought name never expires');
  assert.equal(traitText({ type: 'Length', value: '8' }), '8');
  assert.equal(traitText({ type: 'X', value: null }), '');
  assert.equal(traitText(null), '');
  assert.deepEqual([...NAME_DATE_TRAITS], ['Expiry']);
  // the contract writes exactly that trait (tokenURI of OysBioNames 1.5.0)
  // (only in the full repository: the public explorer repository has no contracts/)
  const solPath = path.join(ROOT, 'contracts', 'src', 'OysBioNames.sol');
  if (fs.existsSync(solPath)) {
    const sol = fs.readFileSync(solPath, 'utf8');
    assert.match(sol, /\{"trait_type":"Expiry","display_type":"date","value":/);
    assert.match(sol, /\{"trait_type":"Expiry","value":"Never"\}/);
  }
});

test('the names contract comes from the network (its /api/names), never a fixed Mainnet or Testnet address in the pages', () => {
  const main = book('mainnet').contracts.OysBioNames;
  const testnet = book('testnet').contracts.OysBioNames;
  assert.match(main.address, /^0x[0-9a-f]{40}$/);
  assert.match(testnet.address, /^0x[0-9a-f]{40}$/);
  assert.notEqual(main.address, testnet.address);
  assert.equal(main.standard, 'ERC-721');
  // no page carries either address: the market site and the explorer read it from the network they are on. The one exception is
  // nft/name-guard.js (internal review round 6, NEW-services-01): it pins the Names contract next to the name buy guard of
  // lib/pins.js, which is bound to that very contract for good, so that a name is never bought without the guard when /api/names
  // does not answer (explorer/test/services-r6-20261224.test.mjs compares the pins with the registry)
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|vue|mjs)$/.test(e.name)) files.push(p); } };
  walk(path.join(HERE, '..', 'web', 'src'));
  const guardPins = path.join(HERE, '..', 'web', 'src', 'nft', 'name-guard.js');
  assert.ok(files.includes(guardPins));
  for (const f of files) {
    if (f === guardPins) continue;
    const s = fs.readFileSync(f, 'utf8').toLowerCase();
    for (const a of [main.address, testnet.address]) assert.ok(!s.includes(a.slice(2)), `${path.relative(ROOT, f)} names ${a}`);
  }
  const g = fs.readFileSync(guardPins, 'utf8');
  assert.match(g, new RegExp(`69797: '${main.address}',\\n  69798: '${testnet.address}',`));
  assert.equal((g.match(/0x[0-9a-fA-F]{40}/g) || []).length, 2, 'the two Names pins and nothing else');
  // one loader, keyed by the API base of the page's network (the NFT host serves the Testnet under /testnet with its own API)
  const n = src('web/src/lib/oys-names.js');
  assert.match(n, /export function loadNamesContract\(\) \{\n  const base = apiBase\(\);/);
  assert.match(n, /api\('\/names'\)/);
  assert.match(n, /if \(apiBase\(\) === base && c != null\) \{ namesInfo\.contract = c; namesInfo\.base = base; \}/);
  assert.match(n, /export const isNamesContract = \(a\) => !!namesInfo\.contract && String\(a \|\| ''\)\.toLowerCase\(\) === namesInfo\.contract;/);
  // the server: the names contract, the live metadata and the faster traits all follow the network's contracts.json
  const server = src('server.js');
  assert.match(server, /const n = r && r\.contracts && r\.contracts\.OysBioNames;/);
  assert.match(src('lib/market.js'), /const n = r && r\.contracts && r\.contracts\.OysBioNames;/);
  assert.match(src('lib/names-relay.js'), /const c = r && r\.contracts && r\.contracts\.OysBioNames;/);
});

test('the market site: name labels, date traits, the official mark, and the checkout bound to the network names contract', () => {
  const lib = src('web/src/nft/lib.js');
  assert.match(lib, /const n = isNamesContract\(x\.collection\) \? nameOfToken\(x\.tokenId\) : '';/);
  assert.match(lib, /export const traitShown = \(collection, t\) => traitText\(t, isNamesContract\(collection\) && NAME_DATE_TRAITS\.has\(t && t\.type\)\);/);
  assert.match(src('web/src/nft/NftApp.vue'), /\n  loadNamesContract\(\);\n/);
  // checkout: no own copy of the decoder or of /api/names; the contract is awaited before the checks of a name
  const buy = src('web/src/nft/components/NBuy.vue');
  assert.doesNotMatch(buy, /api\('\/names'\)/);
  assert.doesNotMatch(buy, /const nameOfToken =/);
  assert.match(buy, /const isName = computed\(\(\) => isNamesContract\(props\.item\.collection\)\);/);
  assert.match(buy, /await loadNamesContract\(\)\.catch\(\(\) => \{\}\);\n    if \(isName\.value\) \{/);
  assert.match(buy, /\/names\/kind\?name=\$\{encodeURIComponent\(nameText\.value\)\}/);
  // the market contract that is approved and paid stays the pinned one of the chain (DN1)
  assert.match(lib, /const bad = fundsMismatch\(\(await network\(\)\)\.chainId, 'nftMarket', marketAddr\);/);
  const item = src('web/src/nft/pages/Item.vue');
  assert.match(item, /const nameText = computed\(\(\) => \(isNamesContract\(addr\.value\) \? nameOfToken\(id\.value\) : ''\)\);/);
  assert.match(item, /data-test="n-item-crumb">\{\{ idLabel \}\}/);
  assert.match(item, /data-test="n-trait-value">\{\{ traitShown\(addr, t\) \}\}/);
  assert.match(item, /display: t\.display \|\| displayOf\.value\.get\(t\.type\) \|\| null/);
  const col = src('web/src/nft/pages/Collection.vue');
  assert.match(col, /traitShown\(addr, \{ type: t\.type, value: v\.value, display: t\.display \}\)/);
  assert.match(col, /\{\{ pillText\(t\) \}\}/);
  const mark = src('web/src/nft/components/NMark.vue');
  assert.match(mark, /<span v-if="isNamesContract\(c\.address\)" class="badge b-ok" data-test="n-official-names"/);
  assert.match(mark, /v-else-if="c\.verified"/, 'other collections keep their marks');
});

test('the explorer: a name transfer shows the name, and the item viewer of the names collection takes a name', () => {
  const t = src('web/src/components/TransferTable.vue');
  assert.match(t, /const nameOf = \(x\) => \(x\.tokenId != null && x\.kind !== 'ERC-1155' && isNamesContract\(x\.token\) \? nameOfToken\(x\.tokenId\) : ''\);/);
  assert.match(t, /data-test="transfer-name">\{\{ nameOf\(x\) \}\}/);
  assert.match(t, /<template v-else-if="x\.tokenId != null">Token ID/, 'other NFTs still show their token ID');
  const v = src('web/src/components/NftViewer.vue');
  assert.match(v, /value = tokenOfName\(value\) \|\| value;/);
  assert.match(v, /data-test="nv-name">\{\{ item\.name \|\| \(isNames\(\) && nameOfToken\(item\.tokenId\)\) \|\|/);
  // public wording rules
  for (const f of ['web/src/nft/components/NMark.vue', 'web/src/components/NftViewer.vue', 'web/src/components/TransferTable.vue', 'web/src/lib/name-token.js']) {
    const s = src(f);
    assert.doesNotMatch(s, /N[E]AR|quantum-[s]afe/i, f);
  }
});
