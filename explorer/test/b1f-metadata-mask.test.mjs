// A partial match ignores every compiler metadata hash, also the ones of embedded contracts (a factory carries the creation code
// of its child, with the child's own metadata hash, in the middle of its code). Only hashes confirmed by a second build are
// masked, only their 32 bytes, and only where the on-chain code has the very same block around them at the same offset.
// Everything else must still be byte-identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const V = require('../lib/verify.js');
const { compareRuntime, constructorArgs, findEnvelopes, hashRegions, metadataHashRegions, maskedEqual } = V;

// Synthetic builds: code, an embedded child block, more code, the contract's own block
const H = (b) => b.repeat(32);
const ipfsEnv = (hash, ver = '000826') => 'a2646970667358221220' + hash + '64736f6c6343' + ver + '0033';
const CODE1 = '6080604052348015600e575f5ffd5b50608060405260043610601c575f3560e01c';
const CODE2 = '5b6040516020818303038152906040525f5ffdfe';
const build = (child, own, code2 = CODE2, ver = '000826') => CODE1 + ipfsEnv(child, ver) + code2 + ipfsEnv(own);
const A = build(H('11'), H('22')); // the build that is compared
const B = build(H('33'), H('44')); // the same input, a newline added to every source
const CHAIN = build(H('55'), H('66')); // deployed from sources with other comments
const CHILD_HASH = CODE1.length / 2 + 10;
const OWN_HASH = CODE1.length / 2 + 53 + CODE2.length / 2 + 10; // a block is 53 bytes
const flip = (hex, at) => hex.slice(0, at * 2) + (parseInt(hex.substr(at * 2, 2), 16) ^ 0x01).toString(16).padStart(2, '0') + hex.slice(at * 2 + 2);
const runtime = (object, extra = {}) => ({ object, linkReferences: {}, immutableReferences: {}, ...extra });

test('the solc block shapes are recognised, look-alikes with a wrong shape are not', () => {
  const h = H('ab');
  const one = (hex) => findEnvelopes(hex).map((e) => [e.start, e.hash, e.end]);
  assert.deepEqual(one(ipfsEnv(h)), [[0, 10, 53]]);
  assert.deepEqual(one('a165627a7a72305820' + h + '0029'), [[0, 9, 43]]); // 0.4.x: bzzr0
  assert.deepEqual(one('a265627a7a72305820' + h + '6c6578706572696d656e74616cf5' + '0037'), [[0, 9, 57]]); // experimental
  assert.deepEqual(one('a265627a7a72315820' + h + '64736f6c6343000510' + '0032'), [[0, 9, 52]]); // 0.5.x: bzzr1 + solc
  const pre = Buffer.from('0.8.30-ci.2026.1.1+commit.12345678', 'latin1').toString('hex'); // prerelease: version as text
  assert.deepEqual(one('a2646970667358221220' + h + '64736f6c63' + '78' + (pre.length / 2).toString(16) + pre + (1 + 5 + 2 + 34 + 5 + 2 + pre.length / 2).toString(16).padStart(4, '0')), [[0, 10, 85]]);
  assert.deepEqual(one('ffff' + ipfsEnv(h) + 'ffff'), [[2, 12, 55]]);
  assert.deepEqual(one(ipfsEnv(h).slice(0, -4) + '0032'), [], 'a wrong length');
  assert.deepEqual(one('a264736f6c6343000826646970667358221220' + h + '0033'), [], 'solc before the hash: not the solc order');
  assert.deepEqual(one('a26469706673582212' + '21' + h + '64736f6c63430008260033'), [], 'no 1220 multihash prefix');
  assert.deepEqual(one('a164736f6c6343000826000a'), [], 'bytecodeHash none: no hash, nothing to mask');
  assert.deepEqual(one('a2646970667358221220' + '__$' + 'ab'.repeat(17) + '$__' + 'ab'.repeat(12) + '64736f6c63430008260033'), [], 'a link placeholder');
});

test('two builds confirm both hashes, the embedded one and the own one', () => {
  assert.deepEqual(metadataHashRegions(A, B), [{ start: CHILD_HASH, length: 32 }, { start: OWN_HASH, length: 32 }]);
});

test('reworded comments give a partial match, the same bytes still an exact one', () => {
  const regions = metadataHashRegions(A, B);
  assert.equal(compareRuntime(runtime(A), CHAIN), null, 'before B1: an embedded hash made it no match');
  assert.equal(compareRuntime(runtime(A), CHAIN, { metadataHashes: regions }), 'partial');
  assert.equal(compareRuntime(runtime(A), A, { metadataHashes: regions }), 'exact');
  assert.equal(compareRuntime(runtime(A), A), 'exact');
});

