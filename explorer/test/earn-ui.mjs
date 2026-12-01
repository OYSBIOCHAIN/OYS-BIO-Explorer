// Stake & earn in a real browser against the live testnet explorer: plans shown, a flexible and a
// 1-year stake through the page with a wallet, rewards growing per second, claim and unstake through the
// page, the locked stake refused. Results go to contracts/results/earn-ui-testnet.json.
//
//   node explorer/test/earn-ui.mjs --base https://explorer-testnet.oys.bio --rpc http://127.0.0.1:19545 [--funder private]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, formatEther, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';
import { EARN_ABI } from '../web/src/lib/earn-core.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i < 0 ? d : argv[i + 1];
};
const BASE = String(opt('base', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '');
const SHOTS = opt('shots', null);
// DEV allocation that funds the new operator's 1,000,005 tOYS (and gets the rest back).
const FUNDER = opt('funder', 'private');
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
      return client.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n, ...(t.gas ? { gas: BigInt(t.gas) } : {}) });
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
  if (!reg.holderStaking) throw new Error('holder staking not deployed on the testnet');
  const address = getAddress(reg.holderStaking.address);
  const pub = net.pub;
  const read = (fn, args = []) => pub.readContract({ address, abi: EARN_ABI, functionName: fn, args });
  const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
  const funderAcc = N.loadAccount(path.join(REPO, 'keys', 'testnet', 'dev-allocations'), alloc(FUNDER).address);
  const funder = N.wallet(net, funderAcc);
  const ok = async (hash) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return r;
  };
  const user = privateKeyToAccount(generatePrivateKey());
  await ok(await funder.sendTransaction({ to: user.address, value: parseEther('2000') }));
  const current = { account: user, client: createWalletClient({ account: user, chain: net.chain, transport: http(net.rpc) }) };
  const B = await browser(pub, net.info.chainId, () => current);

  await B.open(`${BASE}/earn`);
  await B.waitFor(`/Stake & earn/.test(document.body.innerText) && /Reward pool/.test(document.body.innerText)`, 60000, 'the stake page');
  const text = await B.body();
  check('page shows the plans: flexible 5%, 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%', /Flexible\s*5%/i.test(text) && /Lock\s*3 months\s*6%/i.test(text) && /Lock\s*6 months\s*8%/i.test(text) && /Lock\s*1 year\s*10%/i.test(text) && /Lock\s*2 years\s*12%/i.test(text) && /Reward pool/.test(text));

  await B.clickText('Connect wallet');
  await B.waitFor(`!!document.querySelector('[data-test="amount"]')`, 30000, 'the stake form');
  // Flexible stake of 500 through the page.
  await B.ev(`document.querySelector('[data-plan="0"]').click()`);
  await B.fill(0, '500');
  await sleep(300);
  if (!(await B.ev(`(() => { const b = document.querySelector('[data-test="stake"]'); if (!b || b.disabled) return false; b.click(); return true; })()`))) throw new Error('stake button disabled');
  await B.waitFor(`/Stake: done/.test(document.body.innerText)`, 120000, 'the flexible stake');
  // Locked 1-year stake of 1,000.
  await B.ev(`document.querySelector('[data-plan="3"]').click()`);
  await B.fill(0, '1000');
  await B.waitFor(`(() => { const x = document.querySelector('[data-test="stake"]'); return x && !x.disabled; })()`, 30000, 'the stake button');
  const st = await B.ev(`(() => { const b = document.querySelector('[data-test="stake"]'); return JSON.stringify({ disabled: b && b.disabled, amount: document.querySelector('[data-test="amount"]').value, msg: (document.querySelector('[data-test="msg"]') || {}).innerText || '' }); })()`);
  console.log('  before locked stake:', st);
  await B.ev(`document.querySelector('[data-test="stake"]').click()`);
  try {
    await B.waitFor(`document.querySelectorAll('[data-pos]').length === 2`, 120000, 'the locked stake');
  } catch (e) {
    console.log('  msg:', await B.ev(`(document.querySelector('[data-test="msg"]') || {}).innerText || ''`), ' positions:', await B.ev(`document.querySelectorAll('[data-pos]').length`));
    throw e;
  }
  const [list] = await read('positionsOf', [user.address]);
  check('two stakes on chain through the page: 500 flexible at 5%, 1,000 locked for a year at 10%',
    list.length === 2 && list[0].amount === parseEther('500') && list[0].aprBps === 500 && list[1].amount === parseEther('1000') && list[1].aprBps === 1000 && Number(list[1].lockUntil - list[1].start) === 365 * 86400);
  check('the locked stake cannot be unstaked on the page', await B.ev(`document.querySelector('[data-unstake="1"]').disabled`));
  await sleep(6000);
  const shown = await B.ev(`Number(document.querySelectorAll('[data-test="earned"]')[0].innerText.replace(/[^0-9.]/g, ''))`);
  check('rewards grow on the page every second', shown > 0, `+${shown}`);

  // Claim the flexible stake's rewards, then unstake it, both through the page.
  const b0 = await pub.getBalance({ address: user.address });
  await B.waitFor(`(() => { const x = document.querySelector('[data-claim="0"]'); return x && !x.disabled; })()`, 30000, 'the claim button');
  await B.ev(`document.querySelector('[data-claim="0"]').click()`);
  await B.waitFor(`/Claim: done/.test(document.body.innerText)`, 120000, 'the claim');
  const b1 = await pub.getBalance({ address: user.address });
  check('rewards claimed through the page', b1 > b0 - parseEther('0.01'), `${formatEther(b1 - b0)} tOYS net of gas`);
  await B.waitFor(`(() => { const x = document.querySelector('[data-unstake="0"]'); return x && !x.disabled; })()`, 30000, 'the unstake button');
  await B.ev(`document.querySelector('[data-unstake="0"]').click()`);
  try {
    await B.waitFor(`/Unstake: done/.test(document.body.innerText)`, 120000, 'the unstake');
  } catch (e) {
    const [l] = await read('positionsOf', [user.address]);
    console.log('  msg:', await B.ev(`(document.querySelector('[data-test="msg"]') || {}).innerText || ''`), ' closed on chain:', l[0] && l[0].closed);
    throw e;
  }
  const b2 = await pub.getBalance({ address: user.address });
  check('the flexible stake came back right away through the page', b2 - b1 > parseEther('499.99'), `+${formatEther(b2 - b1)} tOYS`);
  check('the contract still covers every stake', (await pub.getBalance({ address })) >= (await read('totalStaked')));
  await B.shot('earn-desktop');
  await B.shot('earn-mobile', 390, 844);
  check('no page errors and no CSP violations', B.errors.length === 0, B.errors.slice(0, 2).join(' | '));
  const rest = await pub.getBalance({ address: user.address });
  if (rest > parseEther('0.01')) await ok(await current.client.sendTransaction({ to: funderAcc.address, value: rest - parseEther('0.01') }));
  return { user: user.address, lockedStillStaked: '1000' };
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
fs.writeFileSync(path.join(REPO, 'contracts', 'results', 'earn-ui-testnet.json'), JSON.stringify({ date: new Date().toISOString(), base: BASE, passed, total: results.length, summary, results }, null, 2) + '\n');
console.log(`${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
