// The app host (APP_URL, app.oys.bio) in a real browser (Edge headless): the app home with its ten apps,
// the other tools and their live status, the connect-to-enter gate (a test wallet is injected: an EIP-1193
// provider announced over EIP-6963 that only shares an address and holds no key), app pages served on the
// app host, explorer pages sent back to the explorer host (server redirects and in-page navigation), the
// explorer's links landing on the app host, disconnecting, and with --testnet the testnet tools under
// /testnet/ that read the testnet explorer's API from the browser (CORS). No console errors or CSP violations.
//   Local:      node test/app-host-ui.mjs --app http://app.test:4999 --explorer http://explorer.test:4999 --map 127.0.0.1
//   Production: node test/app-host-ui.mjs --app https://app.oys.bio --explorer https://explorer.oys.bio [--programs] [--testnet]
//               [--dex https://dex.oys.bio]   the exchange on its own site (redirects, its header, open without a wallet)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const APP = arg('app', 'https://app.oys.bio').replace(/\/+$/, '');
const EXP = arg('explorer', 'https://explorer.oys.bio').replace(/\/+$/, '');
const MAP = arg('map', '');
const OUT = arg('out', '');
const TEXP = arg('testnet-explorer', 'https://explorer-testnet.oys.bio').replace(/\/+$/, '');
// --dex https://dex.oys.bio: the exchange on its own site (Trade, Swap, Bridge, Liquidity); '' when the server has none
const DEX = arg('dex', '').replace(/\/+$/, '');
const TEST_ACCOUNT = '0x7a3f9c21e8b04d5a6c1f2e3d4b5a69788d1e2f3a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const dport = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-app-host-'));
const flags = ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`];
if (MAP) flags.push(`--host-resolver-rules=MAP ${new URL(APP).hostname} ${MAP}, MAP ${new URL(EXP).hostname} ${MAP}`);
const b = spawn(edge, [...flags, 'about:blank'], { stdio: 'ignore' });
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
  // The Cloudflare Web Analytics beacon is injected by Cloudflare and blocked by the CSP: not the page's own.
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/favicon/.test(d.params.entry.url || '') && !/cloudflareinsights|beacon/i.test(d.params.entry.text || '')) errors.push(d.params.entry.text);
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value || a.description).join(' '));
};
const cdp = (method, params = {}) => new Promise((r) => { const i = ++msgId; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
  return x.result?.result?.value;
};
const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await ev(expr)) return true; } catch {} await sleep(250); }
  return false;
};
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(600); };
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Log.enable');
// The test wallet: shares one address after "connect" and answers the chain of the page it is on.
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const ACCT = '${TEST_ACCOUNT}', KEY = 'test_wallet_ok';
  const ok = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const chain = () => (location.pathname.startsWith('/testnet') ? '0x110a6' : '0x110a5');
  const provider = { async request({ method }) {
    if (method === 'eth_accounts') return ok() ? [ACCT] : [];
    if (method === 'eth_requestAccounts') { localStorage.setItem(KEY, '1'); return [ACCT]; }
    if (method === 'eth_chainId') return chain();
    if (method === 'wallet_revokePermissions') { localStorage.removeItem(KEY); return null; }
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
    throw Object.assign(new Error('test wallet: ' + method), { code: 4200 });
  }, on() {}, removeListener() {} };
  window.ethereum = provider;
  const detail = Object.freeze({ info: { uuid: 'test-wallet', name: 'Test Wallet', icon: '', rdns: 'test.wallet' }, provider });
  window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail })));
  window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
})();` });
const menuText = "[...document.querySelectorAll('nav.menu > a, nav.menu .tools-btn')].map(a => a.textContent.trim()).join('|')";
const popText = "[...document.querySelectorAll('.tools-pop a b')].map(b => b.textContent.trim()).join('|')";
const statusText = "['earn','mining','staking'].map(k => document.querySelector('[data-test=app-' + k + '] [data-test=status]')?.textContent).join(' / ')";
const routerPush = (to) => ev(`(() => { const r = document.querySelector('#app').__vue_app__.config.globalProperties.$router; r.push(${JSON.stringify(to)}); })()`);