test('abuse: one byte differs outside the metadata hashes', () => {
  const regions = metadataHashRegions(A, B);
  for (const at of [0, 5, CODE1.length / 2 - 1, CODE1.length / 2 + 53, OWN_HASH - 11, CHAIN.length / 2 - 1]) {
    assert.equal(compareRuntime(runtime(A), flip(CHAIN, at), { metadataHashes: regions }), null, `byte ${at}`);
  }
});

test('abuse: a block that is only in the on-chain code is never masked', () => {
  const lit = '00'.repeat(53);
  const a = CODE1 + lit + CODE2 + ipfsEnv(H('22'));
  const b = CODE1 + lit + CODE2 + ipfsEnv(H('44'));
  const chain = CODE1 + ipfsEnv(H('77')) + CODE2 + ipfsEnv(H('66'));
  const regions = metadataHashRegions(a, b);
  assert.deepEqual(regions, [{ start: OWN_HASH, length: 32 }]);
  assert.equal(compareRuntime(runtime(a), chain, { metadataHashes: regions }), null);
});

test('abuse: a look-alike block in the compiled code (a string literal) stays the same in both builds and is not masked', () => {
  const a = build(H('aa'), H('22'));
  const b = build(H('aa'), H('44'));
  const regions = metadataHashRegions(a, b);
  assert.deepEqual(regions, [{ start: OWN_HASH, length: 32 }]);
  assert.equal(compareRuntime(runtime(a), build(H('bb'), H('66')), { metadataHashes: regions }), null);
  // the unconfirmed pre-check would have masked it: that is why it is only a pre-check
  assert.equal(compareRuntime(runtime(a), build(H('bb'), H('66')), { metadataHashes: hashRegions(a) }), 'partial');
});

test('abuse: a different solc version byte in the embedded block', () => {
  const regions = metadataHashRegions(A, B);
  assert.equal(compareRuntime(runtime(A), build(H('55'), H('66'), CODE2, '000827'), { metadataHashes: regions }), null);
  assert.equal(compareRuntime(runtime(A), build(H('55'), H('66'), CODE2, '010826'), { metadataHashes: regions }), null);
});

test('abuse: different lengths', () => {
  const regions = metadataHashRegions(A, B);
  assert.equal(compareRuntime(runtime(A), CHAIN + '00', { metadataHashes: regions }), null);
  assert.equal(compareRuntime(runtime(A), CHAIN.slice(0, -2), { metadataHashes: regions }), null);
  const bzzr = CODE1 + 'a165627a7a72305820' + H('55') + '0029' + CODE2 + ipfsEnv(H('66'));
  assert.equal(compareRuntime(runtime(A), bzzr, { metadataHashes: regions }), null);
  assert.equal(maskedEqual(A, CHAIN + '00', regions), false);
});

test('abuse: one byte differs just outside a hash (the block around it must be identical)', () => {
  const regions = metadataHashRegions(A, B);
  const start = CHILD_HASH - 10;
  const outside = [start, start + 1, start + 5, start + 6, start + 7, CHILD_HASH - 2, CHILD_HASH - 1, CHILD_HASH + 32, CHILD_HASH + 33,
    CHILD_HASH + 38, CHILD_HASH + 39, CHILD_HASH + 40, CHILD_HASH + 41, CHILD_HASH + 42, OWN_HASH - 1, OWN_HASH + 32];
  for (const at of outside) assert.equal(compareRuntime(runtime(A), flip(CHAIN, at), { metadataHashes: regions }), null, `byte ${at}`);
  // and inside the hashes any byte may differ
  for (const at of [CHILD_HASH, CHILD_HASH + 31, OWN_HASH, OWN_HASH + 31]) {
    assert.equal(compareRuntime(runtime(A), flip(CHAIN, at), { metadataHashes: regions }), 'partial', `byte ${at}`);
  }
});

test('nothing is masked when the second build differs in anything but the hashes', () => {
  assert.equal(metadataHashRegions(A, build(H('33'), H('44'), CODE2.replace('5b60', '5b61'))), null, 'code changed');
  assert.equal(metadataHashRegions(A, B + '00'), null, 'length changed');
  assert.equal(metadataHashRegions(A, build(H('33'), H('44'), CODE2, '000827')), null, 'the block changed');
  assert.deepEqual(metadataHashRegions(A, A), [], 'nothing confirmed, nothing masked');
  assert.equal(compareRuntime(runtime(A), CHAIN, { metadataHashes: null }), null);
});

test('a hash that overlaps a link or immutable reference masks nothing', () => {
  assert.equal(metadataHashRegions(A, B, [{ start: CHILD_HASH + 5, length: 32 }]), null);
  assert.equal(metadataHashRegions(A, B, [{ start: OWN_HASH - 20, length: 21 }]), null);
  assert.deepEqual(metadataHashRegions(A, B, [{ start: 0, length: 20 }]), [{ start: CHILD_HASH, length: 32 }, { start: OWN_HASH, length: 32 }]);
});

