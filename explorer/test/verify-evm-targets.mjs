#!/usr/bin/env node
// Live check of contract verification for the three EVM targets the Verify page offers on OysBio Chain after the
// EVM extension (PUSH0, MCOPY, TLOAD, TSTORE): paris, shanghai and cancun.
//
//   node explorer/test/verify-evm-targets.mjs                    testnet: deploys three test contracts, verifies each
//   node explorer/test/verify-evm-targets.mjs --list-only --explorer https://explorer.oys.bio
//                                                                read-only: only the list the dropdown gets
//
// TESTNET ONLY for the deployments (it sends test transactions from a fresh key; test coins have no value).
// 1. GET /api/solc/versions lists paris, shanghai and cancun; paris comes first of the three.
// 2. Three contracts are compiled here with the compiler the explorer uses, one per target. The builds must really
//    differ: paris has none of the new opcodes, shanghai has PUSH0 only, cancun has PUSH0, MCOPY, TLOAD and TSTORE.
// 3. Each is deployed, and called once so the opcodes are executed on the chain.
// 4. Wrong target first (must be refused), then POST /api/verify in the single-file mode of the Verify page with
//    the right target: exact match expected, and the contract page reports that EVM version.
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseEther, formatEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createExplorerClient } from '../../sdk/src/explorer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const solc = require('solc');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true; };
const EXPLORER = String(arg('explorer', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '');
const RPC = arg('rpc', 'https://testnet-rpc.oys.bio');
const LIST_ONLY = !!arg('list-only', false);
const DEV_FUNDER = '0xE32B2217E513f18156F9E808EFE113D817C3f7Ff';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); ok ? pass++ : fail++; };

const SIMPLE = (name) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Test contract for source verification on OysBio Chain (${name}).
contract ${name} {
    uint256 public stored;
    event Stored(uint256 value);

    function set(uint256 value) external {
        stored = value;
        emit Stored(value);
    }

    function zero() external pure returns (uint256) {
        return 0;
    }
}
`;
const CANCUN = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Test contract for source verification on OysBio Chain: uses transient storage and MCOPY, so it needs "cancun".
contract VerifyTargetCancun {
    uint256 public stored;

    function setViaTransient(uint256 value) external returns (uint256 read) {
        assembly {
            tstore(0, value)
            read := tload(0)
        }
        stored = read;
    }

    function copy(bytes memory input) external pure returns (bytes memory output) {
        output = new bytes(input.length);
        assembly {
            mcopy(add(output, 0x20), add(input, 0x20), mload(input))
        }
    }
}
`;
const TARGETS = [
  { evm: 'paris', name: 'VerifyTargetParis', source: SIMPLE('VerifyTargetParis') },
  { evm: 'shanghai', name: 'VerifyTargetShanghai', source: SIMPLE('VerifyTargetShanghai') },
  { evm: 'cancun', name: 'VerifyTargetCancun', source: CANCUN },
];

// Opcodes in runtime code, PUSH data skipped and the metadata tail (CBOR, its length in the last two bytes) cut off.
function opcodes(hex) {
  const b = Buffer.from(hex.replace(/^0x/, ''), 'hex');
  const end = b.length - 2 - b.readUInt16BE(b.length - 2);
  const seen = new Set();
  for (let i = 0; i < end; i++) {
    const op = b[i];
    seen.add(op);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
  }
  return { push0: seen.has(0x5f), mcopy: seen.has(0x5e), tload: seen.has(0x5c), tstore: seen.has(0x5d) };
}
function compile(t) {
  const fileName = `${t.name}.sol`;
  const input = {
    language: 'Solidity',
    sources: { [fileName]: { content: t.source } },
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: t.evm, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors[0].formattedMessage);
  const c = out.contracts[fileName][t.name];
  return { fileName, abi: c.abi, bytecode: '0x' + c.evm.bytecode.object, runtime: '0x' + c.evm.deployedBytecode.object };
}

