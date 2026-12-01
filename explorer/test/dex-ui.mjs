// The OysBio DEX in a real browser against the testnet: Swap (coin to token, a token to token route through two pools
// with its approval), Trade (sell through the ticket, the trade appears in the list and on the chart), Liquidity (add
// to a pool, the position appears, withdraw all of it) and Market (list an NFT through the page, a second wallet buys
// it; the price is split as the contract says). Every transaction is signed by fresh test keys and sent to the chain;
// each result is checked on the chain, not only on the page. Results go to contracts/results/dex-ui-testnet.json.
//
//   node explorer/test/dex-ui.mjs --base http://app.localhost:4911 --rpc http://127.0.0.1:19545 [--shots <dir>]
//   node explorer/test/dex-ui.mjs --base https://app.oys.bio/testnet --rpc http://127.0.0.1:19545
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, formatEther, formatUnits, getAddress, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i < 0 ? d : argv[i + 1];
};
const BASE = String(opt('base', 'http://app.localhost:4911')).replace(/\/$/, '');
// the testnet explorer behind the pages: on the app or DEX host's /testnet pages it is another site
const API_SITE = String(opt('api-site', /(app|dex)[.]oys[.]bio[/]testnet/.test(BASE) ? 'https://explorer-testnet.oys.bio' : BASE)).replace(/\/$/, '');
const SHOTS = opt('shots', null);
const FUNDER = opt('funder', 'private');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const cleanup = [];
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const PAIR = parseAbi(['function balanceOf(address) view returns (uint256)']);
const FACTORY = parseAbi(['function feeTo() view returns (address)', 'function feeToSetter() view returns (address)']);
const MARKET = parseAbi(['function listings(address, uint256) view returns (address seller, uint128 price, uint64 expires)']);
const NFT721 = parseAbi(['function ownerOf(uint256) view returns (address)']);

