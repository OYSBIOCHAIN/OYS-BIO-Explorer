// The DEX and NFT market page checks of the review of 22 December 2026 (DN1-DN12): web/src/lib/dex-guard.js and where
// the pages use it.
//   node --test explorer/test/dex-nft-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bestExactIn, bestExactOut } from '../web/src/lib/swap-core.js';
import {
  NATIVE_RESERVE, MAX_SLIPPAGE_BPS, trustedToken, trustedPool, routePairs, untrustedHops, pickPool, trustedBySymbol,
  storedSlippage, slippageFromPercent, safeBps, nativeShort, removeOutputs, parseNftPrice, nftPriceWarning, exactPrice, httpsLink,
} from '../web/src/lib/dex-guard.js';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const E = 10n ** 18n;
const W = '0x' + 'a'.repeat(40); // WOYS
const USDC = '0x' + 'b'.repeat(40); // listed
const FAKE = '0x' + 'c'.repeat(40); // a look-alike "USDC", not listed
const MEME = '0x' + 'd'.repeat(40); // not listed
const TOKENS = [
  { address: 'native', symbol: 'OYS', native: true },
  { address: W, symbol: 'WOYS', wrapped: true },
  { address: USDC, symbol: 'USDC', listed: true },
  { address: FAKE, symbol: 'USDC' },
  { address: MEME, symbol: 'MEME' },
];
const tokenOf = (a) => TOKENS.find((t) => t.address === String(a).toLowerCase()) || null;
const pool = (address, t0, t1, r0 = 1000n * E, r1 = 1000n * E, base = t0, quote = t1) => ({ address, token0: t0, token1: t1, reserve0: String(r0), reserve1: String(r1), base, quote });
const P_REAL = pool('0x' + '11'.repeat(20), W, USDC);
const P_FAKE = pool('0x' + '22'.repeat(20), W, FAKE);
const P_MEME = pool('0x' + '33'.repeat(20), W, MEME);
const label = (p) => `${p.base === W ? 'OYS' : tokenOf(p.base).symbol}/${tokenOf(p.quote).symbol}`;
const quoteSymbol = (p) => tokenOf(p.quote).symbol;

test('DN2: only pools of listed tokens, the native coin or WOYS are trusted', () => {
  assert.equal(trustedToken(tokenOf(USDC), W), true);
  assert.equal(trustedToken(tokenOf('native'), W), true);
  assert.equal(trustedToken(tokenOf(W), W), true);
  assert.equal(trustedToken(tokenOf(FAKE), W), false);
  assert.equal(trustedToken(null, W), false);
  assert.equal(trustedPool(P_REAL, tokenOf, W), true);
  assert.equal(trustedPool(P_FAKE, tokenOf, W), false);
});

test('DN2: a ?pair label and the default never open a pool of unlisted tokens; an address may', () => {
  const opts = { label, tokenOf, woys: W, quoteSymbol };
  // the fake pool comes first (deeper) and has the same label as the real one
  const pools = [P_FAKE, P_MEME, P_REAL];
  assert.equal(pickPool(pools, 'oys-usdc', opts), P_REAL);
  assert.equal(pickPool(pools, '', opts), P_REAL);
  assert.equal(pickPool(pools, 'oys-meme', opts), P_REAL, 'a label of an unlisted pool falls back to a trusted pool');
  assert.equal(pickPool(pools, P_FAKE.address.toUpperCase().replace('0X', '0x'), opts), P_FAKE, 'a pasted address opens that pool');
  // no trusted pool at all: nothing is chosen, the page asks the visitor to choose
  assert.equal(pickPool([P_FAKE, P_MEME], 'oys-usdc', opts), null);
  assert.equal(pickPool([P_FAKE, P_MEME], undefined, opts), null);
  assert.equal(pickPool([], 'x', opts), null);
});

test('DN7: a symbol only selects a listed token', () => {
  assert.equal(trustedBySymbol(TOKENS, 'usdc', W).address, USDC);
  assert.equal(trustedBySymbol(TOKENS.filter((t) => t.address !== USDC), 'USDC', W), null);
  assert.equal(trustedBySymbol(TOKENS, 'meme', W), null);
  assert.equal(trustedBySymbol(TOKENS, 'oys', W).address, 'native');
});

