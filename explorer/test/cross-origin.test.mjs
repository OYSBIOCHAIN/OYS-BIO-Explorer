// Which other sites may POST to the explorer API from the browser: the app and DEX hosts for every POST but sign-in,
// the testnet faucet site (faucet.oys.bio) for POST /api/faucet only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { crossOriginFor, parseFaucetOrigin } = require('../lib/cross-origin.js');

const req = (origin, host = 'explorer-testnet.oys.bio') => ({ headers: { origin, host } });
const cross = crossOriginFor({ origins: ['https://app.oys.bio', 'https://dex.oys.bio', ''], faucetOrigin: 'https://faucet.oys.bio' });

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
