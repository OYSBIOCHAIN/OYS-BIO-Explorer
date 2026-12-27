// app.oys.bio/pay and the Chat, Mail, Payments cards (27 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { receiver, amount, plain, coinRequest, MAX_WEI } from '../web/src/lib/pay-link.js';
import { qrDrawing } from '../web/src/lib/qr-mark.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');
const A = '0x33127A76F6F5f213E0366599fFF35E394e618af7';

test('receiver: checksum, typing mistakes, zero address', () => {
  assert.equal(receiver(A.toLowerCase()).address, A);
  assert.equal(receiver(` ${A} `).address, A);
  assert.ok(receiver(A.replace('7A', '7a')).error);
  assert.ok(receiver(A.slice(0, 41)).error);
  assert.ok(receiver('0x' + '0'.repeat(40)).error);
  assert.deepEqual(receiver(''), { error: '' });
});
test('amount: exact wei, no commas, exponents, signs or more than 18 decimals', () => {
  assert.equal(amount('2.5').wei, 2500000000000000000n);
  assert.equal(amount('0.000000000000000001').wei, 1n);
  assert.equal(amount('100000000').wei, MAX_WEI);
  for (const bad of ['1,5', '1,250.5', '1e3', '-1', '+1', '0', '0.0', '.', 'abc', '0x10', '1 2', '100000000.1', '0.0000000000000000001', '٣']) assert.ok(amount(bad).error, bad);
  for (const t of ['2.5', '1', '0.000000000000000001', '12345.678']) assert.equal(plain(amount(t).wei), t);
});
test('the link: coin of the network, plain wei', () => {
  assert.equal(coinRequest(A, 69797, amount('2.5').wei), `ethereum:${A}@69797?value=2500000000000000000`);
  for (const id of [0, -1, 1.5, NaN]) assert.throws(() => coinRequest(A, id, 1n));
  assert.throws(() => coinRequest(A, 69797, 0n));
});
const pay = path.join(HERE, '..', '..', 'wallet', 'src', 'core', 'pay.js');
test('OysBio Wallet makes the same link, and draws the same code', { skip: !fs.existsSync(pay) && 'the wallet is not in this copy' }, async () => {
  const w = await import('file://' + pay.replace(/\\/g, '/'));
  const q = await import('file://' + path.join(path.dirname(pay), 'qr.js').replace(/\\/g, '/'));
  for (const t of ['2.5', '0.000000000000000001', '100000000']) {
    const link = coinRequest(A, 69797, amount(t).wei);
    assert.equal(link, w.requestLink(A, 69797, amount(t).wei));
    const d = qrDrawing(link), svg = q.qrSvg(link, 'x');
    assert.ok(svg.includes(`d="${d.path}"`)); assert.ok(d.mark && svg.includes(d.mark.at)); assert.ok(svg.includes(d.mark.rings));
  }
});
test('the page is served and open without a wallet; the cards and the guides are there', () => {
  assert.match(src('server.js'), /const APP_PAGE = .*\|pay\)/);
  const net = src('web/src/lib/net.js');
  for (const s of ['APP_PAGES', 'OPEN_PAGES']) assert.match(net, new RegExp(`export const ${s} = new Set\\(\\[[^\\]]*'pay'`));
  const home = src('web/src/pages/AppHome.vue');
  for (const h of ['home-chat', 'home-mail', 'home-pay', 'tool-names']) assert.ok(home.includes(`data-test="${h}"`), h);
  assert.match(src('web/src/lib/code-links.js'), /mail: 'https:\/\/email\.oys\.bio'/);
  const page = src('web/src/pages/Pay.vue');
  assert.doesNotMatch(page, /v-html|fetch\(|sendTransaction|personal_sign/);
  for (const d of ['mail', 'payments']) for (const w of [/\bN[E]AR\b/, /quantum-[s]afe/i, /r[u]piah|O[J]K/i]) assert.doesNotMatch(src(`web/src/appdocs/${d}.md`), w);
});
