// The compiler of the Verify page runs in a process of its own with a limit on its memory and no settings of the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
process.env.COMPILE_MEMORY_MB = '400';
process.env.SECRET_OF_THE_SERVER = 'must not reach the compiler';
const { createVerifier } = require('../lib/verify.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-compile-'));
const v = createVerifier({ dataDir: dir });
const fake = (name, code) => { const f = path.join(dir, name); fs.writeFileSync(f, code); return f; };
const input = { language: 'Solidity', sources: { 'A.sol': { content: 'pragma solidity >=0.8.0; contract A { uint256 public x = 7; }' } }, settings: { outputSelection: { '*': { '*': ['evm.bytecode.object'] } } } };

test('an ordinary contract compiles', async () => {
  const out = await v.compile(require.resolve('solc/soljson.js'), input);
  assert.match(out.contracts['A.sol'].A.evm.bytecode.object, /^60/);
});

test('a compilation that eats memory is ended alone; this process goes on', { skip: process.platform !== 'linux' }, async () => {
  const eat = fake('eat.js', "const a = []; const go = () => { for (let i = 0; i < 400; i++) { a.push(Buffer.alloc(16e6, 1)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); } }; go();");
  const t = Date.now();
  await assert.rejects(v.compile(eat, input), /more than 400 MB of memory/);
  assert.ok(Date.now() - t < 8000);
  assert.ok(process.memoryUsage().rss < 400e6);
});

test('an endless compilation ends at its time', async () => {
  await assert.rejects(v.compile(fake('loop.js', 'for (;;);'), input, 1500), /took longer than 1.5 s/);
});

test('a compiler that ends itself gives an error, not a wait', async () => {
  await assert.rejects(v.compile(fake('exit.js', 'process.exit(3);'), input), /Compiler crashed: code 3/);
});

test('the compiler sees no setting of the server', async () => {
  const f = fake('env.js', "throw new Error('env ' + JSON.stringify(Object.keys(process.env).filter((k) => /SECRET|RPC|KEY|TOKEN/.test(k))));");
  await assert.rejects(v.compile(f, input), /env \[\]/);
});