const explorer = createExplorerClient({ apiUrl: EXPLORER + '/api' });
const list = await explorer.solcVersions();
const evm = list.evmVersions || [];
check('the Verify dropdown lists paris, shanghai and cancun', ['paris', 'shanghai', 'cancun'].every((e) => evm.includes(e)), evm.join(', '));
check('paris is offered before shanghai and cancun (the page selects paris by default)', evm.indexOf('paris') >= 0 && evm.indexOf('paris') < evm.indexOf('shanghai') && evm.indexOf('shanghai') < evm.indexOf('cancun'));
check('no target newer than cancun is offered', !evm.some((e) => ['prague', 'osaka'].includes(e)));
if (LIST_ONLY) { console.log(`verify-evm-targets (${EXPLORER}, list only): ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }

// --compile-only: for a network where nothing may be deployed (the mainnet). Read-only: signs in with a throwaway
// key (no transaction) and asks the explorer to verify the three test sources against an existing, unverified
// contract. Each request must be compiled with its target and then be refused because the code differs; a failed
// verification stores nothing.
if (arg('compile-only', false)) {
  const fs = await import('node:fs');
  const rpcUrl = String(arg('rpc', ''));
  if (!rpcUrl || rpcUrl === 'true') throw new Error('--compile-only needs --rpc <url> of the same network');
  const net = (await explorer.stats()).network;
  const reg = fs.readFileSync(path.join(HERE, '..', '..', 'chain', net.chainId === 69797 ? 'mainnet' : 'testnet', 'contracts.json'), 'utf8');
  const pubc = createPublicClient({ transport: http(rpcUrl) });
  let target = null;
  for (const a of [...new Set(reg.match(/0x[0-9a-fA-F]{40}/g).map((x) => x.toLowerCase()))]) {
    const verified = await explorer.contract(a).then(() => true, () => false);
    if (verified) continue;
    const code = await pubc.getCode({ address: a }).catch(() => '0x');
    if (code && code.length > 2) { target = a; break; }
  }
  check('found a contract on this network that is not verified, to compile against', !!target, target || '');
  const v = solc.version().match(/^(\d+\.\d+\.\d+)\+commit\.([0-9a-f]{8})/);
  const compilerVersion = `v${v[1]}+commit.${v[2]}`;
  await explorer.signIn(privateKeyToAccount(generatePrivateKey()));
  const ask = (t, evmVersion) => explorer.request('/verify', { method: 'POST', body: { address: target, compilerVersion, mode: 'single', contractName: t.name, source: t.source, fileName: `${t.name}.sol`, optimizer: true, runs: 200, evmVersion, viaIR: false } })
    .then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, status: e.status, error: e.message }));
  for (const t of TARGETS) {
    const want = Buffer.from(compile(t).runtime.slice(2), 'hex').length;
    const r = await ask(t, t.evm);
    const m = (r.error || '').match(new RegExp(`${t.name} \\((\\d+) bytes\\)`));
    check(`${t.evm}: the explorer compiles the test contract for ${t.evm} (same size as compiled here) and refuses it for a different contract`,
      !r.ok && r.status === 400 && /does not match/.test(r.error || '') && !!m && Number(m[1]) === want, m ? `${m[1]} bytes, ${want} here` : `${r.status} ${(r.error || '').slice(0, 140)}`);
  }
  const r = await ask(TARGETS[2], 'paris');
  check('the cancun source is not accepted for paris, with the compiler\'s reason', !r.ok && r.status === 400 && /Compilation failed/.test(r.error || '') && /cancun/i.test(r.error || ''), (r.error || '').replace(/\s+/g, ' ').slice(0, 150));
  const still = await explorer.contract(target).then(() => true, () => false);
  check('nothing was stored: the contract is still unverified', still === false);
  // The three builds on this network's EVM, without deploying: eth_call with the compiled code placed at a probe
  // address for the duration of the call (state override). Nothing is sent to the chain.
  const { encodeFunctionData, decodeFunctionResult } = await import('viem');
  const PROBE = '0x00000000000000000000000000000000000a3a31';
  const sim = async (t, functionName, args = []) => {
    const c = compile(t);
    const r = await pubc.call({ to: PROBE, data: encodeFunctionData({ abi: c.abi, functionName, args }), stateOverride: [{ address: PROBE, code: c.runtime }] });
    return r.data && r.data !== '0x' ? decodeFunctionResult({ abi: c.abi, functionName, data: r.data }) : null;
  };
  for (const t of TARGETS.slice(0, 2)) {
    const z = await sim(t, 'zero').catch((e) => `error: ${e.shortMessage || e.message}`);
    const s = await sim(t, 'set', [7n]).then(() => 'ok', (e) => `error: ${e.shortMessage || e.message}`);
    check(`${t.evm}: the build runs on this network's EVM (eth_call, nothing sent)`, z === 0n && s === 'ok', `zero() = ${z}, set(7): ${s}`);
  }
  const tr = await sim(TARGETS[2], 'setViaTransient', [9n]).catch((e) => `error: ${e.shortMessage || e.message}`);
  const cp = await sim(TARGETS[2], 'copy', ['0x0123456789abcdef']).catch((e) => `error: ${e.shortMessage || e.message}`);
  check('cancun: the build runs on this network\'s EVM: TSTORE, TLOAD and MCOPY (eth_call, nothing sent)', tr === 9n && cp === '0x0123456789abcdef', `setViaTransient(9) = ${tr}, copy = ${cp}`);
  console.log(`verify-evm-targets (${EXPLORER}, compile only): ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

const stats = await explorer.stats();
const chainId = stats.network.chainId;
if (chainId !== 69798) throw new Error(`This test deploys contracts and is for the testnet (69798) only; ${EXPLORER} is chain ${chainId}.`);
const local = solc.version().match(/^(\d+\.\d+\.\d+)\+commit\.([0-9a-f]{8})/);
const compilerVersion = `v${local[1]}+commit.${local[2]}`;
check('the explorer offers the compiler used here', list.versions.some((v) => v.version === compilerVersion), compilerVersion);

const chain = { id: chainId, name: 'OysBio Chain Testnet', nativeCurrency: { name: 'tOYS', symbol: 'tOYS', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const account = privateKeyToAccount(generatePrivateKey());
const wallet = createWalletClient({ account, chain, transport: http(RPC) });
let funded = 'faucet';
try {
  const drip = await explorer.requestFaucet(account.address);
  await pub.waitForTransactionReceipt({ hash: drip.txHash, timeout: 60000 });
} catch (e) {
  funded = `testnet DEV treasury (faucet: ${e.message.slice(0, 60)})`;
  execFileSync(process.execPath, [path.join(HERE, '..', '..', 'contracts', 'scripts', 'fund.mjs'), '--network', 'testnet', '--rpc', RPC, '--from', DEV_FUNDER, '--to', account.address, '--amount', '0.1'], { stdio: 'pipe' });
}
for (let i = 0; i < 20 && (await pub.getBalance({ address: account.address })) === 0n; i++) await sleep(1500);
const balance = await pub.getBalance({ address: account.address });
check('fresh test account funded on the testnet', balance >= parseEther('0.05'), `${account.address} ${formatEther(balance)} tOYS from the ${funded}`);

for (const t of TARGETS) Object.assign(t, compile(t));
const ops = Object.fromEntries(TARGETS.map((t) => [t.evm, opcodes(t.runtime)]));
check('paris build uses none of the new opcodes', !ops.paris.push0 && !ops.paris.mcopy && !ops.paris.tload && !ops.paris.tstore, JSON.stringify(ops.paris));
check('shanghai build uses PUSH0 and no Cancun opcode', ops.shanghai.push0 && !ops.shanghai.mcopy && !ops.shanghai.tload && !ops.shanghai.tstore, JSON.stringify(ops.shanghai));
check('cancun build uses PUSH0, MCOPY, TLOAD and TSTORE', ops.cancun.push0 && ops.cancun.mcopy && ops.cancun.tload && ops.cancun.tstore, JSON.stringify(ops.cancun));

for (const t of TARGETS) {
  const hash = await wallet.deployContract({ abi: t.abi, bytecode: t.bytecode });
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 90000 });
  t.address = r.contractAddress;
  const code = r.status === 'success' ? await pub.getCode({ address: t.address }) : '0x';
  check(`${t.evm}: contract deployed on the testnet`, r.status === 'success' && code === t.runtime, `${t.address} block ${r.blockNumber}`);
  if (t.evm === 'cancun') {
    const h = await wallet.writeContract({ address: t.address, abi: t.abi, functionName: 'setViaTransient', args: [9n] });
    const rr = await pub.waitForTransactionReceipt({ hash: h, timeout: 90000 });
    const stored = await pub.readContract({ address: t.address, abi: t.abi, functionName: 'stored' });
    const copied = await pub.readContract({ address: t.address, abi: t.abi, functionName: 'copy', args: ['0x0123456789abcdef'] });
    check('cancun: TSTORE, TLOAD and MCOPY run on the chain (transaction and call)', rr.status === 'success' && stored === 9n && copied === '0x0123456789abcdef', `stored ${stored}, copy ${copied}`);
  } else {
    const h = await wallet.writeContract({ address: t.address, abi: t.abi, functionName: 'set', args: [7n] });
    const rr = await pub.waitForTransactionReceipt({ hash: h, timeout: 90000 });
    const stored = await pub.readContract({ address: t.address, abi: t.abi, functionName: 'stored' });
    const zero = await pub.readContract({ address: t.address, abi: t.abi, functionName: 'zero' });
    check(`${t.evm}: the contract runs on the chain (transaction and call)`, rr.status === 'success' && stored === 7n && zero === 0n, `stored ${stored}`);
  }
}

await explorer.signIn(account);
const submit = (t, evmVersion, extra = {}) => explorer.request('/verify', { method: 'POST', body: { address: t.address, compilerVersion, mode: 'single', contractName: t.name, source: t.source, fileName: t.fileName, optimizer: true, runs: 200, evmVersion, viaIR: false, ...extra } })
  .then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, status: e.status, error: e.message }));
// the explorer indexes the deployments first
for (let i = 0; i < 20; i++) { const h = await explorer.health().catch(() => null); if (h && h.indexLag <= 2) break; await sleep(1500); }

const [paris, shanghai, cancun] = TARGETS;
let r = await submit(shanghai, 'paris');
check('wrong target is refused: the shanghai contract does not verify as paris', !r.ok && r.status === 400 && /does not match/.test(r.error || ''), (r.error || '').split('\n').pop().slice(0, 150));
r = await submit(cancun, 'paris');
check('wrong target is refused: the cancun source does not compile for paris, with the compiler\'s reason', !r.ok && r.status === 400 && /Compilation failed/.test(r.error || '') && /cancun/i.test(r.error || ''), (r.error || '').replace(/\s+/g, ' ').slice(0, 170));
r = await submit(paris, 'prague');
check('a target the chain does not run is refused by name', !r.ok && r.status === 400 && /Unknown EVM version/.test(r.error || ''), r.error);

for (const t of TARGETS) {
  r = await submit(t, t.evm);
  check(`${t.evm}: verification succeeds with an exact match`, r.ok && r.match === 'exact' && r.name === t.name, r.ok ? `${r.match} ${r.name}` : `${r.status} ${r.error}`);
  const page = await explorer.contract(t.address).catch((e) => ({ error: e.message }));
  check(`${t.evm}: the verified contract page reports EVM version ${t.evm}`, page.evmVersion === t.evm && page.name === t.name && page.compiler === compilerVersion, page.error || `${page.evmVersion}, ${page.compiler}, optimizer ${page.optimizer} runs ${page.runs}`);
  console.log(`     ${EXPLORER}/address/${t.address}`);
}
r = await submit(paris, 'paris');
check('a second verification of the same contract answers "already verified" (409)', !r.ok && r.status === 409, r.error);

console.log(`verify-evm-targets (${EXPLORER}): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
