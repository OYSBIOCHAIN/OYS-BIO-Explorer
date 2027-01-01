// Which other sites may POST to the explorer API from the browser: the app and DEX hosts for every POST but sign-in,
// the testnet faucet site (faucet.oys.bio) for POST /api/faucet only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { crossOriginFor, parseFaucetOrigin, walletPostFor, fromWalletFor } = require('../lib/cross-origin.js');

const req = (origin, host = 'explorer-testnet.oys.bio') => ({ headers: { origin, host } });
const cross = crossOriginFor({ origins: ['https://app.oys.bio', 'https://dex.oys.bio', ''], faucetOrigin: 'https://faucet.oys.bio', airdropOrigin: 'https://airdrop.oys.bio' });

test('airdrop site: to join and the check of the month only', () => {
  for (const p of ['/tasks/join', '/tasks/check', '/mining/submit', '/mining/convert']) assert.equal(cross(req('https://airdrop.oys.bio'), p), 'https://airdrop.oys.bio', p);
  for (const p of ['/tasks', '/tasks/early', '/mining', '/faucet', '/call', '/auth/login', '/tasks/join/x']) assert.equal(cross(req('https://airdrop.oys.bio'), p), '', p);
});

test('faucet site: POST /faucet only', () => {
  assert.equal(cross(req('https://faucet.oys.bio'), '/faucet'), 'https://faucet.oys.bio');
  for (const p of ['/call', '/verify', '/xchain/quote', '/faucet/x', '/auth/login', '/privacy/relay'])
    assert.equal(cross(req('https://faucet.oys.bio'), p), '', p);
});

test('app and DEX hosts: every POST except sign-in', () => {
  assert.equal(cross(req('https://app.oys.bio'), '/call'), 'https://app.oys.bio');
  assert.equal(cross(req('https://dex.oys.bio'), '/faucet'), 'https://dex.oys.bio');
  assert.equal(cross(req('https://app.oys.bio'), '/auth/login'), '');
});

test('other origins, no origin and same host are refused or need no CORS', () => {
  assert.equal(cross(req('https://evil.example'), '/faucet'), '');
  assert.equal(cross(req('http://faucet.oys.bio'), '/faucet'), '');
  assert.equal(cross(req('https://faucet.oys.bio.evil.example'), '/faucet'), '');
  assert.equal(cross(req(''), '/faucet'), '');
  assert.equal(cross(req('https://app.oys.bio', 'app.oys.bio'), '/call'), '');
});

test('without FAUCET_ORIGIN the faucet site gets nothing', () => {
  const plain = crossOriginFor({ origins: ['https://app.oys.bio'] });
  assert.equal(plain(req('https://faucet.oys.bio'), '/faucet'), '');
});

test('FAUCET_ORIGIN must be a bare https origin', () => {
  assert.equal(parseFaucetOrigin(''), '');
  assert.equal(parseFaucetOrigin(undefined), '');
  assert.equal(parseFaucetOrigin('https://faucet.oys.bio/'), 'https://faucet.oys.bio');
  assert.equal(parseFaucetOrigin('https://Faucet.OYS.bio'), 'https://faucet.oys.bio');
  for (const bad of ['http://faucet.oys.bio', 'https://faucet.oys.bio/path', '*', 'faucet.oys.bio', 'https://a.b,https://c.d'])
    assert.throws(() => parseFaucetOrigin(bad), /FAUCET_ORIGIN/, bad);
});

