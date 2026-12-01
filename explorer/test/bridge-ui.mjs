// The testnet bridge with smart routing in a real browser, through the Bridge page, with a test wallet that knows both
// chains (it switches when the page asks): Sepolia ETH to sepETH; Sepolia ETH to tUSDC (bridge, then the swap once it has
// arrived); sepETH back to Sepolia ETH; and tUSDC to Sepolia ETH in one transaction through the swap bridge contract.
// Every amount is checked on both chains, not only on the page. Test funds only; the test key is new each run, funded by
// the bridge deployer, and its Sepolia ETH goes back to the deployer at the end.
//
//   node explorer/test/bridge-ui.mjs --base https://app.oys.bio/testnet [--shots <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(REPO, 'contracts', 'package.json'));
const { createPublicClient, createWalletClient, defineChain, http, parseEther, formatEther, formatUnits, parseAbi, decodeEventLog } = require('viem');
const { generatePrivateKey, privateKeyToAccount } = require('viem/accounts');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const BASE = String(opt('base', 'https://app.oys.bio/testnet')).replace(/\/$/, '');
const SHOTS = opt('shots', null);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => { results.push({ name, ok: !!ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); };
const cleanup = [];

const reg = JSON.parse(fs.readFileSync(path.join(REPO, 'chain', 'testnet', 'contracts.json'), 'utf8'));
const BR = reg.bridge;
if (!BR || BR.status !== 'live') throw new Error('chain/testnet/contracts.json has no live bridge');
const route = BR.routes[0];
const K = JSON.parse(fs.readFileSync(path.join(REPO, 'keys', 'testnet', 'bridge', 'keys.json'), 'utf8'));
const mk = (id, name, sym, url) => {
  const chain = defineChain({ id, name, nativeCurrency: { name: sym, symbol: sym, decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  const transport = http(url, { fetchOptions: { headers: { 'user-agent': 'oysbio-bridge-test' } }, retryCount: 5, retryDelay: 1500 });
  return { id, chain, transport, pub: createPublicClient({ chain, transport, pollingInterval: 1000 }) };
};
const CH = {
  69798: mk(69798, 'OysBio Chain Testnet', 'tOYS', 'https://testnet-rpc.oys.bio'),
  [BR.remote.chainId]: mk(BR.remote.chainId, 'Sepolia', 'ETH', BR.remote.walletRpc),
};
const O = CH[69798];
const S = CH[BR.remote.chainId];
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);
const user = privateKeyToAccount(generatePrivateKey());
const wallets = Object.fromEntries(Object.values(CH).map((c) => [c.id, createWalletClient({ chain: c.chain, transport: c.transport, account: user })]));
let current = 69798;

async function browser() {
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-bridge-e2e-'));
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
  // a wallet that knows the OysBio testnet and Sepolia and switches when asked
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
    if (method === 'eth_sendTransaction') {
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
      throw new Error(`timeout waiting for ${label}: ${(await body().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400)}`);
    },
    click: (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`),
    async clickText(sel, re) {
      return ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test(x.innerText)); if (!b) return false; b.click(); return true; })()`);
    },
    type: (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`),
    text: (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`),
    async shot(name) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
    },
  };
  return B;
}

const sepEth = (a) => O.pub.readContract({ address: route.local, abi: ERC20, functionName: 'balanceOf', args: [a] });
const supply = () => O.pub.readContract({ address: route.local, abi: ERC20, functionName: 'totalSupply' });
const USDC = reg.testTokens.TUSDC.address;
const SBA = route.swapBridge && route.swapBridge.address;
const ERC = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);
const usdcOf = (a) => O.pub.readContract({ address: USDC, abi: ERC, functionName: 'balanceOf', args: [a] });
const SWAP_EVENT = parseAbi(['event SwapAndBridge(address indexed sender, address indexed tokenIn, uint256 amountIn, uint32 indexed destination, bytes32 recipient, uint256 bridged, bytes32 messageId)']);
// Public RPC endpoints sit behind load balancers and can answer from a node one or two blocks behind the one that saw
// the delivery; a value expected to change is read until it does (at most a minute).
async function settle(read, want) {
  let v = await read();
  for (let i = 0; i < 30 && !want(v); i++) { await sleep(2000); v = await read(); }
  return v;
}
const locked = () => S.pub.getBalance({ address: route.remote });
// the amount format of the page: cut, never rounded up
const cut = (s) => { const [i, f = ''] = String(s).split('.'); const n = Number(i); const fr = f.slice(0, n >= 1000 ? 2 : n >= 1 ? 6 : 8).replace(/0+$/, ''); return fr ? `${i}.${fr}` : i; };
const job = (sel) => `(document.querySelector('[data-test="bridge-job"] ${sel}') || {}).innerText || ''`;
async function pickToken(B, symbol) {
  await B.click('[data-test="bridge-pick"]');
  await B.waitFor(`!!document.querySelector('[data-test="token-picker"] [data-token="${symbol}"]')`, 20000, `${symbol} in the token list`);
  await B.click(`[data-test="token-picker"] [data-token="${symbol}"]`);
  await sleep(500);
}

