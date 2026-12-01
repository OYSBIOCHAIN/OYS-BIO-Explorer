// Validator staking in a real browser against the live testnet explorer: the page lists the staked
// validators with their live signer-set check; the company's example validator claims its rewards through
// the page; a new operator registers and bonds through the page, is not accepted by the registrar,
// and withdraws its stake through the page. Results go to contracts/results/staking-ui-testnet.json.
//
//   node explorer/test/staking-ui.mjs --base https://explorer-testnet.oys.bio --rpc http://127.0.0.1:19545 [--funder <allocation key>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, formatEther, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';
import { STAKING_ABI } from '../web/src/lib/staking-core.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i < 0 ? d : argv[i + 1];
};
const BASE = String(opt('base', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '');
const SHOTS = opt('shots', null);
// DEV allocation that funds the new operator's 1,000,005 tOYS (and gets the rest back).
const FUNDER = opt('funder', 'ecosystem');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const cleanup = [];

async function browser(pub, chainId, getAccount) {
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-staking-e2e-'));
  const b = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  cleanup.push(async () => {
    b.kill();
    await sleep(800);
    try {
      fs.rmSync(prof, { recursive: true, force: true });
    } catch {
    }
  });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${dport}/json`)).json()).find((t) => t.type === 'page');
    } catch {
    }
    if (!target) await sleep(250);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let msgId = 0;
  const pend = new Map();
  const errors = [];
  const cdp = (method, params = {}) => new Promise((r) => {
    const i = ++msgId;
    pend.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => {
    const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
    return x.result?.result?.value;
  };
  async function walletCall(method, params) {
    const { account, client } = getAccount();
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account.address.toLowerCase()];
    if (method === 'eth_chainId') return '0x' + chainId.toString(16);
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      return client.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n });
    }
    return pub.request({ method, params });
  }
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) {
      pend.get(m.id)(m);
      pend.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text || '') && !/cloudflareinsights|beacon/i.test(m.params.entry.text || '')) errors.push(m.params.entry.text);
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__oysWalletSend') {
      const q = JSON.parse(m.params.payload);
      let reply;
      try {
        reply = { id: q.id, result: await walletCall(q.method, q.params) };
      } catch (err) {
        reply = { id: q.id, error: { code: err.code || -32000, message: err.shortMessage || err.message } };
      }
      cdp('Runtime.evaluate', { expression: `window.__oysWalletReply(${JSON.stringify(JSON.stringify(reply))})` });
    }
  };
  const PROVIDER = `(() => {
    const pending = new Map();
    let n = 0;
    window.__oysWalletReply = (text) => { const m = JSON.parse(text); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); if (m.error) { const e = new Error(m.error.message); e.code = m.error.code; p.reject(e); } else p.resolve(m.result); };
    const request = ({ method, params }) => new Promise((resolve, reject) => { const id = ++n; pending.set(id, { resolve, reject }); window.__oysWalletSend(JSON.stringify({ id, method, params: params || [] })); });
    window.ethereum = { isOysTestWallet: true, on() {}, removeListener() {}, request };
  })();`;
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Log.enable');
  await cdp('Runtime.addBinding', { name: '__oysWalletSend' });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER });
  await cdp('Network.setUserAgentOverride', { userAgent: UA });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const body = () => ev('document.body.innerText');
  return {
    cdp, ev, errors, body,
    async open(url) {
      await cdp('Page.navigate', { url });
    },
    async waitFor(fnText, ms, label) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(fnText).catch(() => false)) return true;
        await sleep(500);
      }
      throw new Error(`timeout waiting for ${label}: ${(await body().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`);
    },
    clickText: (text) => ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith(${JSON.stringify(text)})); if (!b || b.disabled) return false; b.click(); return true; })()`),
    fill: (placeholderOrIndex, value) => ev(`(() => { const els = [...document.querySelectorAll('.field input')]; const el = els[${Number(placeholderOrIndex)}]; if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`),
    async shot(name, width = 1440, height = 1000) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
      await sleep(700);
      const h = await ev('document.documentElement.scrollHeight');
      const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: Math.min(h, 5000), scale: 1 }, captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(x.result.data, 'base64'));
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    },
  };
}

