// Every transaction of the pages names the account it was made for: lib/wallet.js refuses it when
// the wallet has another one by then, so nobody pays or signs from an account they did not choose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../web/src/', import.meta.url));
const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => /\.(vue|js)$/.test(f) && !/wallet\.js$/.test(f));

test('no call of the wallet without the account it is for', () => {
  let n = 0;
  for (const f of files) {
    const s = fs.readFileSync(path.join(SRC, f), 'utf8');
    for (const m of s.matchAll(/\b(?:sendTransaction|sendOnChain)\((.*)/g)) {
      if (/^\s*(?:\/\/|\*)/.test(s.slice(s.lastIndexOf('\n', m.index) + 1, m.index))) continue;
      // Privacy.vue compares the account itself right before its deposit
      if (/Privacy\.vue$/.test(f) && /functionName: 'deposit'/.test(m[1])) continue;
      n++;
      assert.match(m[1], /\bexpect\b/, `${f}: ${m[0].slice(0, 120)}`);
    }
  }
  assert.ok(n >= 30, `${n} calls seen`);
});
