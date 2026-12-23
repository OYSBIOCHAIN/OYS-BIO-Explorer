// OysBio Names in the explorer after the internal security review of 24 Dec 2026 (contract 1.2.0): the relay offers the
// two-step registration (commit, then register), short names need more proof of work, /api/names/of is bounded and
// cached least-recently-used first (NAMES-08), and names in their grace period are marked on the pages (NAMES-11).
// Contract 1.5.0 (separate internal review IR-1..IR-5, not live yet): see the last test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const { createTtlCache } = require('../lib/ttlcache.js');
const { bitsFor, powOk, looksLikeName } = require('../lib/names-relay.js');

test('NAMES-08: the cache with lru keeps what is asked for; without it the oldest still goes first', () => {
  let t = 0;
  const c = createTtlCache({ ttlMs: 60000, max: 3, now: () => t, lru: true });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  assert.equal(c.get('a'), 1, 'a is asked again: it moves to the back');
  c.set('d', 4);
  assert.equal(c.get('a'), 1, 'a stays');
  assert.equal(c.get('b'), undefined, 'b, the least recently used, went first');
  assert.equal(c.size, 3);
  t = 60000;
  assert.equal(c.get('a'), undefined, 'still expires after its time');
  const fifo = createTtlCache({ ttlMs: 60000, max: 2, now: () => 0 });
  fifo.set('a', 1); fifo.set('b', 2); fifo.get('a'); fifo.set('c', 3);
  assert.equal(fifo.get('a'), undefined);
});

test('NAMES-03: proof-of-work bits by name length, the same as the contract (base 18: 24/22/20/18)', () => {
  assert.deepEqual([5, 6, 7, 8, 9, 10].map((n) => bitsFor('x'.repeat(n), 18)), [24, 22, 20, 18, 18, 18]);
  assert.deepEqual([5, 8].map((n) => bitsFor('x'.repeat(n), 8)), [14, 8]);
  // the round (the expiry of a renewal) changes the hash
  const o = '0x' + '12'.repeat(20), c = '0x' + '34'.repeat(20);
  let same = 0;
  for (let n = 0n; n < 64n; n++) if (powOk('abcde', o, 69798, c, n, 4, 0n) === powOk('abcde', o, 69798, c, n, 4, 1n)) same++;
  assert.ok(same < 64);
  assert.equal(looksLikeName('abcde'), true);
});