test('DN8: routes go through listed middle tokens first; an unlisted hop is only used when nothing else exists, and is named', () => {
  const ETH = '0x' + 'e'.repeat(40);
  TOKENS.push({ address: ETH, symbol: 'ETH', listed: true });
  try {
    // USDC -> ETH: via WOYS (trusted, shallow) or via MEME (unlisted, much deeper so a better price)
    const pairs = [
      pool('0x' + '41'.repeat(20), USDC, W, 1000n * E, 1000n * E),
      pool('0x' + '42'.repeat(20), W, ETH, 1000n * E, 1000n * E),
      pool('0x' + '43'.repeat(20), USDC, MEME, 10n ** 9n * E, 10n ** 9n * E),
      pool('0x' + '44'.repeat(20), MEME, ETH, 10n ** 9n * E, 10n ** 9n * E),
    ];
    const all = bestExactIn(pairs, USDC, ETH, 100n * E);
    assert.deepEqual(all.path, [USDC, MEME, ETH], 'without the filter the unlisted hop wins');
    assert.deepEqual(untrustedHops(all.path, tokenOf, W), [MEME]);
    const safe = bestExactIn(routePairs(pairs, USDC, ETH, tokenOf, W), USDC, ETH, 100n * E);
    assert.deepEqual(safe.path, [USDC, W, ETH]);
    assert.deepEqual(untrustedHops(safe.path, tokenOf, W), []);
    const safeOut = bestExactOut(routePairs(pairs, USDC, ETH, tokenOf, W), USDC, ETH, 10n * E);
    assert.deepEqual(safeOut.path, [USDC, W, ETH]);
    // the route's own ends may be unlisted (the ticket warns about them separately)
    assert.equal(routePairs(pairs, USDC, MEME, tokenOf, W).length, 4);
    assert.equal(routePairs(pairs, USDC, ETH, tokenOf, W).length, 2, 'between two listed tokens, pools of MEME are left out');
    // only an unlisted route exists: the filter finds nothing, the page falls back and names the hop
    const only = pairs.slice(2);
    assert.equal(bestExactIn(routePairs(only, USDC, ETH, tokenOf, W), USDC, ETH, E), null);
    assert.deepEqual(untrustedHops(bestExactIn(only, USDC, ETH, E).path, tokenOf, W), [MEME]);
  } finally {
    TOKENS.pop();
  }
});

test('DN9: slippage is a whole number of basis points from 1 to 1500', () => {
  assert.equal(MAX_SLIPPAGE_BPS, 1500);
  assert.equal(storedSlippage('50'), 50);
  assert.equal(storedSlippage('12.5'), null, 'a fraction would break BigInt');
  assert.equal(storedSlippage('0'), null);
  assert.equal(storedSlippage('5000'), null, 'the old 50% maximum is no longer accepted');
  assert.equal(storedSlippage(null), null);
  assert.equal(storedSlippage('abc'), null);
  assert.deepEqual(slippageFromPercent('0.5'), { bps: 50 });
  assert.deepEqual(slippageFromPercent('15'), { bps: 1500 });
  assert.match(slippageFromPercent('0.001').error, /smallest/);
  assert.match(slippageFromPercent('16').error, /largest/);
  assert.match(slippageFromPercent('-1').error, /number/);
  assert.match(slippageFromPercent('').error, /number/);
  assert.equal(safeBps(12.6), 13);
  assert.equal(safeBps('x'), 50);
  assert.equal(safeBps(9999), 50);
});

test('DN4 and DN10: a native payment keeps 0.05 OYS for the fee', () => {
  assert.equal(NATIVE_RESERVE, 5n * 10n ** 16n);
  const bal = 10n * E;
  assert.equal(nativeShort(bal - NATIVE_RESERVE, bal), false);
  assert.equal(nativeShort(bal - NATIVE_RESERVE + 1n, bal), true);
  assert.equal(nativeShort(bal, bal), true, 'the whole balance leaves nothing for the fee');
});

test('DN3: what pool tokens are worth comes from the reserves and supply read on the chain', () => {
  assert.deepEqual(removeOutputs(10n * E, 1000n * E, 4000n * E, 100n * E), [100n * E, 400n * E]);
  assert.throws(() => removeOutputs(1n, 1n, 1n, 0n), /no pool tokens/);
});

