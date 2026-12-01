// Mining in a real browser against the live testnet explorer: the page's miner (Web Workers under
// the explorer's Content-Security-Policy) finds solutions, the relayer gets them paid, a booster is
// bought through the page with a wallet (approve + buy in test dollars), and boosted solutions pay
// more. Results go to contracts/results/mining-ui-testnet.json.
//
//   node explorer/test/mining-ui.mjs --base https://explorer-testnet.oys.bio --rpc http://127.0.0.1:19545 [--shots <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, parseUnits, formatEther, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';
import { MINING_ABI, ERC20_ABI } from '../web/src/lib/mining-core.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i < 0 ? d : argv[i + 1];
};
const BASE = String(opt('base', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '');
const SHOTS = opt('shots', null);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const cleanup = [];

async function main() {
  const net = N.network('testnet', opt('rpc'));
  const reg = N.readRegistry(net);
  const pub = net.pub;
  if ((await pub.getChainId()) !== net.info.chainId) throw new Error('the RPC is not the testnet');
  const mining = getAddress(reg.mining.address);
  const shop = reg.mining.boosterShop;
  const deployer = N.wallet(net, N.loadAccount(path.join(REPO, 'keys', 'testnet', 'deployer')));
  const ok = async (hash) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return r;
  };
  const userAcc = privateKeyToAccount(generatePrivateKey());
  const user = createWalletClient({ account: userAcc, chain: net.chain, transport: http(net.rpc) });
  await ok(await deployer.sendTransaction({ to: userAcc.address, value: parseEther('1') }));
  const MINT = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }];
  await ok(await user.writeContract({ address: getAddress(shop.paymentToken), abi: MINT, functionName: 'mint', args: [userAcc.address, parseUnits('1000', shop.paymentDecimals)] }));
  const treasury = getAddress(shop.treasury);
  const usdBefore = await pub.readContract({ address: getAddress(shop.paymentToken), abi: ERC20_ABI, functionName: 'balanceOf', args: [treasury] });

  const head = await fetch(`${BASE}/mining`, { headers: { 'user-agent': UA } });
  const csp = Object.fromEntries((head.headers.get('content-security-policy') || '').split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]));
  check('page is served with the strict Content-Security-Policy (no eval, workers only from this site)', head.status === 200 && csp['script-src'] === "'self' 'wasm-unsafe-eval'" && csp['worker-src'] === "'self'", `script-src ${csp['script-src']}`);

  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  if (!edge) throw new Error('Microsoft Edge not found');
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-mining-e2e-'));
  const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  cleanup.push(async () => {
    browser.kill();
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
  const pageErrors = [];
  const cspViolations = [];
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
  const walletLog = [];
  async function walletCall(method, params) {
    walletLog.push(method);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [userAcc.address.toLowerCase()];
    if (method === 'eth_chainId') return '0x' + net.info.chainId.toString(16);
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      return user.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n });
    }
    return pub.request({ method, params });
  }
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) {
      pend.get(m.id)(m);
      pend.delete(m.id);
    }
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text || '') && !/cloudflareinsights|beacon/i.test(m.params.entry.text || '')) cspViolations.push(m.params.entry.text);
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
  async function waitFor(expr, ms, label) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(500);
    }
    throw new Error(`timeout waiting for ${label}`);
  }
  const T = (n) => `[data-test="${n}"]`;
  const click = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const setValue = (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const textOf = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.innerText : null; })()`);
  async function shot(name, width = 1440, height = 1000) {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
    await sleep(600);
    const h = await ev('document.documentElement.scrollHeight');
    const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: Math.min(h, 5000), scale: 1 }, captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(x.result.data, 'base64'));
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  }

  await cdp('Page.navigate', { url: `${BASE}/mining` });
  await waitFor(`!!document.querySelector('${T('start')}')`, 60000, 'the mining page');
  await setValue(T('address'), userAcc.address);
  await sleep(500);
  check('page shows the pool, the mining period and the booster tiers', /Mining pool/.test(await ev('document.body.innerText')) && /until it is used up|years/.test(await ev('document.body.innerText')) && (await ev(`document.querySelectorAll('[data-test^="buy-"]').length`)) === 5);
  const t0 = Date.now();
  if (!(await click(T('start')))) throw new Error('start button disabled');
  await waitFor(`!/^0 H/.test((document.querySelector('${T('rate')}') || {}).innerText || '0 H')`, 30000, 'a hash rate');
  // Read at once: with free mining the miner stops by itself at the daily limit, a few seconds in.
  const rate = await textOf(T('rate'));
  check('the browser miner runs in Web Workers under the CSP and shows a hash rate', !!rate && !/^0 H/.test(rate), rate);
  await waitFor(`!!document.querySelector('${T('found')}[data-status="paid"]')`, 240000, 'a paid solution');
  check('a solution found in the browser is paid through the relayer', true, `${Math.round((Date.now() - t0) / 1000)} s after start`);
  // The relayer answers with the transaction hash before it is mined, so wait for the next blocks.
  let mined0 = 0n;
  for (let i = 0; i < 30 && mined0 === 0n; i++) {
    mined0 = await pub.readContract({ address: mining, abi: MINING_ABI, functionName: 'minedBy', args: [userAcc.address] });
    if (mined0 === 0n) await sleep(2000);
  }
  check('the reward is on the chain for the mining address', mined0 > 0n, `${formatEther(mined0)} tOYS`);
  await shot('mining-desktop');

  // Booster: approve + buy the 1.5x tier ($1,000) through the page with the wallet.
  const tiers = await ev(`[...document.querySelectorAll('[data-test^="buy-"]')].map((b) => b.getAttribute('data-test'))`);
  if (!(await click(T('buy-2')))) throw new Error(`booster button not clickable (${tiers})`);
  await waitFor(`/active on/.test((document.querySelector('${T('buy-msg')}') || {}).innerText || '')`, 180000, 'the booster purchase');
  const bps = await pub.readContract({ address: mining, abi: MINING_ABI, functionName: 'boostOf', args: [userAcc.address] });
  const usdAfter = await pub.readContract({ address: getAddress(shop.paymentToken), abi: ERC20_ABI, functionName: 'balanceOf', args: [treasury] });
  check('booster bought on the page: 1.5x on the chain, 1,000 test dollars to the treasury', bps === 15000n && usdAfter - usdBefore === parseUnits('1000', shop.paymentDecimals), `approve + buy, wallet calls: ${walletLog.filter((m) => m === 'eth_sendTransaction').length} transactions`);
  await waitFor(`!!document.querySelector('${T('boosted')}')`, 30000, 'the booster badge');
  check('the page shows the running booster', /1\.5x active/.test(await textOf(T('boosted'))));

  // Free mining stopped the miner at the daily limit (OysBioMining 1.2.0); with the booster it runs on.
  const freeCap = await pub.readContract({ address: mining, abi: MINING_ABI, functionName: 'freeDailyCap' }).catch(() => 0n);
  if (freeCap > 0n) {
    const minedFree = await pub.readContract({ address: mining, abi: MINING_ABI, functionName: 'minedBy', args: [userAcc.address] });
    check('free mining stopped the page miner at the daily limit', !!(await ev(`!!document.querySelector('${T('start')}')`)) && minedFree + (minedFree * 2n) / 98n <= freeCap, `${formatEther(minedFree)} tOYS to the miner, limit ${formatEther(freeCap)} including the relay fee`);
    if (!(await click(T('start')))) throw new Error('start button disabled after the booster');
  }

  // Boosted solutions pay 1.5x.
  const before = await pub.getBlockNumber();
  const end = Date.now() + 240000;
  let boosted = null;
  while (Date.now() < end && !boosted) {
    await sleep(5000);
    const logs = await pub.getContractEvents({ address: mining, abi: MINING_ABI, eventName: 'Mined', args: { beneficiary: userAcc.address }, fromBlock: before });
    boosted = logs.find((l) => l.args.boostBps === 15000n);
  }
  check('a solution mined after the purchase pays 1.5x the base reward (minus the 2% relay fee)', !!boosted && boosted.args.reward + boosted.args.fee === (BigInt(reg.mining.config.baseReward) * 15000n) / 10000n, boosted ? `${formatEther(boosted.args.reward)} + fee ${formatEther(boosted.args.fee)}` : 'none');
  await shot('mining-boosted');
  await shot('mining-mobile', 390, 844);
  await click(T('stop'));
  check('no page errors and no CSP violations', pageErrors.length === 0 && cspViolations.length === 0, [...pageErrors, ...cspViolations].slice(0, 2).join(' | '));
  const minedEnd = await pub.readContract({ address: mining, abi: MINING_ABI, functionName: 'minedBy', args: [userAcc.address] });
  return { user: userAcc.address, mined: formatEther(minedEnd), rate };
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
fs.writeFileSync(path.join(REPO, 'contracts', 'results', 'mining-ui-testnet.json'), JSON.stringify({ date: new Date().toISOString(), base: BASE, passed, total: results.length, summary, results }, null, 2) + '\n');
console.log(`${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
