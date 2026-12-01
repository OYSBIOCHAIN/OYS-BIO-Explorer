// The standard bridge (smart router) on the Bridge page, in headless Edge with a test wallet that signs nothing real:
// the routes of Relay, Across, deBridge and NEAR Intents come back with what arrives, the cost and the time; picking a
// route and pressing "Bridge with …" makes the page ask that router for a firm quote, check it, switch the wallet to
// the origin chain and hand the wallet exactly one transaction to the router's pinned contract (with an approval of
// exactly the amount first, for a token). The test wallet records that transaction and answers with a made-up hash, so
// nothing is sent anywhere. The private mode still works. No script errors or CSP violations.
//   node explorer/test/smart-bridge-ui.mjs                  the local build (web/dist) with the live API behind it
//   node explorer/test/smart-bridge-ui.mjs --app https://app.oys.bio   the live app
//   [--out <folder>] screenshots
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const LIVE = arg('app', '');
const OUT = arg('out', '');
const UPSTREAM = 'https://app.oys.bio';
const TEST_ACCOUNT = '0x7a3f9c21e8b04d5a6c1f2e3d4b5a69788d1e2f3a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => { results.push({ name, ok: !!ok, note }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); };
const { PINS } = await import('../web/src/lib/pins.js');
const SP = PINS[69797].xchain.standard;