test('constructor arguments are still found when only the metadata hashes of the creation code differ', () => {
  const abi = [{ type: 'constructor', inputs: [{ name: 'fee', type: 'uint256' }] }];
  const c = { abi, evm: { bytecode: { object: A, linkReferences: {} } } };
  const args = '00'.repeat(31) + '2a';
  const regions = metadataHashRegions(A, B);
  assert.equal(constructorArgs(c, '0x' + CHAIN + args).found, false, 'before B1: not found');
  const r = constructorArgs(c, '0x' + CHAIN + args, { metadataHashes: regions });
  assert.equal(r.found, true);
  assert.equal(r.hex, '0x' + args);
  assert.deepEqual(r.decoded, [{ name: 'fee', type: 'uint256', value: '42' }]);
  assert.equal(constructorArgs(c, '0x' + flip(CHAIN, 3) + args, { metadataHashes: regions }).found, false, 'a code byte differs');
  assert.equal(constructorArgs(c, '0x' + flip(CHAIN, CHILD_HASH - 1) + args, { metadataHashes: regions }).found, false, 'the block differs');
  assert.equal(constructorArgs(c, '0x' + A + args).hex, '0x' + args, 'the plain way still works');
});

test('appendCBOR false: the build has no metadata, so a metadata-looking end is not cut off', () => {
  const compiled = CODE1 + 'a1' + 'cc'.repeat(9) + '000a';
  const chain = CODE1 + 'a1' + 'dd'.repeat(9) + '000a';
  assert.equal(compareRuntime(runtime(compiled), chain), 'partial', 'the end is cut off when the build has metadata');
  assert.equal(compareRuntime(runtime(compiled), chain, { cbor: false }), null);
  assert.equal(compareRuntime(runtime(compiled), compiled, { cbor: false }), 'partial');
});

// The whole verifier with the real compiler (solc from node_modules, pinned by its own SHA-256)
const SOLJSON = require.resolve('solc/soljson.js');
const LONG = '0.8.38+commit.00000000';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-b1f-'));
fs.mkdirSync(path.join(dir, 'solc'), { recursive: true });
fs.copyFileSync(SOLJSON, path.join(dir, 'solc', 'soljson-b1f.js'));
const PINS = { builds: [{ path: 'soljson-b1f.js', version: '0.8.38', longVersion: LONG, sha256: '0x' + crypto.createHash('sha256').update(fs.readFileSync(SOLJSON)).digest('hex') }] };
const v = V.createVerifier({ dataDir: dir, pins: PINS });
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SETTINGS = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris' };
const child = (note, value = 1) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
/// @notice An account made by the factory. ${note}
contract Child {
    uint256 public constant VERSION = ${value};
    address public immutable owner;
    constructor(address o) { owner = o; }
}
`;
const FACTORY = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
import "./Child.sol";
/// @notice Makes accounts.
contract Factory {
    uint256 public immutable fee;
    address public admin;
    constructor(uint256 f, address a) { fee = f; admin = a; }
    function make(bytes32 salt) external returns (address c) { c = address(new Child{salt: salt}(msg.sender)); }
    function initCodeHash() external pure returns (bytes32) { return keccak256(type(Child).creationCode); }
}
`;
const sourcesWith = (childSource) => ({ 'Child.sol': { content: childSource }, 'Factory.sol': { content: FACTORY } });
const std = (sources, settings = SETTINGS) => ({ language: 'Solidity', sources, settings });
const FEE = 7n;
const ADMIN = '0x' + '5a'.repeat(20);
const ARGS = FEE.toString(16).padStart(64, '0') + ADMIN.slice(2).padStart(64, '0');

// "deploys" a contract: its runtime code with the immutables filled in, and its creation input with the arguments
async function deploy(sources, file, name, settings = SETTINGS, args = '', fill = {}) {
  const out = await v.compile(path.join(dir, 'solc', 'soljson-b1f.js'), v.buildInput({ mode: 'standard-json', standardJson: std(sources, settings) }));
  const errors = (out.errors || []).filter((e) => e.severity === 'error');
  assert.deepEqual(errors, []);
  const c = out.contracts[file][name];
  let code = c.evm.deployedBytecode.object;
  for (const [id, refs] of Object.entries(c.evm.deployedBytecode.immutableReferences || {})) {
    for (const r of refs) code = code.slice(0, r.start * 2) + (fill[id] || '00'.repeat(32)) + code.slice((r.start + r.length) * 2);
  }
  return { code, creationInput: '0x' + c.evm.bytecode.object + args, c };
}
const ask = (deployed, sources, contractName, settings = SETTINGS) => v.verify({
  address: '0x' + '42'.repeat(20),
  code: '0x' + deployed.code,
  creationInput: deployed.creationInput,
  request: { mode: 'standard-json', standardJson: std(sources, settings), compilerVersion: 'v' + LONG, contractName },
}, {});

