// The private bridge between chains on the live app (app.oys.bio/bridge), in headless Edge with a test wallet: the form
// loads with its assets, an estimate comes back, and "Get the deposit address" returns a deposit address that the page
// itself checked against 1Click's signature. Nothing is paid (the address simply expires). No script errors or CSP
// violations. Screenshots with --out <folder>.
//   node explorer/test/xchain-ui.mjs [--app https://app.oys.bio] [--out <folder>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const APP = arg('app', 'https://app.oys.bio').replace(/\/+$/, '');
const OUT = arg('out', '');
const TEST_ACCOUNT = '0x7a3f9c21e8b04d5a6c1f2e3d4b5a69788d1e2f3a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => { results.push({ name, ok: !!ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); };
const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const dport = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-xchain-ui-'));
const b = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 80 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${dport}/json`)).json()).find((t) => t.type === 'page'); } catch {}
  if (!target) await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let msgId = 0;
const pend = new Map();
const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/favicon/.test(d.params.entry.url || '') && !/cloudflareinsights|beacon/i.test(d.params.entry.text || '')) errors.push(d.params.entry.text);
};
const cdp = (method, params = {}) => new Promise((r) => { const i = ++msgId; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
  return x.result?.result?.value;
};
const until = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await ev(expr)) return true; } catch {} await sleep(300); }
  return false;
};
const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const shot = async (name) => {
  if (!OUT) return;
  fs.mkdirSync(OUT, { recursive: true });
  const h = await ev('document.documentElement.scrollHeight');
  const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: Math.min(h, 3000), scale: 1 }, captureBeyondViewport: true });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(x.result.data, 'base64'));
};
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Log.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const ACCT = '${TEST_ACCOUNT}', KEY = 'test_wallet_ok';
  const ok = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const provider = { async request({ method }) {
    if (method === 'eth_accounts') return ok() ? [ACCT] : [];
    if (method === 'eth_requestAccounts') { localStorage.setItem(KEY, '1'); return [ACCT]; }
    if (method === 'eth_chainId') return '0x110a5';
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
    throw Object.assign(new Error('test wallet: ' + method), { code: 4200 });
  }, on() {}, removeListener() {} };
  window.ethereum = provider;
  const detail = Object.freeze({ info: { uuid: 'test-wallet', name: 'Test Wallet', icon: '', rdns: 'test.wallet' }, provider });
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })));
  window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
})();` });

try {
  await cdp('Page.navigate', { url: APP + '/bridge' });
  await until("!!document.querySelector('[data-test=wallet-option], [data-test=xchain-form]')");
  await ev("document.querySelector('[data-test=wallet-option]')?.click()");
  check('the Bridge page shows the private bridge between chains', await until("!!document.querySelector('[data-test=xchain-form]')"), await ev('location.href'));
  // since 30 November 2026 the page opens on the standard bridge (the smart router); the private bridge is the other tab
  await ev("document.querySelector('[data-test=xchain-mode-private]')?.click()");
  const opts = await ev("[...document.querySelectorAll('[data-test=xchain-from] option')].map(o => o.value).join(',')");
  check('its assets are the pinned ones (no Bitcoin yet)', /base-eth/.test(opts) && /sol/.test(opts) && /tron-usdt/.test(opts) && !/btc/.test(opts), opts);
  check('into and out of OysBio Chain is still shown as opening soon', /Into and out of OysBio Chain: opening soon/.test(await ev("document.querySelector('[data-test=bridge-status]')?.innerText || ''")));
  await type('[data-test=xchain-from]', 'base-eth');
  await type('[data-test=xchain-to]', 'sol');
  await type('[data-test=xchain-amount]', '0.05');
  // from an EVM chain the wallet comes first (since 30 November 2026 the connected wallet pays the deposit address
  // itself; this test wallet cannot switch chains, so the deposit address stays open for payment)
  if (/Connect wallet/.test(await ev("document.querySelector('[data-test=xchain-go]')?.innerText || ''"))) await ev("document.querySelector('[data-test=xchain-go]').click()");
  check('an estimate comes back (SOL, about 2% in all with OysBio\'s 2%)', await until("/≈/.test(document.querySelector('[data-test=xchain-out]')?.value || '') && /in all/.test(document.body.innerText)"), await ev("document.querySelector('[data-test=xchain-out]')?.value"));
  await type('[data-test=xchain-recipient]', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  await type('[data-test=xchain-refund]', '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e');
  await until("!document.querySelector('[data-test=xchain-go]').disabled");
  await shot('xchain-form');
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  check('a deposit address comes back, checked by the page against 1Click\'s signature', await until("!!document.querySelector('[data-test=xchain-deposit]')", 40000), await ev("(document.querySelector('[data-test=xchain-msg]') || {}).innerText || ''"));
  const dep = await ev("document.querySelector('[data-test=xchain-deposit]')?.innerText || ''");
  check('the deposit address is a Base address and the transfer waits for the payment', /^0x[0-9a-fA-F]{40}$/.test(dep) && /Waiting for your payment/.test(await ev("document.querySelector('[data-test=xchain-job]')?.innerText || ''")), dep);
  await shot('xchain-deposit');
  check('no script errors or CSP violations', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('run', false, e.message);
} finally {
  ws.close();
  b.kill();
  await sleep(600);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