test('OysBio Wallet may hand locked messages to the chat relay, and nothing else (wallet 0.10.0)', () => {
  const W = 'chrome-extension://ehlhmoebnkcbjifpooeaalihnacjoodc';
  const ok = walletPostFor(W);
  const req = (origin) => ({ headers: origin ? { origin } : {} });
  assert.equal(ok(req(W), '/chat/relay'), true);
  for (const p of ['/faucet', '/call', '/multisig/propose', '/private/order', '/privacy/relay', '/auth/login', '/chat/relay/', '/chat']) assert.equal(ok(req(W), p), false, p);
  for (const o of ['chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'https://app.oys.bio', 'null', '']) assert.equal(ok(req(o), '/chat/relay'), false, o);
  assert.equal(walletPostFor('')(req(''), '/chat/relay'), false); // no wallet named: none
  assert.equal(walletPostFor('https://evil.example')(req('https://evil.example'), '/chat/relay'), false); // only an extension origin
});

test('wallet 0.10.8: group sends (relay-many); only the Chrome wallet origin counts (SR-11)', () => {
  const W = 'chrome-extension://ehlhmoebnkcbjifpooeaalihnacjoodc';
  const F = 'moz-extension://3f2a9c1e-7b4d-4e8a-9c21-0a1b2c3d4e5f';
  const req = (origin) => ({ headers: origin ? { origin } : {} });
  assert.equal(walletPostFor(W)(req(W), '/chat/relay-many'), true);
  for (const p of ['/chat/relay', '/chat/relay-many', '/names/relay', '/names/commit', '/faucet']) assert.equal(walletPostFor(W)(req(F), p), false, p);
  for (const o of [F, 'moz-extension://not-a-uuid', F + '/', F.toUpperCase()]) assert.equal(fromWalletFor(W)(req(o)), false, o);
  assert.equal(fromWalletFor('')(req(F)), false);
});

// the wallet posts step one of a name registration to /names/commit; from its own origin that is accepted like /names/relay
test('wallet names: /names/commit and /names/relay from the wallet origin, nothing else new (SR-11)', () => {
  const W = 'chrome-extension://ehlhmoebnkcbjifpooeaalihnacjoodc';
  const req = (origin) => ({ headers: origin ? { origin } : {} });
  const ok = walletPostFor(W);
  assert.equal(ok(req(W), '/names/commit'), true);
  assert.equal(ok(req(W), '/names/relay'), true);
  for (const p of ['/names/commit/', '/names', '/names/history', '/names/commitx']) assert.equal(ok(req(W), p), false, p);
  for (const o of ['https://evil.example', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', '']) assert.equal(ok(req(o), '/names/commit'), false, o);
});

// the private orders of the wallet (/api/shielded) use the same check, so a wrong WALLET_ORIGIN opens nothing
test('only a real extension origin counts as the wallet, for the private orders as for the relay', () => {
  const W = 'chrome-extension://ehlhmoebnkcbjifpooeaalihnacjoodc';
  const req = (origin) => ({ headers: origin ? { origin } : {} });
  assert.equal(fromWalletFor(W)(req(W)), true);
  for (const o of ['chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'https://app.oys.bio', 'null', '', W + '/', W.toUpperCase()]) assert.equal(fromWalletFor(W)(req(o)), false, o);
  for (const bad of ['null', '', 'https://evil.example', 'chrome-extension://short', W + '/', undefined]) assert.equal(fromWalletFor(bad)(req(String(bad))), false, String(bad));
});

test('a page of the DEX or NFT host may POST to that same host; sign-in and other origins stay refused (EB4)', async () => {
  const { ownHostFor } = require('../lib/cross-origin.js');
  const own = ownHostFor(['https://dex.oys.bio', 'https://nft.oys.bio', '']);
  const req = (origin, host) => ({ headers: { origin, host } });
  assert.equal(own(req('https://dex.oys.bio', 'dex.oys.bio'), '/call'), true);
  assert.equal(own(req('https://nft.oys.bio', 'nft.oys.bio'), '/call'), true);
  assert.equal(own(req('https://dex.oys.bio', 'dex.oys.bio'), '/auth/login'), false, 'sign-in is not opened');
  assert.equal(own(req('https://dex.oys.bio', 'explorer.oys.bio'), '/call'), false, 'only the same host');
  assert.equal(own(req('https://evil.example', 'evil.example'), '/call'), false);
  assert.equal(own(req('', 'dex.oys.bio'), '/call'), false);
});
