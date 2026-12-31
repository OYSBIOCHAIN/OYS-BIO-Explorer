import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeAbiParameters } from 'viem';

const require = createRequire(import.meta.url);
const N = require('../lib/nftmedia.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
const TOKEN = '0x' + 'ab'.repeat(20);
const str = (s) => encodeAbiParameters([{ type: 'string' }], [s]);

test('private, loopback, link-local, reserved and non-global addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.9', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::1', '::', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '64:ff9b::a00:1', '2001:db8::1', '2002:a00::1', '100::1', 'not-an-ip']) {
    assert.equal(N.isBlockedIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '104.16.0.1', '2606:4700::1111', '2a01:4f8::1']) assert.equal(N.isBlockedIp(ip), false, ip);
});

test('only public https addresses on port 443 are fetched', () => {
  for (const u of ['http://example.com/a.png', 'https://user:pw@example.com/a', 'https://example.com:8443/a', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://169.254.169.254/latest/meta-data',
    'https://localhost/a', 'https://printer.local/a', 'https://intranet/a', 'https://db.internal/a', 'ftp://example.com/a', 'file:///etc/passwd', 'not a url']) {
    assert.throws(() => N.checkUrl(u), (e) => e.nft === true, u);
  }
  assert.equal(N.checkUrl('https://example.com/x.json').hostname, 'example.com');
  assert.equal(N.checkUrl('https://example.com:443/x').hostname, 'example.com');
});

test('a host name that resolves to a private address is refused when connecting', async () => {
  const r = await new Promise((resolve) => N.checkedLookup('localhost', { all: true }, (err, a) => resolve({ err, a })));
  assert.ok(r.err && /private or reserved|could not be found/.test(r.err.message), r.err && r.err.message);
});

test('pictures are recognised by their first bytes, not by what the server claims', () => {
  assert.equal(N.sniffImage(PNG), 'image/png');
  assert.equal(N.sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(N.sniffImage(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(N.sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(N.sniffImage(SVG), 'image/svg+xml');
  assert.equal(N.sniffImage(Buffer.from('<!DOCTYPE html><html><script>alert(1)</script>')), null);
  assert.equal(N.sniffImage(Buffer.from('{"image":"x"}')), null);
  // comments before <svg>, and a picture that is nothing but comments: the answer comes at once
  const svg = (s) => N.sniffImage(Buffer.from(s));
  assert.equal(svg('<!-- a --><!---->\n <!DOCTYPE svg PUBLIC "x"><svg>'), 'image/svg+xml'); assert.equal(svg('<?xml version="1.0"?><!-- <svg> -->  <svg >'), 'image/svg+xml');
  assert.equal(svg('<!-- <svg> '), null); assert.equal(svg('<!-- a --><html><svg>'), null);
  const t = Date.now(); for (const s of ['<!---->'.repeat(200), '<!---->'.repeat(200) + '<svg', '<!--'.repeat(400), '<?xml ' + '<!-->'.repeat(300)]) assert.equal(svg(s), null); assert.ok(Date.now() - t < 200);
});

test('ipfs, ar and https addresses become https links; everything else is dropped', () => {
  assert.deepEqual(N.publicUrl('ipfs://bafyabc/1.json', 'https://ipfs.io'), { url: 'https://ipfs.io/ipfs/bafyabc/1.json', source: 'ipfs' });
  assert.deepEqual(N.publicUrl('ipfs://ipfs/bafyabc', 'https://gw.example'), { url: 'https://gw.example/ipfs/bafyabc', source: 'ipfs' });
  assert.equal(N.publicUrl('ipfs://bafy/../../etc', 'https://ipfs.io'), null);
  assert.equal(N.publicUrl('ar://' + 'a'.repeat(43), 'https://ipfs.io').url, 'https://arweave.net/' + 'a'.repeat(43));
  assert.equal(N.publicUrl('https://example.com/a.png', '').source, 'https');
  assert.equal(N.publicUrl('http://example.com/a.png', ''), null);
  assert.equal(N.publicUrl('javascript:alert(1)', ''), null);
});

function fakeChain({ tokenUri, uri } = {}) {
  return async (method, [call]) => {
    assert.equal(method, 'eth_call');
    if (call.data.startsWith('0xc87b56dd')) {
      if (tokenUri == null) throw new Error('execution reverted');
      return str(tokenUri);
    }
    if (call.data.startsWith('0x0e89341c')) {
      if (uri == null) throw new Error('execution reverted');
      return str(uri);
    }
    if (call.data === '0xe8a3d485') throw new Error('execution reverted');
    throw new Error('unexpected call');
  };
}
function fakeWeb(routes) {
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    const r = routes[url];
    if (!r) throw Object.assign(new Error('the host answered 404'), { nft: true });
    return typeof r === 'function' ? r() : r;
  };
  return { get, calls };
}

test('off-chain metadata and picture are fetched and returned as a data URI', async () => {
  const web = fakeWeb({
    'https://meta.example/7.json': { body: Buffer.from(JSON.stringify({ name: 'Item ‮7', description: 'A test item', image: 'ipfs://bafypic/7.png' })) },
    'https://ipfs.io/ipfs/bafypic/7.png': { body: PNG, type: 'text/plain' },
  });
  const m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/7.json' }), get: web.get });
  const r = await m.media(TOKEN, '7');
  assert.equal(r.standard, 'ERC-721');
  assert.equal(r.name, 'Item 7', 'bidi and control characters are removed');
  assert.equal(r.imageType, 'image/png', 'the type comes from the bytes, not the header');
  assert.equal(r.image, 'data:image/png;base64,' + PNG.toString('base64'));
  assert.deepEqual(r.sources, { metadata: 'https', image: 'ipfs' });
  assert.equal(r.metadataUrl, 'https://meta.example/7.json');
  assert.equal(r.error, null);
  await m.media(TOKEN, '7');
  assert.equal(web.calls.length, 2, 'the second request is served from the cache');
  assert.equal(m.metrics().cached, 1);
});

test('ERC-1155: the {id} in the uri is replaced by the 64-digit hex id', async () => {
  const id64 = (255n).toString(16).padStart(64, '0');
  const web = fakeWeb({ [`https://meta.example/${id64}.json`]: { body: Buffer.from(JSON.stringify({ name: 'Sword', image: 'https://img.example/s.svg' })) }, 'https://img.example/s.svg': { body: SVG } });
  const m = N.createNftMedia({ rpc: fakeChain({ uri: 'https://meta.example/{id}.json' }), get: web.get });
  const r = await m.media(TOKEN, '255');
  assert.equal(r.standard, 'ERC-1155');
  assert.equal(r.imageType, 'image/svg+xml');
  assert.match(r.image, /^data:image\/svg\+xml;base64,/);
});

test('metadata and picture stored on the chain need no fetch', async () => {
  const meta = Buffer.from(JSON.stringify({ name: 'On chain', image_data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })).toString('base64');
  const web = fakeWeb({});
  const m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'data:application/json;base64,' + meta }), get: web.get });
  const r = await m.media(TOKEN, '1');
  assert.equal(r.sources.metadata, 'onchain');
  assert.equal(r.sources.image, 'onchain');
  assert.match(r.image, /^data:image\/svg\+xml;base64,/);
  assert.equal(web.calls.length, 0);
});

