// The Private page (app.oys.bio/testnet/private) in a real browser, against the live testnet: the privacy pool, its
// relayer and approval service, OysBio Intents and its solver, the Sepolia bridge. A test wallet that knows both chains
// (it switches when the page asks) and signs typed data. Every amount is checked on the chains, not only on the page.
//   1. unlock (two signatures, no transaction)
//   2. add tOYS straight into the pool; add tUSDC through a deposit address (swapped and shielded); add ETH from
//      Sepolia through the bridge to a deposit address; add tUSDC paid by hand to a deposit address shown on the page
//   3. after the approval wait: send privately, swap privately to tUSDC, bridge privately to Sepolia, each to a new
//      address, through the relayer (no transaction from the test wallet)
//   4. take back a deposit made through a deposit address: it goes to the refund address of its quote
// Test funds only: a new key each run, tOYS from the testnet deployer, Sepolia ETH from the bridge deployer (what is
// left goes back at the end).
//
//   node explorer/test/private-ui.mjs --base https://app.oys.bio/testnet [--shots <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(REPO, 'contracts', 'package.json'));
const { createPublicClient, createWalletClient, defineChain, http, parseEther, parseUnits, formatEther, formatUnits, parseAbi, decodeEventLog, getAddress } = require('viem');
const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
const P = await import(new URL(`file:///${path.join(REPO, 'explorer', 'web', 'src', 'lib', 'privacy-core.js').replace(/\\/g, '/')}`).href);
const { loadAccount } = await import(new URL(`file:///${path.join(REPO, 'contracts', 'scripts', 'net.mjs').replace(/\\/g, '/')}`).href);
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const BASE = String(opt('base', 'https://app.oys.bio/testnet')).replace(/\/$/, '');
const API = String(opt('api', 'https://explorer-testnet.oys.bio/api')).replace(/\/$/, '');
const SHOTS = opt('shots', null);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => { results.push({ name, ok: !!ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); };
const cleanup = [];
const t0 = Date.now();
const since = () => `${Math.round((Date.now() - t0) / 1000)} s`;

const reg = JSON.parse(fs.readFileSync(path.join(REPO, 'chain', 'testnet', 'contracts.json'), 'utf8'));
const BR = reg.bridge;
const route = BR.routes[0];
const K = JSON.parse(fs.readFileSync(path.join(REPO, 'keys', 'testnet', 'bridge', 'keys.json'), 'utf8'));
const mk = (id, name, sym, url) => {
  const chain = defineChain({ id, name, nativeCurrency: { name: sym, symbol: sym, decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  const transport = http(url, { fetchOptions: { headers: { 'user-agent': 'oysbio-private-test' } }, retryCount: 5, retryDelay: 1500 });
  return { id, chain, transport, pub: createPublicClient({ chain, transport, pollingInterval: 1000 }) };
};
const CH = {
  69798: mk(69798, 'OysBio Chain Testnet', 'tOYS', 'https://testnet-rpc.oys.bio'),
  [BR.remote.chainId]: mk(BR.remote.chainId, 'Sepolia', 'ETH', BR.remote.walletRpc),
};
const O = CH[69798];
const S = CH[BR.remote.chainId];
const ERC = parseAbi(['function balanceOf(address) view returns (uint256)', 'function mint(address,uint256)', 'function transfer(address,uint256) returns (bool)']);
const ACCOUNT_EVENTS = parseAbi(['event Refunded(bytes32 indexed termsHash, address indexed token, uint256 amount, address to)']);
const USDC = getAddress(reg.testTokens.TUSDC.address);
const user = privateKeyToAccount(generatePrivateKey());
const wallets = Object.fromEntries(Object.values(CH).map((c) => [c.id, createWalletClient({ chain: c.chain, transport: c.transport, account: user })]));
let current = 69798;
let signs = 0;
let sends = 0;
const usdcOf = (a) => O.pub.readContract({ address: USDC, abi: ERC, functionName: 'balanceOf', args: [a] });
const api = async (p) => { const r = await fetch(API + p, { headers: { origin: 'https://app.oys.bio', 'user-agent': UA } }); const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${r.status} ${j.error || ''}`); return j; };
// the page cuts amounts, never rounds up: 2 decimals from 1,000, 6 from 1, else 8
const cut = (v) => { const [i, f = ''] = formatEther(v).split('.'); const n = Number(i); const fr = f.slice(0, n >= 1000 ? 2 : n >= 1 ? 6 : 8).replace(/0+$/, ''); const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ','); return fr ? `${int}.${fr}` : int; };
let KEYS = null;
let SCOPE = 0n;
async function scan() {
  const e = await api('/privacy/events');
  return P.scanAccount({ keys: KEYS, scope: SCOPE, events: { deposits: e.deposits, withdrawals: e.withdrawals, ragequits: e.returns } });
}
const held = (a) => a.notes.filter((n) => n.status === 'active').reduce((x, n) => x + n.current.value, 0n);
const balance = async () => held(await scan());
async function settle(read, want, tries = 30) {
  let v = await read();
  for (let i = 0; i < tries && !want(v); i++) { await sleep(2000); v = await read(); }
  return v;
}

async function browser() {
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-private-e2e-'));
  const b = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  cleanup.push(async () => { b.kill(); await sleep(800); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} });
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
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++msgId; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => {
    const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
    return x.result?.result?.value;
  };
  async function walletCall(method, params) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [user.address.toLowerCase()];
    if (method === 'eth_chainId') return '0x' + current.toString(16);
    if (method === 'wallet_switchEthereumChain') {
      const id = parseInt(params[0].chainId, 16);
      if (!CH[id]) { const e = new Error('Unrecognized chain ID'); e.code = 4902; throw e; }
      current = id;
      return null;
    }
    if (method === 'wallet_addEthereumChain') { const id = parseInt(params[0].chainId, 16); if (CH[id]) current = id; return null; }
    if (method === 'eth_signTypedData_v4') {
      signs++;
      const td = JSON.parse(params[1]);
      const { EIP712Domain, ...types } = td.types;
      return user.signTypedData({ domain: td.domain, types, primaryType: td.primaryType, message: td.message });
    }
    if (method === 'eth_sendTransaction') {
      sends++;
      const t = params[0];
      return wallets[current].sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n, ...(t.gas ? { gas: BigInt(t.gas) } : {}) });
    }
    return CH[current].pub.request({ method, params });
  }
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text || '') && !/cloudflareinsights|beacon/i.test(m.params.entry.text || '')) errors.push(m.params.entry.text);
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__oysWalletSend') {
      const q = JSON.parse(m.params.payload);
      let reply;
      try { reply = { id: q.id, result: await walletCall(q.method, q.params) }; } catch (err) { reply = { id: q.id, error: { code: err.code || -32000, message: err.shortMessage || err.message } }; }
      cdp('Runtime.evaluate', { expression: `window.__oysWalletReply(${JSON.stringify(JSON.stringify(reply))})` });
    }
  };
  const PROVIDER = `(() => {
    const pending = new Map();
    let n = 0;
    try { localStorage.removeItem('oys_app_off'); } catch {}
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
  const B = {
    errors, ev, body,
    open: (url) => cdp('Page.navigate', { url }),
    async waitFor(fnText, ms, label) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(fnText).catch(() => false)) return true;
        await sleep(1000);
      }
      throw new Error(`timeout waiting for ${label}: ${(await body().catch(() => '')).replace(/\s+/g, ' ').slice(0, 500)}`);
    },
    click: (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`),
    type: (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`),
    text: (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`),
    async shot(name, width = 1440, dark = false) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      const theme = await ev(`document.documentElement.getAttribute('data-theme') || ''`);
      if (dark) await ev(`document.documentElement.setAttribute('data-theme', 'dark')`);
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 900 : 1000, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
      await sleep(700);
      const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
      const over = await ev('document.documentElement.scrollWidth - innerWidth');
      if (over > 0) check(`screenshot ${name}: no horizontal scroll`, false, `${over}px`);
      if (dark) await ev(theme ? `document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)})` : `document.documentElement.removeAttribute('data-theme')`);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    },
  };
  return B;
}

const T = (n) => `[data-test="${n}"]`;
const go = (B) => B.click(T('pr-go'));
const goLabel = (B) => B.text(T('pr-go'));
const jobState = `(document.querySelector('[data-test="pr-job"] [data-test="pr-job-state"]') || {}).innerText || ''`;
const jobText = `(document.querySelector('[data-test="pr-job"]') || {}).innerText || ''`;
// the newest payment as the page keeps it in this browser
const newestJob = `(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('oys_private_jobs:')); return k ? JSON.parse(localStorage.getItem(k))[0] : null; })()`;
const totalShown = async (B) => parseEther(((await B.text(T('pr-total'))).match(/([0-9][0-9,]*(?:\.[0-9]+)?)/) || ['', '0'])[1].replace(/,/g, ''));
const readyShown = async (B) => parseEther(((await B.text(T('pr-ready'))).match(/([0-9][0-9,]*(?:\.[0-9]+)?) ready/) || ['', '0'])[1].replace(/,/g, ''));
async function tab(B, k) { await B.click(T(`pr-tab-${k}`)); await sleep(300); }
async function pick(B, which, symbol) {
  await B.click(T(`pr-token-${which}`));
  await B.waitFor(`!!document.querySelector('.pr-menu [data-token="${symbol}"]')`, 10000, `${symbol} in the token menu`);
  await B.click(`.pr-menu [data-token="${symbol}"]`);
  await sleep(300);
}
async function waitDone(B, label, ms = 600000) {
  await B.waitFor(`/^(Done|Refunded|Failed|Quote ended|Stopped)/.test(${jobState})`, ms, label);
  return B.ev(jobState);
}

try {
  // fund the new test key: tOYS for gas and the first deposit, Sepolia ETH for adding from Sepolia
  const dep = loadAccount(path.join(REPO, 'keys', 'testnet', 'deployer'));
  const ow = createWalletClient({ chain: O.chain, transport: O.transport, account: dep });
  let h = await ow.sendTransaction({ to: user.address, value: parseEther('4') });
  if ((await O.pub.waitForTransactionReceipt({ hash: h })).status !== 'success') throw new Error('tOYS funding failed');
  const sw = createWalletClient({ chain: S.chain, transport: S.transport, account: privateKeyToAccount(K.deployer.privateKey) });
  h = await sw.sendTransaction({ to: user.address, value: parseEther('0.0012') });
  if ((await S.pub.waitForTransactionReceipt({ hash: h })).status !== 'success') throw new Error('Sepolia funding failed');
  h = await wallets[69798].writeContract({ address: USDC, abi: ERC, functionName: 'mint', args: [user.address, parseUnits('10', 6)], gas: 200000n });
  if ((await O.pub.waitForTransactionReceipt({ hash: h })).status !== 'success') throw new Error('tUSDC mint failed');
  console.log(`test wallet ${user.address} funded (${since()})`);

  // the test wallet's own private keys: the same signature the page asks for (deterministic), so the test reads the
  // exact balance from the pool events while the page shows it cut
  const PI = await api('/privacy');
  SCOPE = BigInt(PI.scope);
  KEYS = P.masterKeys(P.seedFromSignature(await user.signTypedData(P.keyRequest(PI.chainId, PI.entrypoint))));
  const shows = async (B, v) => (await B.text(T('pr-total'))).replace(/\s+/g, ' ').includes(`${cut(v)} tOYS`);
  const grows = async (from, by) => settle(balance, (v) => v === from + by, 45);
  const goIs = (re) => `${re}.test((document.querySelector('${T('pr-go')}') || {}).innerText || '')`;

  const B = await browser();
  await B.open(`${BASE}/private`);
  await B.waitFor(`!!document.querySelector('${T('pr-form')}')`, 90000, 'the private form');
  check('the page opens on the testnet with the test-funds notice and a hidden balance', /Testnet/.test(await B.text(T('pr-testnet'))) && /^Unlock private balance$/.test(await goLabel(B)) && !(await B.ev(`!!document.querySelector('${T('pr-total')}')`)));
  await B.shot('private-locked');
  await B.shot('private-locked-phone', 390);
  await B.shot('private-locked-dark', 1440, true);

  // 1. unlock
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-total')}')`, 60000, 'the unlocked balance');
  check('unlock: the wallet signed twice, no transaction, the balance shows 0', signs === 2 && sends === 0 && (await shows(B, 0n)), `${signs} signatures, ${await B.text(T('pr-total'))}`);

  // 2a. add tOYS straight into the pool
  await tab(B, 'add');
  await B.type(T('pr-amount'), '1.2');
  await B.waitFor(goIs(/^Add 1\.2 tOYS$/), 20000, 'the add button');
  await go(B);
  await waitDone(B, 'the tOYS deposit', 180000);
  const b1 = await grows(0n, parseEther('1.2'));
  await B.waitFor(`/1\\.2 tOYS/.test((document.querySelector('${T('pr-total')}') || {}).innerText || '')`, 60000, 'the balance after the deposit');
  check('add tOYS: one wallet transaction into the pool, 1.2 tOYS in the private balance, waiting for approval', sends === 1 && b1 === parseEther('1.2') && /ready in/.test(await B.text(T('pr-ready'))), `${await B.text(T('pr-ready'))}, ${since()}`);

  // 2b. add tUSDC through a deposit address
  await pick(B, 'in', 'tUSDC');
  await B.type(T('pr-amount'), '3');
  await B.waitFor(goIs(/^Review$/), 20000, 'the review button');
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-review')}')`, 60000, 'the quote');
  const rv = await B.text(T('pr-review'));
  check('add tUSDC: the quote shows the minimum swapped to tOYS and says the deposit address was recomputed in the page', /at least [0-9.,]+ tOYS/.test(rv) && /recomputed in this page/.test(rv), rv.replace(/\s+/g, ' ').slice(0, 200));
  await B.shot('private-review-add');
  await go(B); // Add from my wallet
  await B.waitFor(`/Sent to a one-time deposit address/.test(${jobText})`, 120000, 'the tUSDC transfer');
  const j2 = await B.ev(newestJob);
  const st2 = await waitDone(B, 'the tUSDC to be swapped and added', 600000);
  const s2 = await api(`/intents/status?depositAddress=${j2.dep}`);
  const b2 = await grows(b1, BigInt(s2.received || 0));
  await B.waitFor(`(document.querySelector('${T('pr-total')}') || {}).innerText.includes(${JSON.stringify(cut(b2))})`, 60000, 'the balance after adding tUSDC');
  check('add tUSDC: one plain transfer from the wallet (no approval), swapped at or above the quoted minimum and added to the private balance', st2 === 'Done' && s2.status === 'SUCCESS' && BigInt(s2.received) >= BigInt(s2.minAmountOut) && b2 === b1 + BigInt(s2.received) && sends === 2 && (await usdcOf(j2.dep)) === 0n, `${formatEther(BigInt(s2.received))} tOYS, ${since()}`);

  // 2c. add ETH from Sepolia through the bridge to a deposit address
  await B.click(T('pr-source-sepolia'));
  await B.waitFor(`/[1-9]/.test((document.querySelector('${T('pr-wallet-bal')}') || {}).innerText || '')`, 60000, 'the Sepolia balance');
  await B.type(T('pr-amount'), '0.0005');
  await B.waitFor(goIs(/^Review$/), 20000, 'the review button (Sepolia)');
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-review')}')`, 60000, 'the Sepolia quote');
  await go(B); // Add from Sepolia
  // the newest payment only: an older one further down has links of its own
  await B.waitFor(`/Sent from Sepolia/.test(${jobText}) && !!document.querySelector('[data-test="pr-job"]').querySelector('li.on a')`, 240000, 'the Sepolia transaction');
  check('add from Sepolia: the page switched the wallet to Sepolia and sent the bridge transfer to the deposit address', current === BR.remote.chainId && sends === 3, `chain ${current}, ${sends} transactions`);
  const j3 = await B.ev(newestJob);
  const st3 = await waitDone(B, 'the Sepolia ETH to arrive, be swapped and added', 900000);
  const s3 = await api(`/intents/status?depositAddress=${j3.dep}`);
  const b3 = await grows(b2, BigInt(s3.received || 0));
  check('add from Sepolia: delivered by the bridge, swapped to tOYS at or above the minimum and added', st3 === 'Done' && s3.status === 'SUCCESS' && b3 === b2 + BigInt(s3.received) && BigInt(s3.received) >= BigInt(s3.minAmountOut), `${formatEther(BigInt(s3.received))} tOYS, ${since()}`);
  const homeShown = await B.click(T('pr-home'));
  await sleep(1500);
  check('the page offers to switch the wallet back once the transfer is done, and switches it to the OysBio testnet', homeShown && current === 69798 && !(await B.ev(`!!document.querySelector('${T('pr-home')}')`)), `chain ${current}`);
  await B.click(T('pr-source-wallet'));

  // 2d. a deposit address paid by hand ("pay it from another wallet")
  await pick(B, 'in', 'tUSDC');
  await B.type(T('pr-amount'), '2');
  await B.waitFor(goIs(/^Review$/), 20000, 'the review button (by hand)');
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-manual')}')`, 60000, 'the quote (by hand)');
  await B.click(T('pr-manual'));
  await B.waitFor(`!!document.querySelector('${T('pr-deposit-address')}')`, 20000, 'the deposit address to pay');
  const shownDep = (await B.text(T('pr-deposit-address'))).trim();
  const j4 = await B.ev(newestJob);
  check('by hand: the page shows the deposit address of the quote to pay from any wallet, and sends nothing itself', shownDep.toLowerCase() === j4.dep && sends === 3);
  let h2 = await wallets[69798].writeContract({ address: USDC, abi: ERC, functionName: 'transfer', args: [getAddress(shownDep), parseUnits('2', 6)], gas: 120000n });
  await O.pub.waitForTransactionReceipt({ hash: h2 });
  const st4 = await waitDone(B, 'the payment by hand to be swapped and added', 600000);
  const s4 = await api(`/intents/status?depositAddress=${j4.dep}`);
  const b4 = await grows(b3, BigInt(s4.received || 0));
  check('by hand: the solver found the payment, swapped it and added it to the private balance', st4 === 'Done' && s4.status === 'SUCCESS' && b4 === b3 + BigInt(s4.received), `${formatEther(BigInt(s4.received))} tOYS, ${since()}`);
  await B.waitFor(`(document.querySelector('${T('pr-total')}') || {}).innerText.includes(${JSON.stringify(cut(b4))})`, 60000, 'the balance after all four adds');
  check('the page shows the private balance exactly as the pool events give it (cut, never rounded up)', await shows(B, b4), await B.text(T('pr-total')));
  await B.shot('private-added');

  // 3. wait for the approval of the first deposit
  console.log(`waiting for the approval wait of the pool (${since()})`);
  await B.waitFor(`(() => { const t = (document.querySelector('${T('pr-ready')}') || {}).innerText || ''; const m = t.match(/([0-9][0-9,.]*) ready/); return m && Number(m[1].replace(/,/g, '')) >= 1.2; })()`, 1500000, 'the approval of the first deposit');
  check('approval: the first deposit became ready to spend after the wait', (await readyShown(B)) >= parseEther('1.2'), `${await B.text(T('pr-ready'))}, ${since()}`);
  const sendsBeforePrivate = sends;

  // 3a. send privately
  const A = privateKeyToAccount(generatePrivateKey()).address;
  await tab(B, 'send');
  await B.type(T('pr-amount'), '0.5');
  await B.type(T('pr-to'), A);
  await B.waitFor(goIs(/^Send 0\.5 tOYS privately$/), 20000, 'the send button');
  await B.shot('private-send');
  await go(B);
  const sa = await waitDone(B, 'the private send', 300000);
  const gotA = await settle(() => O.pub.getBalance({ address: A }), (v) => v > 0n);
  const b5 = await settle(balance, (v) => v === b4 - parseEther('0.5'), 45);
  check('send privately: proven in the browser, sent by the relayer, the receiver got 0.5 less the 5% fee, the balance fell by 0.5, and the test wallet sent nothing', sa === 'Done' && gotA === parseEther('0.475') && b5 === b4 - parseEther('0.5') && sends === sendsBeforePrivate, `${formatEther(gotA)} tOYS, ${since()}`);
  await B.shot('private-sent');

  // 3b. swap privately to tUSDC
  const Bx = privateKeyToAccount(generatePrivateKey()).address;
  await tab(B, 'swap');
  await pick(B, 'out', 'tUSDC');
  await B.type(T('pr-amount'), '0.6');
  await B.type(T('pr-to'), Bx);
  await B.waitFor(goIs(/^Review swap$/), 20000, 'the review swap button');
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-review')}')`, 60000, 'the swap quote');
  const rs = await B.text(T('pr-review'));
  check('swap privately: the quote shows the relayer fee, the minimum in tUSDC, the receiver and the checked deposit address', /Relayer fee/.test(rs) && /at least [0-9.,]+ tUSDC/.test(rs) && /recomputed in this page/.test(rs), rs.replace(/\s+/g, ' ').slice(0, 220));
  await B.shot('private-review-swap');
  await B.shot('private-review-swap-dark', 1440, true);
  await B.shot('private-review-swap-phone-dark', 390, true);
  await go(B); // Swap privately
  const sb = await waitDone(B, 'the private swap', 600000);
  const jb = await B.ev(newestJob);
  const sbs = await api(`/intents/status?depositAddress=${jb.dep}`);
  const gotB = await settle(() => usdcOf(Bx), (v) => v > 0n);
  check('swap privately: the receiver got tUSDC at or above the minimum, exactly what the solver reports, and the test wallet sent nothing', sb === 'Done' && sbs.status === 'SUCCESS' && gotB === BigInt(sbs.received) && gotB >= BigInt(sbs.minAmountOut) && sends === sendsBeforePrivate, `${formatUnits(gotB, 6)} tUSDC, ${since()}`);

  // 3c. bridge privately to Sepolia
  const C = privateKeyToAccount(generatePrivateKey()).address;
  await B.waitFor(`(() => { const t = (document.querySelector('${T('pr-ready')}') || {}).innerText || ''; const m = t.match(/([0-9][0-9,.]*) ready/); return m && Number(m[1].replace(/,/g, '')) >= 1.2; })()`, 900000, 'a ready deposit for the bridge transfer');
  await tab(B, 'bridge');
  await B.type(T('pr-amount'), '1');
  await B.type(T('pr-to'), C);
  await B.waitFor(goIs(/^Review transfer$/), 20000, 'the review transfer button');
  await go(B);
  await B.waitFor(`!!document.querySelector('${T('pr-review')}')`, 60000, 'the bridge quote');
  await go(B); // Bridge privately
  const sc = await waitDone(B, 'the private bridge transfer', 900000);
  const jc = await B.ev(newestJob);
  const scs = await api(`/intents/status?depositAddress=${jc.dep}`);
  const gotC = await settle(() => S.pub.getBalance({ address: C }), (v) => v > 0n);
  check('bridge privately: swapped to sepETH, bridged, and exactly that much ETH arrived on Sepolia at the new address; the test wallet sent nothing', sc === 'Done' && scs.status === 'SUCCESS' && gotC === BigInt(scs.received) && gotC >= BigInt(scs.minAmountOut) && sends === sendsBeforePrivate, `${formatEther(gotC)} ETH, ${since()}`);
  await B.shot('private-bridged');
  await B.shot('private-bridged-phone', 390);

  // 4. take back the deposit that came from Sepolia (its depositor is the deposit address): to the quote's refund address
  const idx = j3.index;
  const left = (await scan()).notes.find((n) => n.depositIndex === idx);
  await B.waitFor(`!!document.querySelector('${T(`pr-return-${idx}`)}')`, 30000, 'the take back link');
  await B.click(T(`pr-return-${idx}`));
  await B.waitFor(`/the refund address of the quote/.test((document.querySelector('.pr-back') || {}).innerText || '')`, 30000, 'the take back panel');
  await B.click(T('pr-return-go'));
  await B.waitFor(`/Sent back/.test((document.querySelector('.pr-back') || {}).innerText || '')`, 300000, 'the take back');
  const href = await B.ev(`(document.querySelector('.pr-back a') || {}).href || ''`);
  const rc = await O.pub.getTransactionReceipt({ hash: (href.match(/0x[0-9a-f]{64}/i) || [])[0] });
  const refunded = rc.logs.filter((l) => l.address.toLowerCase() === j3.dep).map((l) => { try { return decodeEventLog({ abi: ACCOUNT_EVENTS, data: l.data, topics: l.topics }); } catch { return null; } }).filter(Boolean)[0];
  check('take back: the deposit address returned what is left of that deposit to the refund address of its quote (the test wallet)', left && left.status === 'active' && refunded && refunded.args.to.toLowerCase() === user.address.toLowerCase() && refunded.args.amount === left.current.value, refunded ? `${formatEther(refunded.args.amount)} tOYS back` : 'no Refunded event');

  check('no deposit address of this run holds anything afterwards', (await Promise.all([j2.dep, j4.dep, jb.dep, jc.dep, j3.dep].map(async (d) => (await O.pub.getBalance({ address: d })) === 0n && (await usdcOf(d)) === 0n))).every(Boolean));
  check('no script errors or CSP violations in the browser', !B.errors.length, B.errors.slice(0, 3).join(' | '));
} catch (e) {
  check('the run finished', false, e.message.slice(0, 700));
} finally {
  for (const f of cleanup) await f().catch(() => {});
  try {
    let left = 0n;
    for (let i = 0; i < 4; i++) { const v = await S.pub.getBalance({ address: user.address }).catch(() => 0n); if (v > left) left = v; await sleep(2000); }
    const fees = await S.pub.estimateFeesPerGas();
    const cost = 21000n * fees.maxFeePerGas;
    if (left > cost) {
      const hh = await wallets[S.id].sendTransaction({ to: K.deployer.address, value: left - cost, gas: 21000n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
      await S.pub.waitForTransactionReceipt({ hash: hh });
      console.log(`returned ${formatEther(left - cost)} Sepolia ETH to the bridge deployer`);
    }
  } catch (e) {
    console.log(`could not return the Sepolia ETH: ${e.shortMessage || e.message}`);
  }
  const out = path.join(REPO, 'contracts', 'results', 'private-ui-testnet.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: BASE, user: user.address, seconds: Math.round((Date.now() - t0) / 1000), results }, null, 2) + '\n');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} passed (${since()})`);
  process.exit(bad ? 1 : 0);
}