test('DN11: an NFT price has at most 18 decimals, is above 0 and fits the market', () => {
  assert.equal(parseNftPrice('1.5'), 15n * 10n ** 17n);
  assert.equal(parseNftPrice('0.000000000000000001'), 1n);
  assert.throws(() => parseNftPrice('0.0000000000000000001'), /18 decimals/);
  assert.throws(() => parseNftPrice('0'), /greater than 0/);
  assert.throws(() => parseNftPrice('1e3'), /greater than 0/);
  assert.throws(() => parseNftPrice(''), /greater than 0/);
  assert.throws(() => parseNftPrice('400000000000000000000'), /larger than the market accepts/);
  assert.equal(parseNftPrice('340282366920938463463'), 340282366920938463463n * E);
  // under half of the floor or the last sale: a warning
  assert.match(nftPriceWarning(E, { floorWei: String(10n * E) }), /half of the collection's lowest price/);
  assert.match(nftPriceWarning(E, { lastSale: '2.5' }), /half of its last sale/);
  assert.equal(nftPriceWarning(5n * E, { floorWei: String(10n * E), lastSale: '10' }), '');
  assert.equal(nftPriceWarning(E, {}), '');
  assert.equal(nftPriceWarning(E, { floorWei: null, lastSale: 'junk' }), '');
});

test('DN5: the checkout shows every digit of what is paid', () => {
  assert.equal(exactPrice('1234567890123456789'), '1.234567890123456789');
  assert.equal(exactPrice(10n ** 21n), '1000');
});

test('DN12: metadata links only for https, with the host', () => {
  assert.deepEqual(httpsLink('https://ipfs.io/ipfs/abc/1.json'), { href: 'https://ipfs.io/ipfs/abc/1.json', host: 'ipfs.io' });
  assert.equal(httpsLink('http://example.com/1.json'), null);
  assert.equal(httpsLink('javascript:alert(1)'), null);
  assert.equal(httpsLink('data:text/html,hi'), null);
  assert.equal(httpsLink('ipfs://abc'), null);
  assert.equal(httpsLink(null), null);
});

test('the pages use the checks (DN1-DN12)', () => {
  const nft = read('nft/lib.js');
  // every market transaction checks the pinned market first
  for (const fn of ['buy', 'cancel', 'list', 'approveOnly', 'withdraw']) {
    const body = nft.slice(nft.indexOf(`export async function ${fn}(`)).split('\nexport ')[0];
    assert.match(body, /await pinnedMarket\(marketAddr\)/, `${fn} checks the market pin`);
    assert.ok(body.indexOf('pinnedMarket') < body.indexOf('send('), `${fn} checks before it sends`);
  }
  assert.match(nft, /fundsMismatch\(\(await network\(\)\)\.chainId, 'nftMarket', marketAddr\)/);
  assert.match(nft, /parseNftPrice\(priceText\)/);
  assert.match(read('pages/Market.vue'), /await pinnedMarket\(info\.value && info\.value\.address\);\s*await fn\(\);/);
  const dex = read('lib/dex.js');
  const rm = dex.slice(dex.indexOf('export async function removeLiquidity'));
  assert.match(rm.split('\n}\n')[0], /call\(p\.address, PAIR_ABI, 'getReserves'\)[\s\S]*call\(p\.address, PAIR_ABI, 'totalSupply'\)/);
  assert.doesNotMatch(rm.split('\n}\n')[0], /BigInt\(p\.totalSupply\)|BigInt\(p\.reserve0\)/);
  assert.match(dex, /routePairs\(pools\(\), a, b, tokenOf, dex\.info\.woys\)/);
  assert.match(dex, /storedSlippage\(localStorage\.getItem\('oys_slippage_bps'\)\)/);
  assert.doesNotMatch(read('pages/Swap.vue'), /dex\.info\.pairs\[0\]/);
  assert.match(read('pages/Trade.vue'), /pickPool\(pools\.value, route\.query\.pair/);
  assert.match(read('pages/Trade.vue'), /data-test="choose-market"/);
  assert.match(read('pages/Bridge.vue'), /trustedBySymbol\(dex\.info\.tokens, t, dex\.info\.woys\)/);
  assert.match(read('pages/Bridge.vue'), /data-test="bridge-unlisted"/);
  const ticket = read('components/SwapTicket.vue');
  assert.match(ticket, /nativeShort\(spendIn\.value, balIn\.value\)/);
  assert.match(ticket, /withSlippage\(inWei\.value, prefs\.slippageBps, true\)/);
  assert.match(ticket, /data-test="unlisted-hop"/);
  assert.match(ticket, /slippageFromPercent\(slipText\.value\)/);
  assert.match(read('pages/Liquidity.vue'), /nativeShort\(w, balanceOf\(t\)\)/);
  const buy = read('nft/components/NBuy.vue');
  assert.match(buy, /exactPrice\(props\.item\.priceWei\)/);
  assert.match(buy, /<NMark :c="col" short \/>/);
  assert.doesNotMatch(buy, /price\(item\.price\)/);
  const item = read('nft/pages/Item.vue');
  assert.match(item, /metaLink\.href/);
  assert.doesNotMatch(item, /:href="meta\.metadataUrl"/);
  assert.match(item, /data-test="n-price-warn"/);
});
