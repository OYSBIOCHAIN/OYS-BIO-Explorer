import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { decodeAbiString, decodeDecimals, HIDDEN } = require('../lib/tokenmeta.js');

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const abiString = (text, declared) => {
  const bytes = Buffer.from(text, 'utf8');
  const data = bytes.toString('hex').padEnd(Math.ceil(bytes.length / 32) * 64, '0');
  return '0x' + word(32) + word(declared ?? bytes.length) + data;
};
const clean = (s) => s === null || !new RegExp(HIDDEN.source).test(s);

test('normal names and symbols decode as written (ABI string and bytes32)', () => {
  assert.equal(decodeAbiString(abiString('Tether USD'), 64), 'Tether USD');
  assert.equal(decodeAbiString(abiString('OysBio Test Token'), 64), 'OysBio Test Token');
  assert.equal(decodeAbiString('0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0'), 16), 'MKR');
  assert.equal(decodeAbiString(abiString('Ünïcødé ✓'), 64), 'Ünïcødé ✓');
});

test('a token that returns a huge name is cut to 64 characters (symbol 16), and a lying length does not read past 1 KB', () => {
  const long = 'A'.repeat(5000);
  assert.equal(decodeAbiString(abiString(long), 64).length, 64);
  assert.equal(decodeAbiString(abiString(long), 16).length, 16);
  const lying = '0x' + word(32) + (2n ** 255n).toString(16).padStart(64, '0') + Buffer.from('B'.repeat(3000)).toString('hex');
  const out = decodeAbiString(lying, 5000);
  assert.ok(out && out.length <= 1024, `read at most 1024 bytes, got ${out && out.length}`);
});

test('control, zero-width and bidi characters are removed, so a symbol cannot pose as another', () => {
  assert.equal(decodeAbiString(abiString('US\u200bDT'), 16), 'USDT');
  assert.equal(decodeAbiString(abiString('\u202eTDSU'), 16), 'TDSU');
  assert.equal(decodeAbiString(abiString('USD\u2066T\u2069'), 16), 'USDT');
  assert.equal(decodeAbiString(abiString('Line1\nLine2\r\t\u0007'), 64), 'Line1Line2');
  assert.equal(decodeAbiString(abiString('\u00adSoft\u2028Sep\ufeff'), 64), 'SoftSep');
  for (const s of ['\u202e\u202d\u200f', '\u0000\u0000', '   ']) assert.equal(decodeAbiString(abiString(s), 16), null, JSON.stringify(s));
  for (const s of ['A\u202eB', 'C\u2067D', 'E\u061cF', 'G\u180eH']) assert.ok(clean(decodeAbiString(abiString(s), 16)), JSON.stringify(s));
});

test('empty, malformed and hostile answers give null instead of an error', () => {
  for (const h of [null, undefined, '', '0x', '0xzz', '0x' + 'f'.repeat(64) + 'f'.repeat(64), '0x' + word(2n ** 200n) + word(5)]) {
    assert.doesNotThrow(() => decodeAbiString(h, 16));
  }
  assert.equal(decodeAbiString('0x', 16), null);
  assert.equal(decodeAbiString('0x' + word(2n ** 200n) + word(5), 16), null);
});

test('decimals: 0 to 77 kept, larger or malformed values become unknown', () => {
  assert.equal(decodeDecimals('0x' + word(18)), 18);
  assert.equal(decodeDecimals('0x' + word(0)), 0);
  assert.equal(decodeDecimals('0x' + word(77)), 77);
  assert.equal(decodeDecimals('0x' + word(78)), null);
  assert.equal(decodeDecimals('0x' + 'f'.repeat(64)), null);
  assert.equal(decodeDecimals('0x'), null);
  assert.equal(decodeDecimals('0xnope'), null);
});