async function main() {
  const net = N.network('testnet', opt('rpc'));
  const reg = N.readRegistry(net);
  const pub = net.pub;
  if ((await pub.getChainId()) !== net.info.chainId) throw new Error('the RPC is not the testnet');
  const address = getAddress(reg.staking.address);
  const read = (fn, args = []) => pub.readContract({ address, abi: STAKING_ABI, functionName: fn, args });
  const deployerAcc = N.loadAccount(path.join(REPO, 'keys', 'testnet', 'deployer'));
  const registrar = N.wallet(net, deployerAcc);
  const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
  const demoAcc = N.loadAccount(path.join(REPO, 'keys', 'testnet', 'dev-allocations'), reg.staking.demo.operator);
  const eco = N.wallet(net, N.loadAccount(path.join(REPO, 'keys', 'testnet', 'dev-allocations'), alloc(FUNDER).address));
  const ok = async (hash) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return r;
  };
  const newAcc = privateKeyToAccount(generatePrivateKey());
  await ok(await eco.sendTransaction({ to: newAcc.address, value: parseEther('1000005') }));
  let current = { account: demoAcc, client: createWalletClient({ account: demoAcc, chain: net.chain, transport: http(net.rpc) }) };
  const B = await browser(pub, net.info.chainId, () => current);

  // 1. Overview and the example validator.
  await B.open(`${BASE}/staking`);
  await B.waitFor(`/Staked validators/.test(document.body.innerText) && /OysBio Validator 2/.test(document.body.innerText)`, 60000, 'the staking page');
  const text = await B.body();
  check('page shows the lock terms (6 months 15%, 1 year 17%, 3 years 20%), 1,000,000 minimum, slots and the reward pool', /Lock\s*6 months\s*15%/i.test(text) && /Lock\s*1 year\s*17%/i.test(text) && /Lock\s*3 years\s*20%/i.test(text) && /1,000,000/.test(text) && /\/ 10/.test(text) && /Reward pool/.test(text));
  check('the example validator is active and its signing key is in the live validator set', /OysBio Validator 2 \(PT, testnet\)[\s\S]*Active, earning[\s\S]*Yes/.test(text));

  // 2. The example validator claims through the page.
  const claimedBefore = (await read('validator', [demoAcc.address]))[0].claimed;
  await B.clickText('Connect wallet');
  await B.waitFor(`/Rewards to claim/.test(document.body.innerText)`, 30000, 'the operator panel');
  if (!(await B.clickText('Claim rewards'))) throw new Error('claim button disabled');
  await B.waitFor(`/Claim: done/.test(document.body.innerText)`, 120000, 'the claim');
  const claimedAfter = (await read('validator', [demoAcc.address]))[0].claimed;
  check('the active validator claims its rewards through the page', claimedAfter > claimedBefore, `+${formatEther(claimedAfter - claimedBefore)} tOYS`);
  await B.shot('staking-desktop');

  // 3. A new operator registers and bonds 1,000,000 through the page.
  current = { account: newAcc, client: createWalletClient({ account: newAcc, chain: net.chain, transport: http(net.rpc) }) };
  await B.open(`${BASE}/staking`);
  await B.waitFor(`/Validator name/.test(document.body.innerText)`, 60000, 'the registration form');
  const signer = privateKeyToAccount(generatePrivateKey()).address;
  await B.fill(0, 'E2E test clinic');
  await B.fill(1, signer);
  await B.fill(2, '1000000');
  await B.ev(`document.querySelector('[data-term="1"]').click()`);
  await sleep(500);
  if (!(await B.clickText('Register and bond'))) throw new Error('register button disabled');
  await B.waitFor(`/Registration: done/.test(document.body.innerText)`, 120000, 'the registration');
  const v = (await read('validator', [newAcc.address]))[0];
  check('a new operator registers and bonds 1,000,000 tOYS through the page with the chosen lock term', v.status === 1 && v.stake === parseEther('1000000') && getAddress(v.signer) === signer && v.term === 1, 'status Pending, 1-year term at 17%');
  await B.waitFor(`/Waiting for approval/.test(document.body.innerText)`, 30000, 'the pending status');
  check('the page shows the candidate as waiting for approval', true);

  // 4. The registrar does not accept it; the operator withdraws through the page.
  await ok(await registrar.writeContract({ address, abi: STAKING_ABI.concat([{ type: 'function', name: 'reject', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'string' }], outputs: [] }]), functionName: 'reject', args: [newAcc.address, 'end-to-end test: not a real validator'] }));
  await B.open(`${BASE}/staking`);
  await B.waitFor(`/Not accepted/.test(document.body.innerText) && !!document.querySelector('button')`, 60000, 'the rejected status');
  const balBefore = await pub.getBalance({ address: newAcc.address });
  if (!(await B.clickText('Withdraw stake'))) throw new Error('withdraw button disabled');
  await B.waitFor(`/Withdrawal: done/.test(document.body.innerText)`, 120000, 'the withdrawal');
  const balAfter = await pub.getBalance({ address: newAcc.address });
  const after = (await read('validator', [newAcc.address]))[0];
  check('a candidate that is not accepted gets its whole stake back through the page', after.status === 6 && balAfter - balBefore > parseEther('999999.9'), `+${formatEther(balAfter - balBefore)} tOYS`);
  await B.shot('staking-mobile', 390, 844);
  check('no page errors and no CSP violations', B.errors.length === 0, B.errors.slice(0, 2).join(' | '));
  // Return what is left to the funding account.
  const rest = await pub.getBalance({ address: newAcc.address });
  if (rest > parseEther('0.01')) await ok(await current.client.sendTransaction({ to: eco.account.address, value: rest - parseEther('0.01') }));
  return { operator: newAcc.address, signer, claimed: formatEther(claimedAfter - claimedBefore) };
}

let summary = null;
try {
  summary = await main();
} catch (e) {
  check('run finished', false, e.message);
} finally {
  for (const f of cleanup) await f();
}
const passed = results.filter((r) => r.ok).length;
fs.writeFileSync(path.join(REPO, 'contracts', 'results', 'staking-ui-testnet.json'), JSON.stringify({ date: new Date().toISOString(), base: BASE, passed, total: results.length, summary, results }, null, 2) + '\n');
console.log(`${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
