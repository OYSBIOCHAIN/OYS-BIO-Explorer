// Token pictures (lib/tokenlogo.js): only small on-chain data: images are shown, never remote links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeAbiParameters } from 'viem';

const require = createRequire(import.meta.url);
const { createTokenLogos, pictureOf } = require('../lib/tokenlogo.js');
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const json = (o) => 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(o));

test('the picture inside on-chain ERC-7572 JSON is used; links, scripts and big images are not', () => {
  assert.equal(pictureOf(json({ name: 'Kopi', image: PNG })), PNG);
  assert.equal(pictureOf('data:application/json;base64,' + Buffer.from(JSON.stringify({ image: PNG })).toString('base64')), PNG);
  assert.equal(pictureOf(PNG), PNG);
  assert.equal(pictureOf(json({ image: 'https://example.org/logo.png' })), null);
  assert.equal(pictureOf(json({ image: 'data:image/svg+xml;base64,PHN2Zz4=' })), null);
  assert.equal(pictureOf(json({ image: 'data:image/png;base64,' + 'A'.repeat(20000) })), null);
  assert.equal(pictureOf('ipfs://bafy/collection.json'), null);
  assert.equal(pictureOf('data:application/json,{not json'), null);
});

test('logos are read from contractURI() and cached; contracts without it have none', async () => {
  let calls = 0;
  const encoded = encodeAbiParameters([{ type: 'string' }], [json({ image: PNG })]);
  const rpc = async (method, [call]) => {
    calls++;
    if (call.to === '0x' + '11'.repeat(20)) return encoded;
    throw new Error('execution reverted');
  };
  const logos = createTokenLogos({ rpc });
  assert.equal(await logos.get('0x' + '11'.repeat(20)), PNG);
  assert.equal(await logos.get('0x' + '11'.repeat(20)), PNG);
  assert.equal(calls, 1, 'cached');
  assert.equal(await logos.get('0x' + '22'.repeat(20)), null);
  assert.equal(logos.peek('0x' + '33'.repeat(20)), null, 'lists answer at once');
});