// ---- the local build behind a small server: the static files, and the live API (the xchain info as the new server
// gives it). The content security policy is the one explorer/server.js sends. ----
let local = null;
let APP = LIVE.replace(/\/+$/, '');
if (!APP) {
  const DIST = path.join(HERE, '..', 'web', 'dist');
  const src = fs.readFileSync(path.join(HERE, '..', 'server.js'), 'utf8');
  const connect = (src.match(/`connect-src 'self'\$\{[^`]*\}([^`]*)`/) || [])[1];
  if (!connect) throw new Error('could not read connect-src from server.js');
  const CSP = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'${connect}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`;
  const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.ico': 'image/x-icon' };
  local = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
      if (u.pathname.startsWith('/api/')) {
        let body = '';
        for await (const c of req) body += c;
        const r = await fetch(UPSTREAM + u.pathname + u.search, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'POST' ? body : undefined });
        let t = await r.text();
        if (u.pathname === '/api/networks') t = t.split(UPSTREAM).join(`http://127.0.0.1:${local.address().port}`);
        if (u.pathname === '/api/xchain') { const j = JSON.parse(t); j.standard = j.standard || { routers: ['relay', 'across', 'debridge', 'near'] }; t = JSON.stringify(j); }
        res.writeHead(r.status, { 'content-type': 'application/json', 'content-security-policy': CSP });
        return res.end(t);
      }
      let f = path.join(DIST, decodeURIComponent(u.pathname));
      if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-security-policy': CSP });
      res.end(fs.readFileSync(f));
    } catch (e) {
      res.writeHead(502); res.end(String(e.message));
    }
  });
  await new Promise((r) => local.listen(0, '127.0.0.1', r));
  APP = `http://127.0.0.1:${local.address().port}`;
}

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const dport = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-smart-ui-'));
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
  // the routers' status pages answer 404/400 for the made-up transaction hashes of the test wallet: expected here
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/favicon/.test(d.params.entry.url || '') && !/app\.across\.to\/api\/deposit\/status|dln\.debridge\.finance\/v1\.0\/dln\/order\/.*\/status/.test(d.params.entry.url || '') && !/cloudflareinsights|beacon/i.test(d.params.entry.text || '')) errors.push(`${d.params.entry.text} ${d.params.entry.url || ''}`);
};
const cdp = (method, params = {}) => new Promise((r) => { const i = ++msgId; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
  return x.result?.result?.value;
};
const until = async (expr, ms = 25000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await ev(expr)) return true; } catch {} await sleep(300); }
  return false;
};
const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const shot = async (name) => {
  if (!OUT) return;
  fs.mkdirSync(OUT, { recursive: true });
  const h = await ev('document.documentElement.scrollHeight');
  const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: Math.min(h, 2400), scale: 1 }, captureBeyondViewport: true });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(x.result.data, 'base64'));
};
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Log.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
// the test wallet: switches chains, answers reads, and records what it is asked to send (never sends it)
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const ACCT = '${TEST_ACCOUNT}', KEY = 'test_wallet_ok';
  const ok = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  window.__sent = [];
  let chain = '0x110a5';
  let n = 0;
  const provider = { async request({ method, params }) {
    if (method === 'eth_accounts') return ok() ? [ACCT] : [];
    if (method === 'eth_requestAccounts') { localStorage.setItem(KEY, '1'); return [ACCT]; }
    if (method === 'eth_chainId') return chain;
    if (method === 'wallet_switchEthereumChain') { chain = params[0].chainId; return null; }
    if (method === 'wallet_addEthereumChain') { chain = params[0].chainId; return null; }
    if (method === 'eth_call') return '0x' + '0'.repeat(64);
    if (method === 'eth_estimateGas') return '0x30000';
    if (method === 'eth_sendTransaction') { window.__sent.push({ chain, ...params[0] }); n += 1; return '0x' + String(n).padStart(64, 'a'); }
    if (method === 'eth_getTransactionReceipt') return { status: '0x1', blockNumber: '0x1', logs: [] };
    throw Object.assign(new Error('test wallet: ' + method), { code: 4200 });
  }, on() {}, removeListener() {} };
  window.ethereum = provider;
  const detail = Object.freeze({ info: { uuid: 'test-wallet', name: 'Test Wallet', icon: '', rdns: 'test.wallet' }, provider });
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })));
  window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
})();` });

const routes = () => ev("[...document.querySelectorAll('[data-test=smart-routes] .rt-row')].map((r) => ({ id: r.dataset.test.replace('route-', ''), text: r.innerText.replace(/\\s+/g, ' '), off: r.disabled, on: r.classList.contains('on') }))");
try {
  await cdp('Page.navigate', { url: APP + '/bridge' });
  await until("!!document.querySelector('[data-test=wallet-option], [data-test=xchain-form]')");
  await ev("document.querySelector('[data-test=wallet-option]')?.click()");
  check('the Bridge page opens with two modes: Bridge (routers compared) and Private bridge', await until("!!document.querySelector('[data-test=xchain-mode-standard]') && !!document.querySelector('[data-test=xchain-mode-private]')"), APP);
  check('the standard mode is the one open', await ev("document.querySelector('[data-test=xchain-mode-standard]').classList.contains('on')"));
  // from an EVM chain the wallet comes first
  await ev("document.querySelector('[data-test=xchain-mode-private]').click()");
  await type('[data-test=xchain-from]', 'base-eth');
  await type('[data-test=xchain-to]', 'sol');
  await type('[data-test=xchain-amount]', '0.05');
  await type('[data-test=xchain-recipient]', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  await until("/≈/.test(document.querySelector('[data-test=xchain-out]')?.value || '')", 30000);
  check('not connected, from an EVM chain: the button connects the wallet first, no deposit address yet', /Connect wallet/.test(await ev("document.querySelector('[data-test=xchain-go]').innerText")) && !(await ev("!!document.querySelector('[data-test=xchain-deposit]')")));
  await ev("document.querySelector('[data-test=xchain-mode-standard]').click()");
  // connect the test wallet so the recipient fills in
  await type('[data-test=xchain-from]', 'base-eth');
  await type('[data-test=xchain-to]', 'arb-eth');
  await type('[data-test=xchain-amount]', '0.02');
  const listed = await until("document.querySelectorAll('[data-test=smart-routes] .rt-row').length >= 3 && !/comparing/.test(document.querySelector('[data-test=smart-routes] .rt-h').innerText)", 40000);
  const rs = await routes();
  check('Base ETH -> Arbitrum ETH: Relay, Across, deBridge and NEAR Intents are compared', listed && ['relay', 'across', 'debridge', 'near'].every((k) => rs.some((r) => r.id === k)), rs.map((r) => `${r.id}: ${r.text.slice(0, 70)}`).join(' | '));
  check('the route list is on screen', (await ev("document.querySelector('[data-test=smart-routes]').getBoundingClientRect().height")) > 150);
  check('each route that answered shows what arrives, the cost and the time', rs.filter((r) => !/No route/.test(r.text)).every((r) => /ETH/.test(r.text) && /Cost \$|Cost </.test(r.text) && /~\d+ (s|min)/.test(r.text)) && rs.filter((r) => !/No route/.test(r.text)).length >= 2);
  check('the best price is marked and chosen', rs.some((r) => /Best price/.test(r.text) && r.on));
  check('the receive field shows the chosen route\'s amount', /≈/.test(await ev("document.querySelector('[data-test=xchain-out]').value")));
  await shot('smart-routes');
  // connect, then the recipient defaults to the wallet
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  await until("!!document.querySelector('[data-test=xchain-to-wallet]')", 8000);
  check('after connecting, the recipient is the wallet (an EVM destination), shown as "To your wallet" with Change', /To your wallet/.test(await ev("(document.querySelector('[data-test=xchain-to-wallet]') || {}).innerText || ''")) && !!(await ev("!!document.querySelector('[data-test=xchain-to-change]')")));
  check('no refund field to fill: refunds go back to the wallet', !(await ev("!!document.querySelector('[data-test=xchain-refund]')")));
  // pick Relay explicitly when it answered, else the first usable route
  const usable = (await routes()).filter((r) => !r.off && r.id !== 'near');
  const pick = usable.find((r) => r.id === 'relay') || usable[0];
  if (pick) await ev(`document.querySelector('[data-test=route-${pick.id}]').click()`);
  const label = await ev("document.querySelector('[data-test=xchain-go]').innerText");
  check(`the button names the chosen router (${pick && pick.id})`, !!pick && /^Bridge with /.test(label), label);
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  const sentOk = await until('window.__sent.length >= 1', 40000);
  const sent = await ev('window.__sent');
  const tx = sent[sent.length - 1] || {};
  const pinned = pick && pick.id === 'relay' ? SP.relay.contracts : pick && pick.id === 'across' ? SP.across.contracts[8453] : SP.debridge.contracts;
  check('the wallet is asked for one transaction on Base, to the router\'s pinned contract, for the amount', sentOk && tx.chain === '0x2105' && pinned.includes(String(tx.to).toLowerCase()) && BigInt(tx.value || 0) >= 20000000000000000n, `${tx.chain} ${tx.to} ${tx.value} | ${await ev("(document.querySelector('[data-test=xchain-msg]') || {}).innerText || ''")}`);
  check('the transfer is listed with its router and a link to follow it', await until("!!document.querySelector('[data-test=smart-job]') && /Follow on/.test(document.querySelector('[data-test=smart-job]').innerText)", 10000), await ev("(document.querySelector('[data-test=smart-job]') || {}).innerText || ''"));
  await shot('smart-sent');
  // a token: Base USDC -> Ethereum USDT, approval of exactly the amount first
  await type('[data-test=xchain-from]', 'base-usdc');
  await type('[data-test=xchain-to]', 'eth-usdt');
  await type('[data-test=xchain-amount]', '25');
  await until("[...document.querySelectorAll('[data-test=smart-routes] .rt-row')].some((r) => !r.disabled && r.dataset.test !== 'route-near') && !/comparing/.test(document.querySelector('[data-test=smart-routes] .rt-h').innerText)", 40000);
  const u2 = (await routes()).filter((r) => !r.off && r.id !== 'near');
  const p2 = u2.find((r) => r.id === 'across') || u2[0];
  if (p2) await ev(`document.querySelector('[data-test=route-${p2.id}]').click()`);
  const before = (await ev('window.__sent')).length;
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  await until(`window.__sent.length >= ${before + 2}`, 40000);
  const s2 = (await ev('window.__sent')).slice(before);
  const approve = s2[0] || {};
  const spender = approve.data ? '0x' + approve.data.slice(34, 74) : '';
  const amt = approve.data ? BigInt('0x' + approve.data.slice(74)) : 0n;
  check(`a token goes with an approval of exactly the amount to the router's contract first (${p2 && p2.id})`, s2.length >= 2 && /^0x095ea7b3/.test(approve.data || '') && String(approve.to).toLowerCase() === '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' && amt === 25000000n && String(s2[1].to).toLowerCase() === spender.toLowerCase(), `${approve.to} spender ${spender} amount ${amt} then ${s2[1] && s2[1].to}`);
  // NEAR Intents in the standard mode: one press, the wallet pays the checked deposit address
  await type('[data-test=xchain-from]', 'base-eth');
  await type('[data-test=xchain-to]', 'arb-eth');
  await type('[data-test=xchain-amount]', '0.03');
  await until("!!document.querySelector('[data-test=route-near]') && !/comparing/.test(document.querySelector('[data-test=smart-routes] .rt-h').innerText)", 40000);
  const nearRow = (await routes()).find((r) => r.id === 'near' && !r.off);
  if (nearRow) {
    await ev("document.querySelector('[data-test=route-near]').click()");
    const nb = (await ev('window.__sent')).length;
    check('with NEAR Intents chosen the button bridges in one press', /^Bridge with NEAR Intents/.test(await ev("document.querySelector('[data-test=xchain-go]').innerText")));
    await ev("document.querySelector('[data-test=xchain-go]').click()");
    await until(`window.__sent.length > ${nb}`, 40000);
    const ntx = (await ev('window.__sent'))[nb] || {};
    const dep = await ev('JSON.parse(localStorage.getItem("oys_xchain_jobs"))[0].depositAddress');
    check('the wallet pays the deposit address NEAR Intents signed, on Base, the exact amount', ntx.chain === '0x2105' && String(ntx.to).toLowerCase() === dep.toLowerCase() && BigInt(ntx.value || 0) === 30000000000000000n, `${ntx.to} ${ntx.value} / ${dep}`);
    check('the transfer shows it was paid from the wallet', await until("!!document.querySelector('[data-test=xchain-paid]')", 8000));
  } else check('NEAR Intents answered for Base ETH -> Arbitrum ETH', false, 'no usable NEAR route right now');
  // the private mode: one press from the wallet too; the recipient is typed (a new address is the point of it)
  await ev("document.querySelector('[data-test=xchain-mode-private]').click()");
  await type('[data-test=xchain-from]', 'base-eth');
  await type('[data-test=xchain-to]', 'sol');
  await type('[data-test=xchain-amount]', '0.05');
  check('the private mode still gives its own estimate (NEAR Intents, confidential)', await until("/≈/.test(document.querySelector('[data-test=xchain-out]')?.value || '') && /in all/.test(document.body.innerText) && !document.querySelector('[data-test=smart-routes]')", 30000));
  await type('[data-test=xchain-recipient]', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  await until("!document.querySelector('[data-test=xchain-go]').disabled", 8000);
  check('the private button bridges in one press, with no refund field (the wallet gets any refund)', /^Bridge privately to Solana/.test(await ev("document.querySelector('[data-test=xchain-go]').innerText")) && !(await ev("!!document.querySelector('[data-test=xchain-refund]')")), await ev("document.querySelector('[data-test=xchain-go]').innerText"));
  const pb = (await ev('window.__sent')).length;
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  await until(`window.__sent.length > ${pb}`, 40000);
  const ptx = (await ev('window.__sent'))[pb] || {};
  const pdep = await ev('JSON.parse(localStorage.getItem("oys_xchain_jobs"))[0].depositAddress');
  check('privately: the wallet pays the checked deposit address on Base', ptx.chain === '0x2105' && String(ptx.to).toLowerCase() === pdep.toLowerCase() && BigInt(ptx.value || 0) === 50000000000000000n, `${ptx.to} ${ptx.value} / ${pdep}`);
  check('once the wallet paid, the transfer says so instead of asking for a payment', await until("!!document.querySelector('[data-test=xchain-paid]')", 8000));
  await shot('private-mode');
  // from Solana: no wallet transaction, the deposit address and its QR code to pay from a Solana wallet or exchange
  await type('[data-test=xchain-from]', 'sol');
  await type('[data-test=xchain-to]', 'base-eth');
  await type('[data-test=xchain-amount]', '0.5');
  await until("/≈/.test(document.querySelector('[data-test=xchain-out]')?.value || '')", 30000);
  check('from Solana the page asks for a refund address on Solana', await until("!!document.querySelector('[data-test=xchain-refund]')", 5000));
  await type('[data-test=xchain-recipient]', '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e');
  await type('[data-test=xchain-refund]', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
  await until("!document.querySelector('[data-test=xchain-go]').disabled", 8000);
  const sb = (await ev('window.__sent')).length;
  const before2 = await ev("document.querySelectorAll('[data-test=xchain-job]').length");
  await ev("document.querySelector('[data-test=xchain-go]').click()");
  await until(`document.querySelectorAll('[data-test=xchain-job]').length > ${before2}`, 40000);
  await sleep(1500);
  check('from Solana: a Solana deposit address with a QR code, and no wallet transaction', /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(await ev("(document.querySelector('[data-test=xchain-deposit]') || {}).innerText || ''")) && (await ev('window.__sent')).length === sb && await ev("!!document.querySelector('[data-test=xchain-job] .xc-qr svg')"));
  await shot('solana-deposit');
  check('no script errors or CSP violations', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('run', false, e.message);
} finally {
  ws.close();
  b.kill();
  if (local) local.close();
  await sleep(600);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