try {
  await go(APP + '/');
  check('app home loads on the app host with ten apps (five DeFi, five more), the other tools and the Studio section', await until("document.querySelectorAll('[data-test^=app-]').length === 10 && ['trade','swap','liquidity','market','bridge'].every((k) => !!document.querySelector('[data-test=app-' + k + ']')) && !!document.querySelector('[data-test=tool-supply]') && !!document.querySelector('[data-test=studio-open]') && document.querySelectorAll('[data-test^=studio-]').length >= 5"), APP);
  check('a first visit offers the tour', await until("!!document.querySelector('[data-test=tour-offer]')", 8000));
  await ev("document.querySelector('[data-test=tour-offer-close]')?.click()");
  check('title and brand say OysBio App', await until("document.title.startsWith('OysBio') && document.title.includes('App') && document.querySelector('.brand-label').textContent.trim() === 'App'"), await ev('document.title'));
  check('before connecting: no app menu, a Connect wallet button and the connect panel, no explorer search band', await until("!document.querySelector('nav.menu') && !!document.querySelector('[data-test=nav-connect]') && !!document.querySelector('[data-test=gate] [data-test=wallet-option]') && !document.querySelector('.band-search')"));
  check('live status filled for Stake & earn, mining, validator staking', await until("['earn','mining','staking'].every(k => { const s = document.querySelector('[data-test=app-' + k + '] [data-test=status]'); return s && !/Checking/.test(s.textContent); })"), await ev(statusText));
  await go(APP + '/mining');
  check('an app page without a wallet goes to the door and says which app', await until(`location.href === ${JSON.stringify(APP + '/?next=/mining')} && /Connect to open Mining/.test(document.querySelector('[data-test=gate]')?.textContent || '')`), await ev('location.href'));
  await ev("document.querySelector('[data-test=wallet-option]').click()");
  check('connecting opens the app the visitor asked for', await until(`location.href === ${JSON.stringify(APP + '/mining')} && document.title.startsWith('Mining')`), await ev('location.href'));
  // the NFT market is "NFT", a link to its own site, when the server has one (NFT_URL), else the old Market page
  check('after connecting: the header lists the DeFi apps, More and the explorer', await until(`/^Trade\\|Swap\\|Bridge\\|(NFT|Market)\\|Liquidity\\|More\\|Explorer$/.test(${menuText}) && (!document.querySelector('[data-test=nav-nft]') || /^https?:\\/\\/nft[.]/.test(document.querySelector('[data-test=nav-nft]').href)) &&[...document.querySelectorAll('nav.menu > a')].pop().href.startsWith(${JSON.stringify(EXP)})`), await ev(menuText));
  await ev("document.querySelector('[data-test=tools-btn]').click()");
  check('More holds Portfolio, Token approvals, Create, staking, mining, multisig, Multi-Send and Supply & unlocks', await until(`${popText} === 'Portfolio|Token approvals|Create|Stake & earn|Mining|Validator staking|Multisig|Multi-Send|Supply & unlocks'`), await ev(popText));
  await go(APP + '/');
  check('connected home shows the account', await until("(document.querySelector('[data-test=gate-account]')?.textContent || '').startsWith('0x7a3f')"));
  await ev("document.querySelector('[data-test=app-staking]').click()");
  check('an app card opens the app page on the app host', await until(`location.href === ${JSON.stringify(APP + '/staking')} && document.title.startsWith('Validator staking')`), await ev('location.href'));
  await go(APP + '/portfolio');
  check('Portfolio reads OysBio Chain and the six other chains and shows the total in the chosen currency (2 December 2026)', await until("!!document.querySelector('[data-test=pf-total]') && document.querySelectorAll('[data-chain]').length === 7 && !!document.querySelector('[data-test=pf-currency]')", 30000), await ev("document.querySelector('.pg-wrap')?.textContent.slice(0, 200)"));
  await ev("(() => { const s = document.querySelector('[data-test=pf-currency]'); s.value = 'idr'; s.dispatchEvent(new Event('change')); })()");
  check('Portfolio switches the currency to rupiah', await until("/^Rp /.test(document.querySelector('[data-test=pf-total]')?.textContent || '')"), await ev("document.querySelector('[data-test=pf-total]')?.textContent"));
  await ev("localStorage.removeItem('oys-fiat')");
  await go(APP + '/private');
  check('Private on the mainnet app says it runs on the testnet for now and links there', await until("!!document.querySelector('[data-test=pr-closed]') && /\\/testnet\\/private$/.test(document.querySelector('[data-test=pr-closed] a')?.href || '')"), await ev('location.href'));
  await go(APP + '/block/0');
  check('an explorer page asked on the app host is sent to the explorer host (server redirect)', await until(`location.href === ${JSON.stringify(EXP + '/block/0')}`), await ev('location.href'));
  await go(EXP + '/multisig');
  check('the multisig page asked on the explorer host lands on the app host', await until(`location.href === ${JSON.stringify(APP + '/multisig')}`), await ev('location.href'));
  await go(EXP + '/supply');
  check('Supply & unlocks moved to the app host too', await until(`location.href === ${JSON.stringify(APP + '/supply')} && document.title.startsWith('Supply')`), await ev('location.href'));
  await go(EXP + '/');
  await until("document.querySelector('[data-test=tools-app]')");
  // the explorer header in groups (2 Dec 2026): Explorer and Tokens lists, Stats, Tools, Developers, a search panel
  check('the explorer header groups its menu: Explorer, Tokens, Stats, Tools, Developers', await ev(`[...document.querySelectorAll('nav.menu > .dd > .dd-btn, nav.menu > a, nav.menu .tools-btn')].map((a) => a.textContent.trim()).join('|')`) === 'Explorer|Tokens|Stats|Tools|Developers', await ev(`[...document.querySelectorAll('nav.menu > .dd > .dd-btn, nav.menu > a, nav.menu .tools-btn')].map((a) => a.textContent.trim()).join('|')`));
  check('the Explorer list holds the chain pages, supply, network status and governance', await ev(`[...document.querySelectorAll('.dd-pop')][0] && [...[...document.querySelectorAll('.dd-pop')][0].querySelectorAll('a')].map((a) => a.textContent.trim()).join('|')`) === 'Overview|Blocks|Transactions|Pending transactions|Accounts|Validators|Verified contracts|Supply & unlocks|Network status|Governance');
  await ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))");
  check('Ctrl K opens the search panel with its field focused, Escape closes it', await until("!!document.querySelector('[data-test=search-panel]') && document.activeElement && document.activeElement.id === 'nav-q'", 4000) && await ev("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), new Promise((r) => setTimeout(() => r(!document.querySelector('[data-test=search-panel]')), 300))"));
  check('the explorer Tools menu offers verify and Token approvals, and links to the app (and the DEX when it has its own site)', await ev(`/^(OysBio DEX ↗\\|)?OysBio App ↗\\|Verify contract\\|Token approvals$/.test(${popText}) && document.querySelector('[data-test=tools-app]').href === ${JSON.stringify(APP + '/')} && (!DEXSITE || document.querySelector('[data-test=tools-dex]')?.href === DEXSITE + '/swap')`.replace(/DEXSITE/g, JSON.stringify(DEX))), await ev(popText));
  // Token approvals (2 Dec 2026): opens without a wallet on the app host, checks any address, revokes only for its owner
  await go(APP + '/revoke?address=0x000000000000000000000000000000000000dEaD');
  check('Token approvals opens without a wallet and checks any address', await until("!!document.querySelector('[data-test=rv-stats]') && /^\\d+$/.test(document.querySelector('[data-test=rv-active]')?.textContent || '')", 20000), await ev("(document.querySelector('main') || document.body).innerText.slice(0, 160)"));
  await go(EXP + '/');
  await until("document.querySelector('[data-test=tools-app]')");
  await routerPush('/earn');
  check('in-page navigation from the explorer to Stake & earn goes to the app host', await until(`location.href === ${JSON.stringify(APP + '/earn')}`), await ev('location.href'));
  await go(APP + '/staking');
  await until("document.querySelector('nav.menu a')");
  await routerPush('/validators');
  check('in-page navigation from the app host to an explorer page goes to the explorer host', await until(`location.href === ${JSON.stringify(EXP + '/validators')}`), await ev('location.href'));
  await go(APP + '/earn');
  await until("document.querySelector('[data-test=nav-account]')");
  await ev("document.querySelector('[data-test=nav-account]').click()");
  await until("document.querySelector('[data-test=nav-disconnect]')");
  await ev("document.querySelector('[data-test=nav-disconnect]').click()");
  check('Disconnect leaves the app for the door', await until("location.pathname === '/' && !!document.querySelector('[data-test=nav-connect]') && !document.querySelector('nav.menu')"), await ev('location.href'));
  await go(APP + '/');
  await sleep(2500);
  check('after a reload it stays disconnected', await ev("!!document.querySelector('[data-test=nav-connect]') && !document.querySelector('[data-test=gate-account]')"));
  // The guide, the team page and the tour are open without a wallet.
  await ev("document.querySelector('[data-test=help]').click()");
  check('the ? button starts the tour of the home page', await until("!!document.querySelector('[data-test=tour]') && /Welcome/.test(document.querySelector('[data-test=tour]').textContent)"));
  for (let i = 0; i < 7 && (await ev("!!document.querySelector('[data-test=tour-next]')")); i++) {
    await ev("document.querySelector('[data-test=tour-next]').click()");
    await sleep(700);
  }
  check('the tour walks through to the end and closes', await until("!document.querySelector('[data-test=tour]') && localStorage.getItem('oys_tour_seen') === '1'"));
  await go(APP + '/docs/nft-json');
  check('the docs open without a wallet and explain JSON sets and the 115 folder drop', await until(`location.href === ${JSON.stringify(APP + '/docs/nft-json')} && /A folder of 115/.test(document.querySelector('[data-test=docs-article]')?.textContent || '') && document.querySelectorAll('.ad-nav a').length >= 12`), await ev('location.href'));
  await go(APP + '/team');
  check('the team page opens without a wallet', await until(`location.href === ${JSON.stringify(APP + '/team')} && (!!document.querySelector('[data-test=team-empty]') || !!document.querySelector('[data-test=team-member]'))`), await ev('location.href'));
  if (process.argv.includes('--testnet')) {
    // Testnet tools on the app host under /testnet/, reading the testnet explorer's API (another origin).
    await go(APP + '/testnet/');
    check('testnet on the app host: test-coin notice, the faucet, Private and private transactions listed', await until("/Testnet/.test(document.querySelector('.ah-kick')?.textContent || '') && !!document.querySelector('[data-test=tool-faucet]') && !!document.querySelector('[data-test=tool-private]') && !!document.querySelector('[data-test=tool-privacy]')"));
    check('testnet statuses come from the testnet API', await until("['earn','mining','staking'].every(k => { const s = document.querySelector('[data-test=app-' + k + '] [data-test=status]'); return s && !/Checking|unavailable/.test(s.textContent); })"), await ev(statusText));
    await go(TEXP + '/faucet');
    check('the testnet explorer sends its faucet to the app host', await until(`location.href === ${JSON.stringify(APP + '/testnet/?next=/faucet')}`), await ev('location.href'));
    await until("document.querySelector('[data-test=wallet-option]')");
    await ev("document.querySelector('[data-test=wallet-option]').click()");
    check('connecting on the testnet opens the faucet', await until(`location.href === ${JSON.stringify(APP + '/testnet/faucet')} && document.title.startsWith('Faucet')`), await ev('location.href'));
    const before = errors.length;
    const post = await ev(`fetch(${JSON.stringify(TEXP + '/api/faucet')}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(async (r) => r.status + ' ' + (await r.text()).slice(0, 80), (e) => 'blocked: ' + e.message)`);
    check('a POST from the app host to the testnet API is allowed (CORS) and its error is readable', /^4\d\d /.test(post), post);
    await sleep(500);
    errors.splice(before); // the browser logs the deliberate 400 of that request
    await go(TEXP + '/private');
    check('the testnet explorer sends Private to the app host, where it opens with the connected wallet', await until(`location.href === ${JSON.stringify(APP + '/testnet/private')} && !!document.querySelector('[data-test=pr-form]') && /Unlock private balance/.test(document.querySelector('[data-test=pr-go]')?.textContent || '')`), await ev('location.href'));
    await go(APP + '/testnet/block/1');
    check('a testnet explorer page asked on the app host goes to the testnet explorer', await until(`location.href === ${JSON.stringify(TEXP + '/block/1')}`), await ev('location.href'));
  }
  if (DEX) {
    // The exchange on its own site: Trade, Swap, Bridge and Liquidity open there before a wallet is connected.
    await go(APP + '/swap');
    check('Swap asked on the app host goes to the DEX site (server redirect)', await until(`location.href === ${JSON.stringify(DEX + '/swap')}`), await ev('location.href'));
    await go(EXP + '/liquidity');
    check('Liquidity asked on the explorer goes to the DEX site', await until(`location.href === ${JSON.stringify(DEX + '/liquidity')}`), await ev('location.href'));
    await go(APP + '/staking');
    await until("document.querySelector('nav.menu a')");
    check('the app header links Trade, Swap, Bridge and Liquidity to the DEX site', await until(`['trade','swap','bridge','liquidity'].every((k) => document.querySelector('[data-test=nav-dex-' + k + ']')?.href === ${JSON.stringify(DEX)} + '/' + k)`), await ev("[...document.querySelectorAll('[data-test^=nav-dex-]')].map((a) => a.href).join(' ')"));
    await routerPush('/trade');
    check('in-page navigation from the app host to Trade goes to the DEX site', await until(`location.href === ${JSON.stringify(DEX + '/trade')}`), await ev('location.href'));
    await go(DEX + '/');
    check('the DEX home is Swap: title and brand say OysBio DEX', await until(`location.href === ${JSON.stringify(DEX + '/swap')} && document.title.startsWith('Swap') && document.title.includes('OysBio DEX') && document.querySelector('.brand-label').textContent.trim() === 'DEX'`), await ev('document.title'));
    check('the DEX header: Trade, Swap, Bridge, NFT, Liquidity, the app and the explorer', await until(`/^Trade\\|Swap\\|Bridge\\|(NFT|Market)\\|Liquidity\\|App\\|Explorer$/.test(${menuText}) && document.querySelector('[data-test=nav-app]').href === ${JSON.stringify(APP + '/')}`), await ev(menuText));
    check('the swap form is open before a wallet is connected, with Connect wallet in the header', await until("!!document.querySelector('[data-test=amount-in]') && !!document.querySelector('[data-test=nav-connect]')", 30000), await ev("document.body.innerText.slice(0, 200)"));
    await ev("document.querySelector('[data-test=nav-connect]').click()");
    await sleep(500);
    await ev("document.querySelector('[data-test=nav-pick] button')?.click()");
    check('Connect wallet on the DEX connects in place', await until(`(document.querySelector('[data-test=nav-account]')?.title || '').toLowerCase() === ${JSON.stringify(TEST_ACCOUNT)} && location.href === ${JSON.stringify(DEX + '/swap')}`), await ev('location.href'));
    await go(DEX + '/bridge');
    check('the Bridge page opens on the DEX with the bridge between chains', await until("!!document.querySelector('[data-test=xchain-form], [data-test=xchain]')", 30000), await ev('location.href'));
    await routerPush('/multisig');
    check('an app page asked on the DEX goes to the app host', await until(`location.href === ${JSON.stringify(APP + '/multisig')}`), await ev('location.href'));
    await go(DEX + '/blocks');
    check('an explorer page asked on the DEX goes to the explorer (server redirect)', await until(`location.href === ${JSON.stringify(EXP + '/blocks')}`), await ev('location.href'));
    if (process.argv.includes('--testnet')) {
      await go(TEXP + '/swap');
      check('the testnet explorer sends Swap to the DEX site under /testnet/', await until(`location.href === ${JSON.stringify(DEX + '/testnet/swap')} && document.title.includes('Testnet')`), await ev('location.href'));
      check('the testnet swap form reads the testnet API (pools listed)', await until("!!document.querySelector('[data-test=amount-in]') && document.querySelectorAll('[data-pool]').length > 0", 30000), await ev("document.querySelectorAll('[data-pool]').length"));
      const before = errors.length;
      const post = await ev(`fetch(${JSON.stringify(TEXP + '/api/call')}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: '0x0000000000000000000000000000000000000000', data: '0x' }) }).then(async (r) => r.status + ' ' + (await r.text()).slice(0, 60), (e) => 'blocked: ' + e.message)`);
      check('a POST from the DEX site to the testnet API is allowed (CORS)', /^[2-4]\d\d /.test(post), post);
      await sleep(500);
      errors.splice(before);
    }
  }
  if (process.argv.includes('--programs')) {
    // Mainnet programs deployed closed: the pages say when they open instead of offering a stake.
    await go(APP + '/');
    await until("document.querySelector('[data-test=wallet-option], [data-test=gate-account]')");
    await ev("document.querySelector('[data-test=wallet-option]')?.click()");
    await until("document.querySelector('[data-test=gate-account]')");
    check('app home: Stake & earn opens at Network Launch, mining starts on its date', await until("/Opens at Network Launch/.test(document.querySelector('[data-test=app-earn] [data-test=status]')?.textContent || '') && /Starts \\d/.test(document.querySelector('[data-test=app-mining] [data-test=status]')?.textContent || '')"), await ev(statusText));
    await go(APP + '/earn');
    check('Stake & earn page: five plans and "Not open yet", no stake button that works', await until("/Not open yet/.test(document.body.innerText) && /12%/.test(document.body.innerText) && (!document.querySelector('[data-test=stake]') || document.querySelector('[data-test=stake]').disabled === true)"), (await ev("(document.querySelector('.ea-note.warn') || {}).textContent || ''")).slice(0, 120));
    await go(APP + '/mining');
    check('mining page: starts at Network Launch with its block and 3,600 a day', await until("!!document.querySelector('[data-test=not-started]') && /3,600/.test(document.body.innerText)"), (await ev("(document.querySelector('[data-test=not-started] p') || {}).textContent || ''")).slice(0, 140));
    await go(APP + '/staking');
    check('validator staking page: terms 15, 17, 20 percent shown', await until("/20%/.test(document.body.innerText) && /15/.test(document.body.innerText) && !/Something went wrong|TypeError/.test(document.body.innerText)"));
  }
  check('no console errors or CSP violations', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('run', false, e.message);
} finally {
  ws.close();
  b.kill();
  await sleep(800);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length}`);
if (OUT) fs.writeFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', OUT), JSON.stringify({ date: new Date().toISOString(), app: APP, explorer: EXP, passed, total: results.length, results }, null, 2) + '\n');
process.exit(passed === results.length ? 0 : 1);