test('a redirect to a private address is refused, and so are endless redirects', async () => {
  let web = fakeWeb({
    'https://meta.example/1.json': { body: Buffer.from(JSON.stringify({ image: 'https://img.example/1.png' })) },
    'https://img.example/1.png': { redirect: 'https://169.254.169.254/latest/meta-data/' },
  });
  let m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/1.json' }), get: web.get });
  let r = await m.media(TOKEN, '1');
  assert.equal(r.image, null);
  assert.match(r.error, /private or reserved/);
  assert.ok(!web.calls.some((u) => u.includes('169.254')), 'the private address is never requested');
  assert.equal(r.imageUrl, 'https://img.example/1.png');
  assert.equal(m.metrics().refused, 1);

  web = fakeWeb({ 'https://meta.example/2.json': { redirect: '/2.json?again' }, 'https://meta.example/2.json?again': { redirect: '/2.json' } });
  web.get = ((inner) => async (url) => (url.endsWith('again') ? { redirect: '/2.json' } : inner(url)))(web.get);
  m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/2.json' }), get: web.get });
  r = await m.media(TOKEN, '2');
  assert.match(r.error, /too many redirects/);
});

test('an image address that serves a web page is not passed on', async () => {
  const web = fakeWeb({
    'https://meta.example/3.json': { body: Buffer.from(JSON.stringify({ image: 'https://img.example/3.png' })) },
    'https://img.example/3.png': { body: Buffer.from('<html><script>steal()</script></html>'), type: 'image/png' },
  });
  const m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/3.json' }), get: web.get });
  const r = await m.media(TOKEN, '3');
  assert.equal(r.image, null);
  assert.match(r.error, /not a PNG, JPEG, GIF, WebP or SVG/);
});

test('failures are cached too, metadata errors are reported, bad input is refused', async () => {
  const web = fakeWeb({ 'https://meta.example/4.json': { body: Buffer.from('not json') } });
  const m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/4.json' }), get: web.get });
  assert.match((await m.media(TOKEN, '4')).error, /not valid JSON/);
  await m.media(TOKEN, '4');
  assert.equal(web.calls.length, 1);
  assert.match((await N.createNftMedia({ rpc: fakeChain({ tokenUri: 'http://meta.example/5.json' }), get: web.get }).media(TOKEN, '5')).error, /not https, ipfs or ar/);
  assert.match((await N.createNftMedia({ rpc: fakeChain({}), get: web.get }).media(TOKEN, '5')).error, /no tokenURI or uri/);
  await assert.rejects(m.media('0x12', '1'), (e) => e.status === 400);
  await assert.rejects(m.media(TOKEN, '-1'), (e) => e.status === 400);
  await assert.rejects(m.media(TOKEN, (2n ** 256n).toString()), (e) => e.status === 400);
});

