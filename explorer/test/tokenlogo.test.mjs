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

test('a holder of many tokens starts few reads at once, each with a gas limit, and the cache stays small', async () => {
  let open = 0, most = 0, calls = 0;
  const gases = new Set();
  const big = encodeAbiParameters([{ type: 'string' }], [json({ image: 'data:image/png;base64,' + 'A'.repeat(15000) })]);
  const rpc = async (method, [call]) => {
    calls++; open++; most = Math.max(most, open); gases.add(call.gas);
    await new Promise((r) => setTimeout(r, 2));
    open--;
    return big;
  };
  const logos = createTokenLogos({ rpc });
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0');
  for (let i = 1; i <= 5000; i++) logos.peek(addr(i));
  assert.ok(calls + logos.stats().waiting <= 64 + 4, `queue is bounded (${calls} started, ${logos.stats().waiting} waiting)`);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(most <= 4, `at most 4 reads at once (saw ${most})`);
  assert.deepEqual([...gases], ['0x2dc6c0'], 'every read carries a gas limit, with room for the largest logo we accept');
  for (let i = 5001; i <= 5700; i++) await logos.get(addr(i));
  const st = logos.stats();
  assert.ok(st.bytes <= 8 * 1024 * 1024, `cache kept under 8 MB (${st.bytes})`);
  assert.ok(st.items <= 5000);
});

test('a coin of OysBio shows its own newer picture, without asking the contract', async () => {
  const own = require('../lib/own-logos.js'), a = '0x2bee127ecb52c13183c426657253da8848407175';
  for (const [k, v] of Object.entries(own)) { assert.match(k, /^0x[0-9a-f]{40}$/); assert.equal(pictureOf(v), v, 'small enough and a kind that is shown'); }
  const logos = createTokenLogos({ own, rpc: async () => { throw new Error('asked'); } });
  assert.equal(await logos.get(a.toUpperCase().replace('0X', '0x')), own[a]);
  assert.equal(logos.peek(a), own[a]);
  assert.equal(await logos.get('0x' + '44'.repeat(20)), null);
});