async function browser(pub, chainId, getAccount) {
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-dex-e2e-'));
  const b = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  cleanup.push(async () => {
    b.kill();
    await sleep(800);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  });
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
    cdp, ev, errors, body,
    open: (url) => cdp('Page.navigate', { url }),
    async waitFor(fnText, ms, label) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(fnText).catch(() => false)) return true;
        await sleep(500);
      }
      throw new Error(`timeout waiting for ${label}: ${(await body().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400)}`);
    },
    // wait until the button is enabled and its label is an action (not "Enter an amount", "Not enough …"), then click
    async press(sel, label) {
      await B.waitFor(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return !!b && !b.disabled && !/^(Enter|Not enough|Choose|No pool|Price impact|Connect)/.test(b.innerText.trim()); })()`, 30000, label || sel);
      if (!(await B.click(sel))) throw new Error(`could not press ${sel}`);
    },
    click: (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`),
    type: (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    text: (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`),
    async shot(name, width = 1440, height = 1000) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
      await sleep(900);
      const h = await ev('document.documentElement.scrollHeight');
      const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: Math.min(h, 5000), scale: 1 }, captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(x.result.data, 'base64'));
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    },
  };
  return B;
}

async function main() {
  const net = N.network('testnet', opt('rpc'));
  const reg = N.readRegistry(net);
  if (!reg.swap || !reg.market) throw new Error('the DEX is not deployed on the testnet');
  const S = reg.swap;
  const T = reg.testTokens;
  const pub = net.pub;
  const rd = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });
  const ok = async (hash) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return r;
  };
  const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
  const funder = N.wallet(net, N.loadAccount(path.join(REPO, 'keys', 'testnet', 'dev-allocations'), alloc(FUNDER).address));
  const mk = () => {
    const account = privateKeyToAccount(generatePrivateKey());
    return { account, client: createWalletClient({ account, chain: net.chain, transport: http(net.rpc) }) };
  };
  const user = mk();
  const buyer = mk();
  await ok(await funder.sendTransaction({ to: user.account.address, value: parseEther('3000') }));
  await ok(await funder.sendTransaction({ to: buyer.account.address, value: parseEther('500') }));
  let current = user;
  const B = await browser(pub, net.info.chainId, () => current);
  const waitMsg = async (sel, re, label) => {
    const state = () => B.ev(`JSON.stringify({ msg: (document.querySelector(${JSON.stringify(sel)}) || {}).innerText || '', go: (document.querySelector('[data-test="swap-go"],[data-test="add-go"]') || {}).innerText || '', errors: [] })`).catch(() => '');
    const t0 = setInterval(async () => console.log('   …', label, await state(), B.errors.slice(-2).join(' | ')), 20000);
    try {
      await B.waitFor(`(() => { const t = (document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''; return ${re}.test(t) || /failed|cancelled|reverted|not enough|moved beyond/i.test(t); })()`, 180000, label);
    } finally {
      clearInterval(t0);
    }
    return B.text(sel);
  };
  const waitMsgOld = async (sel, re, label) => {
    await B.waitFor(`(() => { const t = (document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''; return ${re}.test(t) || /failed|cancelled|reverted|not enough|moved beyond/i.test(t); })()`, 180000, label);
    return B.text(sel);
  };

  // 0. the protocol fee is on and goes to the testnet Treasury allocation; the fee setter is the timelock
  check('protocol fee on: feeTo = the Treasury allocation, fee setter = the testnet timelock', getAddress(await rd(S.factory, FACTORY, 'feeTo')) === getAddress(S.feeTo) && getAddress(await rd(S.factory, FACTORY, 'feeToSetter')) === getAddress(reg.contracts.OysBioTimelock.address));
  const pool0 = S.pairs.find((p) => p.label === 'tUSDC/tOYS');
  const feeLp0 = await rd(pool0.address, PAIR, 'balanceOf', [S.feeTo]);

  // 1. Swap: 100 tOYS -> tUSDC
  await B.open(`${BASE}/swap?from=tOYS&to=tUSDC`);
  await B.waitFor(`!!document.querySelector('[data-test="amount-in"]') && /Markets/.test(document.body.innerText)`, 90000, 'the swap page');
  check('swap page lists the pools', (await B.ev(`document.querySelectorAll('[data-pool]').length`)) >= 7);
  await B.type('[data-test="amount-in"]', '100');
  await B.waitFor(`Number(document.querySelector('[data-test="amount-out"]').value) > 0`, 20000, 'the quote');
  const shownOut = Number(await B.ev(`document.querySelector('[data-test="amount-out"]').value`));
  check('the ticket shows the fee split (0.25% to liquidity providers, 0.05% to the Treasury)', /0.25% to liquidity providers, 0.05% to the Treasury/.test(await B.text('.st-facts')));
  const usdc0 = await rd(T.TUSDC.address, ERC20, 'balanceOf', [user.account.address]);
  await B.shot('swap-quote');
  await B.press('[data-test="swap-go"]');
  const m1 = await waitMsg('[data-test="swap-msg"]', '/^Done/', 'the first swap');
  const got1 = Number(formatUnits((await rd(T.TUSDC.address, ERC20, 'balanceOf', [user.account.address])) - usdc0, 6));
  check('swap 100 tOYS for tUSDC through the page: received the quoted amount (within the 0.5% tolerance)', /^Done/.test(m1) && got1 >= shownOut * 0.995 && got1 <= shownOut * 1.005, `quoted ${shownOut}, received ${got1}`);

  // 2. Swap tUSDC -> tETH: no direct pool, so the route goes through tOYS; the page approves tUSDC first
  await B.open(`${BASE}/swap?from=tUSDC&to=tETH`);
  await B.waitFor(`!!document.querySelector('[data-test="amount-in"]') && /Balance/.test(document.body.innerText)`, 60000, 'the swap page again');
  await B.type('[data-test="amount-in"]', '20');
  await B.waitFor(`/tOYS/.test((document.querySelector('[data-test="route"]') || {}).innerText || '')`, 20000, 'a two-pool route');
  const route = await B.text('[data-test="route"]');
  check('a pair without its own pool is routed through tOYS', /tUSDC → tOYS → tETH/.test(route), route);
  await B.waitFor(`/Approve tUSDC/.test(document.querySelector('[data-test="swap-go"]').innerText)`, 15000, 'the approve label');
  check('the button says the token must be approved first', true);
  const eth0 = await rd(T.TETH.address, ERC20, 'balanceOf', [user.account.address]);
  await B.press('[data-test="swap-go"]');
  const m2 = await waitMsg('[data-test="swap-msg"]', '/^Done/', 'the routed swap');
  const eth1 = await rd(T.TETH.address, ERC20, 'balanceOf', [user.account.address]);
  check('approve, then swap 20 tUSDC for tETH through two pools', /^Done/.test(m2) && eth1 > eth0, `${formatUnits(eth1 - eth0, 18)} tETH`);
  const left = await rd(T.TUSDC.address, parseAbi(['function allowance(address, address) view returns (uint256)']), 'allowance', [user.account.address, S.router]);
  check('the page approved exactly the amount: nothing stays approved after the swap', left === 0n, `allowance left ${left}`);

  // 3. Trade: sell 10 tOYS in the tOYS/tUSDC market; the trade shows in the list and the chart has candles
  await B.open(`${BASE}/trade?pair=tOYS-tUSDC`);
  await B.waitFor(`!!document.querySelector('[data-test="side-sell"]') && /tOYS\\/tUSDC/.test(document.body.innerText)`, 60000, 'the trade page');
  await B.click('[data-test="side-sell"]');
  await sleep(300);
  await B.type('[data-test="amount-in"]', '10');
  await B.waitFor(`Number(document.querySelector('[data-test="amount-out"]').value) > 0`, 20000, 'the trade quote');
  const usdc1 = await rd(T.TUSDC.address, ERC20, 'balanceOf', [user.account.address]);
  const go = await B.ev(`(() => { const b = document.querySelector('[data-test="swap-go"]'); return JSON.stringify({ text: b.innerText, disabled: b.disabled, from: document.querySelector('.st-tok').innerText, out: document.querySelector('[data-test="amount-out"]').value }); })()`);
  console.log('   sell ticket:', go);
  await B.press('[data-test="swap-go"]');
  const m3 = await waitMsg('[data-test="swap-msg"]', '/^Done/', 'the sell');
  const usdc2 = await rd(T.TUSDC.address, ERC20, 'balanceOf', [user.account.address]);
  check('sell 10 tOYS on the trade page', /^Done/.test(m3) && usdc2 > usdc1, `${formatUnits(usdc2 - usdc1, 6)} tUSDC`);
  await B.waitFor(`document.querySelectorAll('[data-test="trades"] tbody tr').length >= 2`, 60000, 'the trades list');
  check('the trades show in the recent trades list (buy and sell)', /Buy/.test(await B.text('[data-test="trades"]')) && /Sell/.test(await B.text('[data-test="trades"]')));
  check('the chart draws candles', (await B.ev(`document.querySelectorAll('.pc-c').length`)) > 0);
  await B.shot('trade');

  // 4. Liquidity: add 50 tOYS + the matching tUSDC, see the position, withdraw all of it
  const pool = S.pairs.find((p) => p.label === 'tUSDC/tOYS');
  await B.open(`${BASE}/liquidity?pool=${pool.address}`);
  await B.waitFor(`!!document.querySelector('[data-test="amount-a"]') && /Your positions/.test(document.body.innerText)`, 60000, 'the liquidity page');
  const firstSym = await B.ev(`document.querySelector('[data-test="pick-a"]').innerText.trim()`);
  await B.type('[data-test="amount-a"]', firstSym === 'tOYS' ? '20' : '6');
  await B.waitFor(`Number(document.querySelector('[data-test="amount-b"]').value) > 0`, 20000, 'the matching amount');
  await B.press('[data-test="add-go"]');
  const m4 = await waitMsg('[data-test="lq-msg"]', '/^Added/', 'the deposit');
  const lp1 = await rd(pool.address, PAIR, 'balanceOf', [user.account.address]);
  check('add liquidity through the page: pool tokens received', /^Added/.test(m4) && lp1 > 0n, `${formatEther(lp1)} OYS-LP`);
  const feeLp1 = await rd(pool.address, PAIR, 'balanceOf', [S.feeTo]);
  check('the protocol fee was minted to the Treasury at that deposit (after the swaps through the pool)', feeLp1 > feeLp0, `${formatEther(feeLp1 - feeLp0)} OYS-LP`);
  await B.waitFor(`!!document.querySelector('[data-remove]')`, 30000, 'the position row');
  check('the position shows under "Your positions"', true);
  await B.shot('liquidity');
  await B.click('[data-remove]');
  await B.waitFor(`!!document.querySelector('[data-test="remove-go"]')`, 5000, 'the withdraw row');
  await B.click('[data-test="remove-go"]');
  await B.waitFor(`/Took out 100%/.test(document.body.innerText) || /failed|cancelled/i.test((document.querySelector('[data-test="lq-msg"]') || {}).innerText || '')`, 180000, 'the withdrawal');
  const lp2 = await rd(pool.address, PAIR, 'balanceOf', [user.account.address]);
  check('withdraw 100% through the page: no pool tokens left', lp2 === 0n);

  // 4b. A new pool for a token nobody has listed (how the Mainnet starts): paste its address, create the pool
  //     through the page, then swap against it; the ticket warns that the token is not listed
  {
    const ST = JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', 'SimpleToken.json'), 'utf8'));
    const tr = await ok(await user.client.deployContract({ abi: ST.abi, bytecode: ST.bytecode, args: ['Audit New Token', 'NEWT'], gas: 2_000_000n }));
    const NEWT = tr.contractAddress.toLowerCase();
    await B.open(`${BASE}/liquidity`);
    await B.waitFor(`!!document.querySelector('[data-test="pick-a"]') && /Balance/.test(document.body.innerText)`, 60000, 'the liquidity page for a new pool');
    await B.click('[data-test="pick-a"]');
    await B.waitFor(`!!document.querySelector('[data-test="token-picker"] [data-token="tOYS"]')`, 10000, 'the token list');
    await B.click('[data-test="token-picker"] [data-token="tOYS"]');
    await sleep(300);
    await B.click('[data-test="pick-b"]');
    await B.waitFor(`!!document.querySelector('[data-test="token-search"]')`, 10000, 'the token search');
    await B.type('[data-test="token-search"]', NEWT);
    await B.waitFor(`!!document.querySelector('[data-test="use-pasted"]')`, 10000, 'the offer to read the pasted token');
    check('a pasted address that is not in the list is offered with a warning to check it first', /check the address on the explorer first/i.test(await B.text('[data-test="token-picker"]')));
    await B.click('[data-test="use-pasted"]');
    await B.waitFor(`/NEWT/.test(document.querySelector('[data-test="pick-b"]').innerText)`, 20000, 'the pasted token in the form');
    await B.type('[data-test="amount-a"]', '40');
    await B.type('[data-test="amount-b"]', '4000');
    try {
      await B.waitFor(`/Create the pool and add/.test(document.querySelector('[data-test="add-go"]').innerText)`, 15000, 'the new-pool button');
    } catch (e) {
      console.log('   new pool form:', await B.ev(`JSON.stringify({ go: document.querySelector('[data-test="add-go"]').innerText, a: document.querySelector('[data-test="pick-a"]').innerText, b: document.querySelector('[data-test="pick-b"]').innerText, va: document.querySelector('[data-test="amount-a"]').value, vb: document.querySelector('[data-test="amount-b"]').value, rows: [...document.querySelectorAll('.lq-row')].map((x) => x.innerText) })`));
      throw e;
    }
    check('the page says this is a new pool and that the two amounts set its starting price', /New pool\./.test(await B.text('.lq-new')) && /1 tOYS = 100 NEWT/.test(await B.text('.lq-new')), (await B.text('.lq-new')).slice(0, 120));
    await B.press('[data-test="add-go"]');
    const mN = await waitMsg('[data-test="lq-msg"]', '/^Added/', 'the new pool');
    const newPair = await rd(S.factory, parseAbi(['function getPair(address, address) view returns (address)']), 'getPair', [NEWT, S.woys]);
    const lpN = /^0x0{40}$/.test(newPair) ? 0n : await rd(newPair, PAIR, 'balanceOf', [user.account.address]);
    check('a new pool is created through the page (approve, then one transaction)', /^Added/.test(mN) && lpN > 0n, newPair);
    await B.open(`${BASE}/swap?from=tOYS&to=${NEWT}`);
    await B.waitFor(`!!document.querySelector('[data-test="amount-in"]') && /NEWT/.test((document.querySelector('[data-test="pick-to"]') || {}).innerText || '')`, 90000, 'the new token on the swap page');
    await B.type('[data-test="amount-in"]', '1');
    await B.waitFor(`Number(document.querySelector('[data-test="amount-out"]').value) > 0`, 20000, 'the quote against the new pool');
    check('swapping a token that is not on the OysBio list shows a warning with its address', /NEWT is not on the OysBio list/.test(await B.text('[data-test="unlisted"]')) && (await B.text('[data-test="unlisted"]')).toLowerCase().includes(NEWT.slice(0, 10)));
    const n0 = await rd(NEWT, ERC20, 'balanceOf', [user.account.address]);
    await B.press('[data-test="swap-go"]');
    const mS = await waitMsg('[data-test="swap-msg"]', '/^Done/', 'the swap against the new pool');
    check('the swap against the new pool works', /^Done/.test(mS) && (await rd(NEWT, ERC20, 'balanceOf', [user.account.address])) > n0);
    await B.shot('swap-unlisted');
    // clean up: the test takes its liquidity out again (the empty pool is left out of the lists)
    const ROUTER = parseAbi(['function removeLiquidityETH(address token, uint256 liquidity, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline) returns (uint256, uint256)']);
    const lpAll = await rd(newPair, PAIR, 'balanceOf', [user.account.address]);
    await ok(await user.client.writeContract({ address: newPair, abi: parseAbi(['function approve(address, uint256) returns (bool)']), functionName: 'approve', args: [S.router, lpAll], gas: 100_000n }));
    await ok(await user.client.writeContract({ address: S.router, abi: ROUTER, functionName: 'removeLiquidityETH', args: [NEWT, lpAll, 0n, 0n, user.account.address, BigInt(Math.floor(Date.now() / 1000) + 600)], gas: 400_000n }));
    await sleep(6000);
    const listed = await fetch(`${API_SITE}/api/swap`, { headers: { 'user-agent': UA } }).then((r) => r.json()).catch(() => null);
    const mine = listed && listed.pairs.find((p) => p.address === newPair.toLowerCase());
    check('after the test withdrew everything, its pool is marked empty (left out of the lists)', !!mine && mine.empty === true);
  }

  // 5. Market: the user makes two NFTs, lists one through the page; the buyer buys it through the page. When the server
  // names an NFT site (nft.oys.bio), the market lives there and explorer/test/nft-ui.mjs tests it.
  const nets = await fetch(`${API_SITE}/api/networks`, { headers: { 'user-agent': UA } }).then((r) => r.json()).catch(() => ({}));
  if (!nets.nftUrl) await marketSection();
  else console.log(`(the NFT market is on its own site, ${nets.nftUrl}: tested by explorer/test/nft-ui.mjs)`);
  async function marketSection() {
  const NFTA =JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', 'OysBioStudioNFT.json'), 'utf8'));
  const r = await ok(await user.client.deployContract({ abi: NFTA.abi, bytecode: NFTA.bytecode, args: ['DEX test shells', 'SHELL', 0n, user.account.address, 500n, user.account.address, '', ''], gas: 4_000_000n }));
  const coll = r.contractAddress;
  const art = (n, hue) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue} 30% 92%)"/><circle cx="32" cy="32" r="${12 + n * 4}" fill="none" stroke="hsl(${hue} 45% 32%)" stroke-width="3"/></svg>`).toString('base64')}`;
  for (let i = 1; i <= 2; i++) {
    const uri = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ name: `Shell ${i}`, description: 'Test NFT for the DEX browser test', image: art(i, 150 + i * 20) }));
    await ok(await user.client.writeContract({ address: coll, abi: NFTA.abi, functionName: 'mint', args: [user.account.address, uri], gas: 2_000_000n }));
  }
  await B.open(`${BASE}/market`);
  await B.waitFor(`!!document.querySelector('[data-test="tab-sell"]')`, 60000, 'the market page');
  await B.click('[data-test="tab-sell"]');
  const item = `${coll.toLowerCase()}:1`;
  await B.waitFor(`!!document.querySelector('[data-item="${item}"] [data-test="price"]')`, 240000, 'the NFTs in "Sell yours" (the explorer must index the mint first)');
  await B.type(`[data-item="${item}"] [data-test="price"]`, '25');
  await B.click(`[data-item="${item}"] [data-test="list"]`);
  const m5 = await waitMsg('[data-test="mk-msg"]', '/is for sale/', 'the listing');
  const [seller, price] = await rd(reg.market.address, MARKET, 'listings', [coll, 1n]);
  const apprOne = await rd(coll, parseAbi(['function getApproved(uint256) view returns (address)']), 'getApproved', [1n]);
  const apprAll = await rd(coll, parseAbi(['function isApprovedForAll(address, address) view returns (bool)']), 'isApprovedForAll', [user.account.address, reg.market.address]);
  check('the page approved only that one NFT for the market, not the whole collection', getAddress(apprOne) === getAddress(reg.market.address) && apprAll === false);
  check('list an NFT through the page (the price first, then the approval of that one NFT)', /is for sale/.test(m5) && getAddress(seller) === getAddress(user.account.address) && price === parseEther('25'));
  await B.shot('market-sell');

  current = buyer;
  await B.open(`${BASE}/market`);
  await B.waitFor(`!!document.querySelector('[data-item="${item}"] [data-test="buy"]')`, 60000, 'the listing for the buyer');
  await B.shot('market-buy');
  check('an NFT from an unverified contract carries a warning on its card', /Unverified contract/.test(await B.text(`[data-item="${item}"]`)));
  const treasury = reg.market.feeRecipient;
  const t0 = await pub.getBalance({ address: treasury });
  const s0 = await pub.getBalance({ address: user.account.address });
  await B.click(`[data-item="${item}"] [data-test="buy"]`);
  const m6 = await waitMsg('[data-test="mk-msg"]', '/You bought/', 'the purchase');
  const owner = await rd(coll, NFT721, 'ownerOf', [1n]);
  const t1 = await pub.getBalance({ address: treasury });
  const s1 = await pub.getBalance({ address: user.account.address });
  check('buy through the page: the NFT moves to the buyer', /You bought/.test(m6) && getAddress(owner) === getAddress(buyer.account.address));
  check('the price is split: 2% fee to the Treasury, 98% to the seller (creator selling: no royalty)', t1 - t0 === parseEther('0.5') && s1 - s0 === parseEther('24.5'), `fee ${formatEther(t1 - t0)}, seller ${formatEther(s1 - s0)}`);
  await B.click('[data-test="tab-activity"]');
  await B.waitFor(`/Shell|DEX test shells/.test((document.querySelector('[data-test="sales"]') || {}).innerText || '')`, 60000, 'the sale in the sales list');
  check('the sale shows under "Sales"', true);
  }

  // 6. Bridge page: on a network with a live bridge route (the testnet) the transfer form, marked as test funds only
  // (transfers themselves: explorer/test/bridge-ui.mjs); elsewhere the status that it is not open
  await B.open(`${BASE}/bridge`);
  await B.waitFor(`!!document.querySelector('[data-test="bridge-status"], [data-test="bridge-form"]')`, 60000, 'the bridge page');
  if (await B.ev(`!!document.querySelector('[data-test="bridge-form"]')`)) {
    check('bridge page shows the testnet transfer form, marked as test funds only', /Testnet bridge/.test(await B.text('[data-test="bridge-testnet"]')));
  } else {
    check('bridge page states it opens soon, through the private bridge', /Opening soon/.test(await B.text('[data-test="bridge-status"]')) && (await B.ev(`!!document.querySelector('[data-test="bridge-private"]')`)));
  }

  check('no script errors or CSP violations in the browser', B.errors.length === 0, B.errors.slice(0, 3).join(' | '));
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error('ERROR', e.message);
  results.push({ name: 'run', ok: false, note: e.message });
} finally {
  for (const c of cleanup) await c().catch(() => {});
  const out = path.join(REPO, 'contracts', 'results', 'dex-ui-testnet.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: BASE, results }, null, 2) + '\n');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} passed`);
  process.exit(failed || bad ? 1 : 0);
}