test('at most 4 fetches run at once; a long queue is answered with "busy"', async () => {
  let running = 0;
  let peak = 0;
  const release = [];
  const get = (url) => new Promise((resolve) => {
    running++;
    peak = Math.max(peak, running);
    release.push(() => {
      running--;
      resolve(url.endsWith('.json') ? { body: Buffer.from('{"name":"x"}') } : { body: PNG });
    });
  });
  const m = N.createNftMedia({ rpc: async (_, [c]) => str(`https://meta.example/${BigInt('0x' + c.data.slice(10))}.json`), get });
  const all = Array.from({ length: 50 }, (_, i) => m.media(TOKEN, String(i)).catch((e) => e));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(peak, 4);
  while (release.length) {
    release.shift()();
    await new Promise((r) => setTimeout(r, 1));
  }
  const out = await Promise.all(all);
  const busy = out.filter((x) => x instanceof Error && x.status === 503).length;
  assert.equal(busy, 6, '4 running + 40 waiting, the rest refused');
  assert.equal(peak, 4);
});

test('the module loads under the systemd sandbox, where listing network interfaces fails', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['-e', [
    "const os = require('os');",
    "os.networkInterfaces = () => { throw Object.assign(new Error('Unknown system error 97'), { errno: 97 }); };",
    "process.env.NFT_PROXY_BLOCK = '203.0.114.7';",
    "const N = require(process.argv[1]);",
    "console.log(typeof N.createNftMedia, N.isBlockedIp('8.8.8.8'), N.isBlockedIp('203.0.114.7'));",
  ].join('\n'), require.resolve('../lib/nftmedia.js')], { encoding: 'utf8' });
  assert.equal(out.trim(), 'function false true', 'loads, and NFT_PROXY_BLOCK addresses are refused');
});

test('traits come from the metadata; the market reads metadata without the picture; a collection describes itself', async () => {
  const web = fakeWeb({
    'https://meta.example/9.json': { body: Buffer.from(JSON.stringify({ name: 'Nine', image: 'ipfs://bafypic/9.png', attributes: [{ trait_type: 'Color', value: 'Teal' }, { trait_type: 'Level', value: 3, display_type: 'number' }, { trait_type: 'Bad', value: { x: 1 } }, { value: 'No type' }, { trait_type: 'Hidden‮', value: 'x‮y' }] })) },
    'https://ipfs.io/ipfs/bafypic/9.png': { body: PNG },
  });
  const m = N.createNftMedia({ rpc: fakeChain({ tokenUri: 'https://meta.example/9.json' }), get: web.get });
  const meta = await m.metadata(TOKEN, '9');
  assert.deepEqual(meta.attributes, [{ type: 'Color', value: 'Teal' }, { type: 'Level', value: '3', display: 'number' }, { type: 'Trait', value: 'No type' }, { type: 'Hidden', value: 'xy' }], 'objects left out, hidden characters removed');
  assert.equal(meta.name, 'Nine');
  assert.equal(meta.imageUrl, 'https://ipfs.io/ipfs/bafypic/9.png');
  assert.equal(web.calls.length, 1, 'the picture is not fetched for the metadata');
  const full = await m.media(TOKEN, '9');
  assert.equal(full.attributes.length, 4);
  assert.equal(full.imageType, 'image/png');
  assert.equal(web.calls.length, 2, 'the metadata comes from the cache; the picture is fetched once');
  await assert.rejects(m.metadata(TOKEN, '-1'), (e) => e.status === 400);

  assert.equal((await m.contractMeta(TOKEN)).error, 'no contractURI', 'a contract without contractURI()');
  const col = encodeURIComponent(JSON.stringify({ name: 'Reef', description: 'A collection about the reef', image: 'data:image/png;base64,' + PNG.toString('base64') }));
  const rpc = async (method, [call]) => {
    if (call.data === '0xe8a3d485') return str('data:application/json;charset=utf-8,' + col);
    throw new Error('execution reverted');
  };
  const cm = N.createNftMedia({ rpc, get: fakeWeb({}).get });
  assert.equal(cm.cachedContractMeta(TOKEN), undefined, 'nothing cached before the first read');
  const c = await cm.contractMeta(TOKEN);
  assert.equal(c.name, 'Reef');
  assert.equal(c.description, 'A collection about the reef');
  assert.equal(c.imageType, 'image/png');
  assert.equal(cm.cachedContractMeta(TOKEN.toUpperCase().replace('0X', '0x')).name, 'Reef', 'the cached read, whatever the case of the address');
  assert.equal(m.cachedContractMeta(TOKEN).image, null, 'a contract without contractURI() is cached without a picture');
});