try {
  if (!SBA) throw new Error('chain/testnet/contracts.json has no swap bridge for the route');
  // fund the new test key: a little Sepolia ETH to bridge, a little tOYS for gas on OysBio
  const dep = privateKeyToAccount(K.deployer.privateKey);
  for (const [c, v] of [[S, parseEther('0.0025')], [O, parseEther('1')]]) {
    const w = createWalletClient({ chain: c.chain, transport: c.transport, account: dep });
    const h = await w.sendTransaction({ to: user.address, value: v });
    const r = await c.pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error(`funding on ${c.chain.name} failed`);
  }
  console.log(`test wallet ${user.address} funded on both chains`);
  const [lockedBefore, supplyBefore] = [await locked(), await supply()];
  check('before the test every sepETH is backed by ETH locked on Sepolia', lockedBefore >= supplyBefore, `${formatEther(lockedBefore)} locked, ${formatEther(supplyBefore)} issued`);

  const B = await browser();
  await B.open(`${BASE}/bridge`);
  await B.waitFor(`!!document.querySelector('[data-test="bridge-form"]')`, 60000, 'the bridge form');
  check('the testnet page shows the transfer form and says it is test funds only', /Testnet bridge/.test(await B.text('[data-test="bridge-testnet"]')));
  check('the backing panel reads both chains and says fully backed', /Fully backed/.test(await B.text('[data-test="bridge-backing"]')));
  check('both directions show as open', (await B.text('[data-test="bridge-health-in"]')) === 'Open' && (await B.text('[data-test="bridge-health-out"]')) === 'Open');
  await B.click('[data-test="bridge-go"]'); // Connect wallet
  await B.waitFor(`/^Enter an amount/.test((document.querySelector('[data-test="bridge-go"]') || {}).innerText || '')`, 30000, 'the connected form');
  await B.waitFor(`/[1-9]/.test((document.querySelector('[data-test="bridge-balance"]') || {}).innerText || '')`, 60000, 'the Sepolia balance');
  await B.shot('bridge-in-ready');

  // 1. Sepolia ETH -> sepETH, straight through the bridge
  const IN = '0.0005';
  let t0 = Date.now();
  await B.type('[data-test="bridge-amount"]', IN);
  await B.waitFor(`/^Bridge 0\\.0005 ETH to OysBio testnet/.test(document.querySelector('[data-test="bridge-go"]').innerText)`, 15000, 'the bridge button');
  check('bridge only: the route says straight through the bridge, one transaction', /Straight through the bridge/.test(await B.text('[data-test="bridge-route"]')) && (await B.text('[data-test="bridge-txs"]')) === 'One transaction');
  await B.click('[data-test="bridge-go"]');
  await B.waitFor(`/Accepted/.test(${job('')}) && !!document.querySelector('[data-test="bridge-job"] small')`, 240000, 'the Sepolia transaction');
  check('the page switched the wallet to Sepolia, sent the transfer and shows the bridge message id', current === BR.remote.chainId);
  await B.waitFor(`/^Arrived/.test(${job('[data-test="bridge-delivered"]')})`, 600000, 'the delivery on the OysBio testnet');
  let got = await settle(() => sepEth(user.address), (v) => v === parseEther(IN));
  check('0.0005 ETH from Sepolia arrived as exactly 0.0005 sepETH on the OysBio testnet', got === parseEther(IN), `${formatEther(got)} sepETH after ${Math.round((Date.now() - t0) / 1000)} s`);
  await B.clickText('.br-job .btn', '/Switch my wallet back/');
  await sleep(1500);
  check('the page switches the wallet back to the OysBio testnet', current === 69798);

  // 2. Sepolia ETH -> tUSDC: bridge, then the swap once it has arrived
  const IN2 = '0.0008';
  await pickToken(B, 'tUSDC');
  await B.type('[data-test="bridge-amount"]', IN2);
  await B.waitFor(`/^Bridge 0\\.0008 ETH, then swap to tUSDC/.test(document.querySelector('[data-test="bridge-go"]').innerText)`, 15000, 'the bridge-then-swap button');
  const r2 = await B.text('[data-test="bridge-route"]');
  check('bridge then swap: two legs, the pool path through tOYS, two transactions, a minimum shown', /BRIDGE/i.test(r2) && /SWAP/i.test(r2) && /sepETH → tOYS → tUSDC/.test(r2) && (await B.text('[data-test="bridge-txs"]')) === 'Two transactions' && /tUSDC/.test(await B.text('[data-test="bridge-min"]')), r2.replace(/\s+/g, ' ').slice(0, 160));
  await B.shot('bridge-in-swap-ticket');
  t0 = Date.now();
  await B.click('[data-test="bridge-go"]');
  await B.waitFor(`/0\\.0008 ETH to tUSDC/.test(${job('')}) && /Accepted/.test(${job('')}) && !!document.querySelector('[data-test="bridge-job"] small')`, 240000, 'the Sepolia transaction of the second transfer');
  await B.waitFor(`/^Ready to swap to tUSDC/.test(${job('[data-test="bridge-swapstep"]')})`, 600000, 'the arrival and the swap step');
  got = await settle(() => sepEth(user.address), (v) => v === parseEther('0.0013'));
  check('0.0008 ETH arrived as exactly 0.0008 sepETH and the page offers the swap', got === parseEther('0.0013'), `${Math.round((Date.now() - t0) / 1000)} s`);
  const u0 = await usdcOf(user.address);
  await B.click('[data-test="bridge-finish"]');
  await B.waitFor(`/^Swapped:/.test(${job('[data-test="bridge-swapstep"]')})`, 240000, 'the swap after arrival');
  const u1 = await settle(() => usdcOf(user.address), (v) => v > u0);
  const shown = (await B.text('[data-test="bridge-job"] [data-test="bridge-swapstep"]')).match(/Swapped: ([0-9.,]+) tUSDC/);
  check('the swap ran on OysBio (the wallet switched back), took exactly the 0.0008 sepETH, and the page shows what arrived', current === 69798 && (await sepEth(user.address)) === parseEther(IN) && u1 > u0 && shown && shown[1].replace(/,/g, '') === cut(formatUnits(u1 - u0, 6)), `${formatUnits(u1 - u0, 6)} tUSDC, page ${shown && shown[1]}`);
  await B.shot('bridge-in-swap-done');

  // 3. sepETH -> Sepolia ETH, straight through the bridge
  const OUT = '0.0003';
  await B.click('[data-test="bridge-flip"]');
  await pickToken(B, 'sepETH');
  await B.waitFor(`/[1-9]/.test((document.querySelector('[data-test="bridge-balance"]') || {}).innerText || '')`, 60000, 'the sepETH balance');
  await B.type('[data-test="bridge-amount"]', OUT);
  await B.waitFor(`/^Bridge 0\\.0003 sepETH to Sepolia/.test(document.querySelector('[data-test="bridge-go"]').innerText)`, 15000, 'the bridge button (back)');
  let ethBefore = await S.pub.getBalance({ address: user.address });
  t0 = Date.now();
  await B.click('[data-test="bridge-go"]');
  await B.waitFor(`/0\\.0003 sepETH to Sepolia/.test(${job('')}) && !!document.querySelector('[data-test="bridge-job"] small')`, 240000, 'the OysBio transaction');
  check('a new transfer replaces the progress of the finished one', !/^Arrived/.test(await B.ev(job('[data-test="bridge-delivered"]'))));
  await B.waitFor(`/^Arrived: 0\\.0003 ETH/.test(${job('[data-test="bridge-delivered"]')})`, 600000, 'the delivery on Sepolia');
  let ethAfter = await settle(() => S.pub.getBalance({ address: user.address }), (v) => v - ethBefore === parseEther(OUT));
  check('0.0003 sepETH sent back was burned here and released as exactly 0.0003 ETH on Sepolia', ethAfter - ethBefore === parseEther(OUT), `${Math.round((Date.now() - t0) / 1000)} s`);

  // 4. tUSDC -> Sepolia ETH: swap and bridge in one transaction through the swap bridge
  await pickToken(B, 'tUSDC');
  await B.waitFor(`/[1-9]/.test((document.querySelector('[data-test="bridge-balance"]') || {}).innerText || '')`, 60000, 'the tUSDC balance');
  await B.click('[data-test="bridge-max"]');
  await B.waitFor(`/^Swap and bridge [0-9.,]+ tUSDC to Sepolia/.test(document.querySelector('[data-test="bridge-go"]').innerText)`, 15000, 'the swap-and-bridge button');
  check('swap and bridge: one transaction through the pools to sepETH', (await B.text('[data-test="bridge-txs"]')) === 'One transaction' && /tUSDC → tOYS → sepETH/.test(await B.text('[data-test="bridge-route"]')));
  const usdcAll = await usdcOf(user.address);
  ethBefore = await S.pub.getBalance({ address: user.address });
  t0 = Date.now();
  await B.click('[data-test="bridge-go"]');
  await B.waitFor(`/tUSDC to ETH on Sepolia/.test(${job('')}) && /Swapped and sent, one transaction/.test(${job('')}) && !!document.querySelector('[data-test="bridge-job"] small')`, 240000, 'the swap-and-bridge transaction');
  const href = await B.ev(`(document.querySelector('[data-test="bridge-job"] li a') || {}).href || ''`);
  const hash = (href.match(/0x[0-9a-f]{64}/i) || [])[0];
  const rc = await O.pub.getTransactionReceipt({ hash });
  const ev = rc.logs.filter((l) => l.address.toLowerCase() === SBA.toLowerCase()).map((l) => decodeEventLog({ abi: SWAP_EVENT, data: l.data, topics: l.topics }))[0];
  check('one transaction paid all the tUSDC (exact approval used up) and bridged what the pools gave', ev && ev.args.amountIn === usdcAll && (await usdcOf(user.address)) === 0n && (await O.pub.readContract({ address: USDC, abi: ERC, functionName: 'allowance', args: [user.address, SBA] })) === 0n, ev ? `${formatUnits(usdcAll, 6)} tUSDC -> ${formatEther(ev.args.bridged)} sepETH` : 'no SwapAndBridge event');
  const [n0, a0, b0] = await Promise.all([O.pub.getBalance({ address: SBA }), sepEth(SBA), usdcOf(SBA)]);
  check('the swap bridge contract holds nothing afterwards', n0 === 0n && a0 === 0n && b0 === 0n);
  await B.waitFor(`/^Arrived: /.test(${job('[data-test="bridge-delivered"]')})`, 600000, 'the delivery on Sepolia (swap and bridge)');
  ethAfter = await settle(() => S.pub.getBalance({ address: user.address }), (v) => v - ethBefore === ev.args.bridged);
  check('exactly the bridged amount arrived as ETH on Sepolia, and the page shows it', ethAfter - ethBefore === ev.args.bridged && (await B.ev(job('[data-test="bridge-delivered"]'))).includes(cut(formatEther(ev.args.bridged))), `${formatEther(ethAfter - ethBefore)} ETH after ${Math.round((Date.now() - t0) / 1000)} s`);
  await B.shot('bridge-out-swap-done');

  // the backing moved by the net amount on both chains
  const net = parseEther(IN) + parseEther(IN2) - parseEther(OUT) - ev.args.bridged;
  const lockedAfter = await settle(locked, (v) => v - lockedBefore === net);
  const supplyAfter = await settle(supply, (v) => v - supplyBefore === net);
  check('after all four transfers the backing moved by exactly the net amount on both chains', lockedAfter - lockedBefore === net && supplyAfter - supplyBefore === net && lockedAfter >= supplyAfter, `${formatEther(lockedAfter)} locked, ${formatEther(supplyAfter)} issued`);
  await B.open(`${BASE}/bridge`);
  const mark = user.address.slice(0, 6).toLowerCase();
  const listed = `(() => { const rows = [...document.querySelectorAll('.br-recent tbody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ').toLowerCase()); return rows.filter((r) => r.includes('delivered') && r.includes(${JSON.stringify(mark)})).length >= 4; })()`;
  let listedOk = true;
  await B.waitFor(listed, 90000, 'the four transfers as delivered in the list').catch(() => { listedOk = false; });
  check('the four transfers of this test appear under recent transfers as delivered', listedOk);
  check('no script errors or CSP violations in the browser', !B.errors.length, B.errors.slice(0, 3).join(' | '));
} catch (e) {
  check('the run finished', false, e.message.slice(0, 600));
} finally {
  for (const f of cleanup) await f().catch(() => {});
  // the Sepolia test ETH left in the test key goes back to the bridge deployer
  try {
    // the public RPC can answer from a node a block or two behind the last delivery: take the highest of a few reads
    let left = 0n;
    for (let i = 0; i < 6; i++) {
      const v = await S.pub.getBalance({ address: user.address }).catch(() => 0n);
      if (v > left) left = v;
      await sleep(2500);
    }
    const fees = await S.pub.estimateFeesPerGas();
    const cost = 21000n * fees.maxFeePerGas;
    if (left > cost) {
      const h = await wallets[S.id].sendTransaction({ to: K.deployer.address, value: left - cost, gas: 21000n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
      await S.pub.waitForTransactionReceipt({ hash: h });
      console.log(`returned ${formatEther(left - cost)} Sepolia ETH to the deployer`);
    }
  } catch (e) {
    console.log(`could not return the Sepolia ETH: ${e.shortMessage || e.message}`);
  }
  const out = path.join(REPO, 'contracts', 'results', 'bridge-ui-testnet.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: BASE, user: user.address, results }, null, 2) + '\n');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} passed`);
  process.exit(bad ? 1 : 0);
}