let factory;
test('real compiler: a factory deployed with other comments in an imported file gets a partial match and its arguments', async () => {
  const probe = await deploy(sourcesWith(child('First words.')), 'Factory.sol', 'Factory', SETTINGS, ARGS);
  const feeId = Object.keys(probe.c.evm.deployedBytecode.immutableReferences)[0];
  factory = await deploy(sourcesWith(child('First words.')), 'Factory.sol', 'Factory', SETTINGS, ARGS, { [feeId]: FEE.toString(16).padStart(64, '0') });
  assert.ok(findEnvelopes(factory.code).length >= 2, 'the child block is embedded in the factory');
  const r = await ask(factory, sourcesWith(child('Other words.')), 'Factory');
  assert.equal(r.match, 'partial');
  assert.equal(r.constructorArgs, '0x' + ARGS);
  assert.deepEqual(r.constructorDecoded.map((x) => String(x.value).toLowerCase()), ['7', ADMIN]);
  assert.equal(r.sources['Child.sol'], child('Other words.'));
});

test('real compiler: the deployed sources still give an exact match', async () => {
  const r = await ask(factory, sourcesWith(child('First words.')), 'Factory');
  assert.equal(r.match, 'exact');
  assert.equal(r.constructorArgs, '0x' + ARGS);
});

test('real compiler: a source change that changes code (the embedded child) gives no match', async () => {
  await assert.rejects(ask(factory, sourcesWith(child('First words.', 2)), 'Factory'), /does not match/);
});

test('real compiler: other on-chain bytes inside a look-alike block of a string literal give no match', async () => {
  const fakeHash = 'aa'.repeat(32);
  const literal = '00'.repeat(100) + ipfsEnv(fakeHash);
  const src = { 'Lit.sol': { content: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
/// @notice Carries bytes that look like a metadata block.
contract Lit {
    bytes public constant X = hex"${literal}";
    function get() external pure returns (bytes memory) { return X; }
}
` } };
  const d = await deploy(src, 'Lit.sol', 'Lit');
  const at = d.code.indexOf(literal);
  assert.ok(at > 0 && at % 2 === 0, 'the literal is stored in one piece');
  const hashAt = at + 200 + 20;
  const forged = { ...d, code: d.code.slice(0, hashAt) + 'bb'.repeat(32) + d.code.slice(hashAt + 64) };
  assert.equal((await ask(d, src, 'Lit')).match, 'exact');
  await assert.rejects(ask(forged, src, 'Lit'), /does not match/);
  const reworded = { 'Lit.sol': { content: src['Lit.sol'].content.replace('Carries bytes', 'Holds bytes') } };
  await assert.rejects(ask(forged, reworded, 'Lit'), /does not match/);
  assert.equal((await ask(d, reworded, 'Lit')).match, 'partial');
});

test('real compiler: with appendCBOR false a metadata-looking literal at the very end is compared like code', async () => {
  const tail = '00'.repeat(140) + 'a1' + 'cc'.repeat(9) + '000a';
  const settings = { ...SETTINGS, metadata: { appendCBOR: false } };
  const src = { 'Tail.sol': { content: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract Tail {
    function get() external pure returns (bytes memory) { return hex"${tail}"; }
}
` } };
  const d = await deploy(src, 'Tail.sol', 'Tail', settings);
  assert.ok(d.code.endsWith(tail), 'the literal ends the code');
  assert.equal((await ask(d, src, 'Tail', settings)).match, 'partial');
  const forged = { ...d, code: d.code.slice(0, -22) + 'dd'.repeat(9) + '000a' };
  await assert.rejects(ask(forged, src, 'Tail', settings), /does not match/);
});

test('a build without the hash of its metadata is a partial match at most: its comments and inner names are not proved', () => {
  const plain = { object: '6080604052600a80fd', linkReferences: {}, immutableReferences: {} };
  assert.equal(compareRuntime(plain, plain.object, { cbor: false }), 'partial', 'appendCBOR false');
  assert.equal(compareRuntime(plain, plain.object), 'partial', 'no block at the end');
  const none = { ...plain, object: plain.object + 'a164736f6c634300081c000a' }; // bytecodeHash none: only the compiler version
  assert.equal(compareRuntime(none, none.object), 'partial');
  assert.equal(compareRuntime(plain, plain.object.replace('0a', '0b'), { cbor: false }), null, 'other code is still no match');
});