test('NAMES-02: the server routes the commitment; the relay sends commit and registerFor with the secret', () => {
  const s = src('server.js');
  assert.match(s, /if \(p === '\/names\/commit'\) return \{ body: await names\.apiCommit\(req\) \};/);
  const r = src('lib/names-relay.js');
  assert.match(r, /'function commit\(bytes32 commitment\)'/);
  assert.match(r, /'function registerFor\(string name, address owner, uint256 deadline, uint256 powNonce, bytes32 secret, bytes sig\) returns \(uint64\)'/);
  assert.match(r, /'function renewFor\(string name, address owner, uint256 deadline, uint256 powNonce, bytes sig\) returns \(uint64\)'/);
  assert.match(r, /NoCommit: 'This name was not reserved first/);
  // 1.5.0 relay (IR-3): an unsigned reservation is stored with no owner ('') and counts against the connection only
  assert.match(r, /const who = signed \? owner\.toLowerCase\(\) : '';/);
  assert.match(r, /Q\.add\.run\(ip, who, action, now\(\), txHash\)/, 'the commitment counts against the limits like any relayed request');
  assert.match(r, /list\.length > 20/);
  assert.match(r, /createTtlCache\(\{ ttlMs: 60_000, max: 20_000, lru: true \}\)/);
});

test('NAMES-02/03/08/11: the names page reserves first, renews with work; lookups go 20 at a time; grace is marked', () => {
  const v = src('web/src/pages/Names.vue');
  assert.match(v, /const commitment = nameCommitment\(n, owner, secret, info\.value\.chainId, info\.value\.contract\);/);
  assert.match(v, /post\('\/names\/commit', \{ owner, commitment, \.\.\.cs \}\)/);
  assert.match(v, /relay\(\{ action: 'register', name: n, powNonce: String\(powNonce\), secret, \.\.\.s \}, /);
  assert.match(v, /work\(n\.name, owner, BigInt\(n\.expiry\)\)/, "a renewal proof of work is bound to the current expiry");
  assert.match(v, /nameDifficulty\(n, info\.value\.difficulty\)/);
  // Release asks on the page itself, never with the browser's own confirm() dialog ("… says")
  assert.doesNotMatch(v, /\bconfirm\(/);
  assert.match(v, /data-test="names-release-ask"/);
  assert.match(v, /data-test="names-release-yes" @click="release"/);
  assert.match(v, /if \(!asking\.value\) \{ asking\.value = true; return; \}/);
  const o = src('web/src/lib/oys-names.js');
  assert.match(o, /\.slice\(0, 20\)/);
  assert.match(o, /if \(n && n\.name && n\.grace\) oysGrace\[a\] = true/);
  assert.match(src('web/src/components/Addr.vue'), /'oys-grace': grace && asName/);
  assert.match(src('web/src/pages/Address.vue'), /data-test="oys-grace"/);
  // the three copies of the names library are one
  const canon = path.join(HERE, '..', '..', 'contracts', 'lib', 'names.mjs');
  if (fs.existsSync(canon)) assert.equal(src('web/src/lib/names.js').replace(/\r/g, ''), fs.readFileSync(canon, 'utf8').replace(/\r/g, ''));
});

test('Names 1.3.0: names are NFTs; a further name is paid from the wallet; transfers warn; Names held on the Address page; no hyphen', () => {
  const v = src('web/src/pages/Names.vue');
  assert.match(v, /api\(\`\/names\/held\?address=\${a}\`\)/);
  assert.match(v, /own\(owner, 'register', \[n, powNonce, secret\], fee\)/, 'a paid name goes from the wallet with the fee, never through the relay');
  assert.match(v, /data-test="names-price"/);
  assert.match(v, /After this, payments sent to \{\{ tf\.name \}\} go to \{\{ tf\.to\.trim\(\) \}\}\./);
  assert.match(v, /data-test="names-transfer-again"/, 'the new address is typed twice');
  assert.match(v, /own\(owner, 'safeTransferFrom', \[owner, to, nameTokenId\(t\.name\)\]\)/);
  assert.match(v, /own\(owner, 'setPrimary', \[n\]\)/);
  assert.match(v, /relay\(\{ action: 'release', name: relName\.value, \.\.\.s \}/);
  assert.match(v, /\/names\/history\?name=/);
  assert.doesNotMatch(v, /hyphen/i);
  const ad = src('web/src/pages/Address.vue');
  assert.match(ad, /data-test="names-held-row"><span>Names held<\/span>/);
  assert.match(ad, /api\(\`\/names\/held\?address=\${addr}\`\)/);
  const r = require('../lib/names-relay.js');
  assert.equal(r.looksLikeName('arnod07'), true);
  assert.equal(r.looksLikeName('arn-od7'), false, 'a-z and 0-9 only');
  const rs = src('lib/names-relay.js');
  assert.match(rs, /RE_NAME = \/\^\(\?=\.\{5,10\}\$\)\(\?!0x\)\[a-z0-9\]\+\$\//);
});

test('Names 1.4.0: extra names cost the fee once and never expire; renewals are free only; history says Bought / Renewed free', () => {
  const v = src('web/src/pages/Names.vue');
  // renew() is non-payable; since SR-04 the wallet renews a received name itself (gas only), never with a value
  assert.doesNotMatch(v, /own\(owner, 'renew', \[[^\]]*\], /, 'no paid renewal from the wallet');
  assert.doesNotMatch(v, /a year unless|renews for \{\{ price \}\}|Renewed for \$\{/);
  assert.match(v, /Extra names cost <b>\{\{ price \}\}<\/b> once; no yearly fee\./);
  assert.match(v, /Extra names cost \{\{ price \}\} once; no yearly fee\./);
  assert.match(v, /const forever = \(n\) => !!n && \(n\.permanent === true \|\| isPermanentExpiry\(n\.expiry\)\)/);
  assert.match(v, /Never expires/);
  assert.match(v, /data-test="names-renew"/);
  // a bought name has no renew button (renewsFree is false for it); contract 1.6.0: only the registrant sees it
  assert.match(v, /const renewsFree = \(n\) => !forever\(n\) && n\.renewsFree !== false;/);
  assert.match(v, /v-if="renewsFree\(n\)" class="btn sm primary"/, 'a bought name has no renew button');
  assert.match(v, /Bought by \$\{short\(e\.owner, 6, 4\)\} \(\$\{coins\(e\.paid\)\}, never expires\)/);
  assert.match(v, /Renewed: 'Renewed free'/);
  const ad = src('web/src/pages/Address.vue');
  assert.match(ad, /v-if="n\.permanent" class="faint" data-test="names-held-forever"> \(bought, never expires\)/);
});

test('Names 1.5.0 (review IR-1..IR-5): signed reservations, the secret in the signature, cancel, received names, live kind on the market', () => {
  const r = src('lib/names-relay.js');
  // IR-3: the reservation counts against a wallet only with its off-chain Commit signature; unsigned ones have a daily budget
  assert.match(r, /async function commitSigned\(c, owner, commitment, deadlineIn, sigIn\)/);
  assert.match(r, /const signed = await commitSigned\(c, owner, commitment, body\.deadline, body\.sig\);/);
  assert.match(r, /NAMES_RELAY_UNSIGNED_DAILY/);
  assert.match(r, /return \{ ok: true, action: 'commit', owner: owner\.toLowerCase\(\), signed, txHash \};/);
  // IR-2: the kind and expiry of a name, live, with the buyer's renewal
  assert.match(r, /if \(p === '\/kind'\) return apiKind\(params\);/);
  assert.match(r, /b\.renewal = b\.renewOpensAt < out\.expiry \? 'in-time' : b\.renewOpensAt < out\.graceEnds \? 'late' : 'lost';/);
  assert.match(r, /registerSignsSecret: atLeast\(s\.version, 1, 5\)/);
  assert.match(src('lib/nftmedia.js'), /live = \(\) => false/);
  assert.match(src('lib/market.js'), /namesCollection\(a\) \? 60e3 : 6 \* 3600e3/);
  assert.match(src('server.js'), /createNftMedia\(\{ rpc, gateway: envFor\('NFT_IPFS_GATEWAY', NETWORK\) \|\| 'https:\/\/ipfs\.io', log, live: namesLive \}\)/);
  // the names page: the Commit signature, the secret only for a 1.5.0 contract, useNonce, received names
  const v = src('web/src/pages/Names.vue');
  assert.match(v, /namesTypedData\('commit', \{ chainId: info\.value\.chainId, contract: info\.value\.contract, commitment, owner, deadline \}\)/);
  assert.match(v, /signed\('register', v15\.value \? \{ name: n, powNonce, secret \} : \{ name: n, powNonce \}\)/, 'a 1.4.0 contract still gets the 1.4.0 signature');
  assert.match(v, /info\.value\.registerSignsSecret === true/);
  assert.match(v, /own\(owner, 'useNonce', \[\]\)/);
  assert.match(v, /data-test="names-cancel-sigs"/);
  assert.match(v, /data-test="names-received"/);
  assert.match(v, /data-test="names-transfer-primary"/);
  // the NFT checkout of a name: kind, expiry, the buyer's renewal, a tick for a late renewal, a second read before buying
  const b = src('web/src/nft/components/NBuy.vue');
  assert.match(b, /\/names\/kind\?name=\$\{encodeURIComponent\(nameText\.value\)\}/);
  assert.match(b, /data-test="n-name-kind"/);
  assert.match(b, /data-test="n-name-late"/);
  assert.match(b, /data-test="n-name-lost"/);
  assert.match(b, /data-test="n-name-ack"/);
  assert.match(b, /const now = await readKind\(\);/);
  assert.match(b, /:disabled="!!step \|\| \(wallet\.account && risky && !ack\)"/);
  assert.match(b, /does not become your primary name by itself/);
});

test('Names on the app host of both networks: menu, app home, guide; the page asks the network for its contract and work', () => {
  const app = src('web/src/App.vue');
  assert.match(app, /^ {4}\['\/names', 'Wallet names', 'names', 'A free name for your wallet, easy to remember'\],$/m, 'the menu item for every network');
  assert.doesNotMatch(app, /isTestnet\(\) \? \[\['\/names'/, 'never only on the Testnet again');
  const home = src('web/src/pages/AppHome.vue');
  const tools = home.slice(home.indexOf('const moreTools'), home.indexOf('const info = ref('));
  const row = tools.indexOf("{ key: 'names', to: '/names', title: 'Wallet names', text: 'A free name for your wallet, easy to remember'");
  assert.ok(row > 0, 'the app home lists Wallet names');
  assert.ok(row < tools.indexOf('...(isTestnet()'), 'before the first network-only list, so on both networks');
  assert.match(src('web/src/components/Knot.vue'), /^ {2}names: \[/m, 'its own mark');
  assert.match(src('web/src/pages/AppDocs.vue'), /\['names', 'Wallet names'\]/);
  assert.match(src('web/src/lib/tour.js'), /names: 'names'/);
  const doc = src('web/src/appdocs/names.md');
  assert.match(doc, /^# Wallet names$/m);
  assert.match(doc, /1,000 \{\{SYMBOL\}\} once/);
  for (const w of [/\bN[E]AR\b/, /quantum-[s]afe/i, /F[i]refox|E[d]ge\b/, /r[u]piah|O[J]K/i]) assert.doesNotMatch(doc, w);
  // no fixed network in the page: contract, chain and the reservation's proof of work come from GET /api/names
  const v = src('web/src/pages/Names.vue');
  assert.doesNotMatch(v, /isTestnet/);
  assert.match(v, /info\.value = await api\('\/names'\);/);
  assert.match(v, /const w = info\.value\.relay && info\.value\.relay\.commitWork;/);
  // review NR3-07: the relay's bits (at most 24) and the relay's day
  assert.match(v, /pow\(\{ kind: 'commit', commitment, owner, chainId: info\.value\.chainId, contract: info\.value\.contract, bits: Math\.min\(MAX_WORK_BITS, Number\(w\.bits\)\), day,/);
  for (const p of ['names', 'chat']) assert.match(src('web/src/lib/net.js'), new RegExp(`APP_PAGES = new Set\\(\\[[^\\]]*'${p}'`));
});
