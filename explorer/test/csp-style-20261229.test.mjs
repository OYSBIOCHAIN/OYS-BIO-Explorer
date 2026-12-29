// The policy of the explorer hosts lets in one <style> block, the one lib/seo.js writes into every page, by its hash.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const seo = require('../lib/seo.js');
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the policy names the hash of the one style block, and no other block is written', () => {
  const server = read('../server.js');
  const list = server.slice(server.indexOf("'content-security-policy': ["), server.indexOf("].join('; ')"));
  const line = list.split('\n').find((l) => l.trim().startsWith('`style-src-elem'));
  assert.ok(line, 'style-src-elem is set');
  const value = new Function('require', 'seo', `return ${line.trim().replace(/,$/, '')}`)(require, seo);
  const inside = /^<style>([^<]*)<\/style>$/.exec(seo.STYLE);
  assert.ok(inside, 'one plain block');
  assert.equal(value, `style-src-elem 'self' 'sha256-${crypto.createHash('sha256').update(inside[1]).digest('base64')}'`);
  assert.match(list, /"style-src-attr 'unsafe-inline'"/);
  assert.equal(read('../lib/seo.js').split('<style').length, 2);
  assert.doesNotMatch(read('../web/index.html'), /<style/);
});
