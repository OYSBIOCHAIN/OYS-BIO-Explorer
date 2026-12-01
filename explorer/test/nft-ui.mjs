// The NFT market site (nft.oys.bio) in a real browser against the testnet. A fresh seller makes a collection with
// traits and a creator royalty, lists an NFT from its page, sees it on the collection page (filters, traits, rarity,
// search), the home page and the rankings; a fresh buyer buys it through the checkout; the price is split as the
// contract says (market fee, royalty, seller); provenance, activity and accounts show it; a second listing is
// cancelled. Every transaction is signed by fresh test keys and sent to the chain, and each result is checked on the
// chain, not only on the page. Results: contracts/results/nft-ui-testnet.json.
//
//   local:  node explorer/test/nft-ui.mjs --base http://nft.localhost:4600 --api http://127.0.0.1:4600/api --rpc http://127.0.0.1:19545
//           (explorer with NFT_URL=http://nft.localhost:4600 EXPLORER_URL=http://explorer.localhost:4600 APP_URL=http://app.localhost:4600)
//   live:   node explorer/test/nft-ui.mjs --base https://nft.oys.bio/testnet --api https://explorer-testnet.oys.bio/api --rpc http://127.0.0.1:19545
//   [--shots <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, formatEther, getAddress, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i < 0 ? d : argv[i + 1];
};
const BASE = String(opt('base', 'http://nft.localhost:4600')).replace(/\/$/, '');
const API = String(opt('api', 'http://127.0.0.1:4600/api')).replace(/\/$/, '');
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
const MARKET = parseAbi(['function listings(address, uint256) view returns (address seller, uint128 price, uint64 expires)']);
const NFT721 = parseAbi(['function ownerOf(uint256) view returns (address)', 'function getApproved(uint256) view returns (address)', 'function isApprovedForAll(address, address) view returns (bool)']);

async function browser(pub, chainId, getAccount) {
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
  const dport = 9500 + Math.floor(Math.random() * 300);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-nft-e2e-'));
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
    open: async (url) => {
      await cdp('Page.navigate', { url });
      await sleep(400);
    },
    async waitFor(fnText, ms, label) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(fnText).catch(() => false)) return true;
        await sleep(500);
      }
      throw new Error(`timeout waiting for ${label}: ${(await body().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400)}`);
    },
    click: (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`),
    type: (sel, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    text: (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).innerText || ''`),
    count: (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`),
    async shot(name, width = 1440, height = 1000) {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
      await sleep(1200);
      const h = await ev('document.documentElement.scrollHeight');
      const x = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: Math.min(h, 6000), scale: 1 }, captureBeyondViewport: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(x.result.data, 'base64'));
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    },
  };
  return B;
}

async function main() {
  const net = N.network('testnet', opt('rpc'));
  const reg = N.readRegistry(net);
  if (!reg.market) throw new Error('the NFT market is not deployed on the testnet');
  const MKT = reg.market.address;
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
  const seller = mk();
  const buyer = mk();
  const creator = privateKeyToAccount(generatePrivateKey()).address;
  await ok(await funder.sendTransaction({ to: seller.account.address, value: parseEther('200') }));
  await ok(await funder.sendTransaction({ to: buyer.account.address, value: parseEther('100') }));

  // the seller makes a collection: three NFTs with traits, a 5% royalty to a separate creator address
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const NAME = `Gallery test ${tag}`;
  const art = (hue, r) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue} 34% 88%)"/><circle cx="32" cy="32" r="${r}" fill="hsl(${hue} 45% 32%)"/><circle cx="32" cy="32" r="${r / 3}" fill="hsl(${hue} 30% 94%)"/></svg>`).toString('base64')}`;
  const colUri = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ name: NAME, description: `A test collection of the NFT market site browser test (${tag}).`, image: art(160, 20) }));
  const NFTA = JSON.parse(fs.readFileSync(path.join(REPO, 'contracts', 'artifacts', 'OysBioStudioNFT.json'), 'utf8'));
  const r0 = await ok(await seller.client.deployContract({ abi: NFTA.abi, bytecode: NFTA.bytecode, args: [NAME, `GT${tag}`, 0n, creator, 500n, seller.account.address, '', colUri], gas: 4_000_000n }));
  const coll = r0.contractAddress.toLowerCase();
  const ITEMS = [['Teal', 'Ring', 170, 22], ['Lime', 'Dot', 85, 12], ['Teal', 'Ring', 175, 24]];
  for (let i = 0; i < ITEMS.length; i++) {
    const [color, shape, hue, rad] = ITEMS[i];
    const uri = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ name: `Gallery ${tag} #${i + 1}`, description: 'Test NFT for the NFT market site', image: art(hue, rad), attributes: [{ trait_type: 'Color', value: color }, { trait_type: 'Shape', value: shape }] }));
    await ok(await seller.client.writeContract({ address: coll, abi: NFTA.abi, functionName: 'mint', args: [seller.account.address, uri], gas: 2_000_000n }));
  }
  console.log(`collection ${coll} (${NAME}), seller ${seller.account.address}, buyer ${buyer.account.address}, creator ${creator}`);
  const api = async (p) => (await fetch(API + p, { headers: { 'user-agent': UA } })).json();
  const until = async (fn, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await fn()) return; } catch {}
      await sleep(2000);
    }
    throw new Error(`timeout: ${label}`);
  };
  await until(async () => (await api('/market/collections')).collections.some((c) => c.address === coll && c.items === 3), 240000, 'the explorer indexing the new collection');
  check('the market API lists the new collection with its three items', true);

  let current = seller;
  const B = await browser(pub, net.info.chainId, () => current);
  const item = (n) => `${coll}:${n}`;

  // 1. the seller's own page lists the three NFTs
  await B.open(`${BASE}/account`);
  await B.waitFor(`!!document.querySelector('[data-test="n-collected"] [data-item="${item(3)}"]')`, 90000, 'the seller’s NFTs');
  check('"Your NFTs" lists the three NFTs the wallet holds', (await B.count(`[data-test="n-collected"] [data-item^="${coll}:"]`)) === 3);

  // 2. list #1 at 12 from its page: the price first, then the approval of that one NFT
  await B.open(`${BASE}/item/${coll}/1`);
  await B.waitFor(`!!document.querySelector('[data-test="n-price"]')`, 60000, 'the list form on the item page');
  await B.type('[data-test="n-price"]', '12');
  await B.click('[data-test="n-list"]');
  await B.waitFor(`/Listed for|failed|cancelled|no longer/i.test((document.querySelector('[data-test="n-msg"],.n-err') || {}).innerText || '')`, 240000, 'the listing');
  const [s1, p1] = await rd(MKT, MARKET, 'listings', [coll, 1n]);
  const apOne = await rd(coll, NFT721, 'getApproved', [1n]);
  const apAll = await rd(coll, NFT721, 'isApprovedForAll', [seller.account.address, MKT]);
  check('listing from the item page: price 12 on the chain, and the market approved for that one NFT only', getAddress(s1) === getAddress(seller.account.address) && p1 === parseEther('12') && getAddress(apOne) === getAddress(MKT) && apAll === false);
  // "Not for sale" also matches /for sale/: wait for the holder's Cancel listing button and the price
  await B.waitFor(`!!document.querySelector('[data-test="n-cancel"]') && /12/.test((document.querySelector('[data-test="n-buybox"]') || {}).innerText || '')`, 60000, 'the item marked for sale');
  check('the item page shows it for sale at 12 with Change price and Cancel listing for its holder', /12/.test(await B.text('[data-test="n-buybox"]')) && !!(await B.ev(`!!document.querySelector('[data-test="n-cancel"]')`)));
  await B.shot('item-listed-1440');

  // 3. the collection page: facts, the listing, traits, rarity, search
  await until(async () => (await api(`/market/collection/${coll}`)).listed === 1, 60000, 'the listing in the collection facts');
  await B.open(`${BASE}/collection/${coll}`);
  await B.waitFor(`!!document.querySelector('[data-test="n-colstats"]') && !!document.querySelector('[data-test="n-items"] [data-item="${item(1)}"]')`, 60000, 'the collection page');
  const stats = await B.text('[data-test="n-colstats"]');
  check('collection facts: floor 12, 1 listed, 3 items, royalty 5%', /FLOOR\s*12/i.test(stats) && /LISTED\s*1/i.test(stats) && /ITEMS\s*3/i.test(stats) && /5%/.test(stats), stats.replace(/\s+/g, ' '));
  check('the listed item’s card shows its price', /12/.test(await B.text(`[data-item="${item(1)}"]`)));
  await B.waitFor(`/Color/.test((document.querySelector('.n-traits') || {}).innerText || '')`, 120000, 'the traits read from the metadata');
  await B.ev(`[...document.querySelectorAll('.n-trait-h')].find((b) => /Color/.test(b.innerText)).click()`);
  await B.waitFor(`/Teal/.test((document.querySelector('.n-traits') || {}).innerText || '')`, 10000, 'the Color values');
  check('trait counts: Color Teal 2, Lime 1', await B.ev(`(() => { const t = document.querySelector('.n-traits').innerText; return /Teal\\s*2/.test(t) && /Lime\\s*1/.test(t); })()`));
  await B.ev(`[...document.querySelectorAll('.n-check')].find((l) => /Lime/.test(l.innerText)).querySelector('input').click()`);
  await B.waitFor(`document.querySelectorAll('[data-test="n-items"] [data-item]').length === 1`, 20000, 'the Lime filter');
  check('filter by trait: Color Lime leaves the one NFT that has it (#2)', !!(await B.ev(`!!document.querySelector('[data-test="n-items"] [data-item="${item(2)}"]')`)));
  check('the rarest NFT carries rarity rank 1', /Rank 1\b/.test(await B.text(`[data-item="${item(2)}"] .n-rank`)));
  await B.shot('collection-1440');
  await B.open(`${BASE}/collection/${coll}?status=listed`);
  await B.waitFor(`document.querySelectorAll('[data-test="n-items"] [data-item]').length === 1`, 30000, 'only the listed one');
  check('"For sale now" shows only the listed NFT', !!(await B.ev(`!!document.querySelector('[data-test="n-items"] [data-item="${item(1)}"]')`)));
  await B.open(`${BASE}/collection/${coll}`);
  await B.waitFor(`document.querySelectorAll('[data-test="n-items"] [data-item]').length === 3`, 30000, 'all three');
  await B.type('input[aria-label="Search items"]', '#3');
  await B.waitFor(`document.querySelectorAll('[data-test="n-items"] [data-item]').length === 1`, 20000, 'the search');
  check('search "#3" finds that NFT', !!(await B.ev(`!!document.querySelector('[data-test="n-items"] [data-item="${item(3)}"]')`)));

  // 4. home and rankings show it
  await B.open(`${BASE}/`);
  await B.waitFor(`!!document.querySelector('[data-test="n-listings"] [data-item="${item(1)}"]')`, 60000, 'the listing on the home page');
  check('home: the listing is under "For sale now", and the stage features a collection', !!(await B.ev(`!!document.querySelector('[data-test="n-hero"] h1')`)));
  await B.shot('home-1440');
  await B.shot('home-390', 390, 844);
  await B.open(`${BASE}/collections`);
  await B.waitFor(`/${NAME}/.test((document.querySelector('[data-test="n-rankings"]') || {}).innerText || '')`, 30000, 'the rankings');
  check('rankings list the collection', true);

  // 5. the buyer buys it through the checkout; the price is split as the contract says
  current = buyer;
  await B.open(`${BASE}/collection/${coll}?status=listed`);
  await B.waitFor(`!!document.querySelector('[data-item="${item(1)}"] [data-test="n-buy"]')`, 60000, 'the Buy button for the buyer');
  const treasury = reg.market.feeRecipient;
  const [t0, c0, s0] = await Promise.all([pub.getBalance({ address: treasury }), pub.getBalance({ address: creator }), pub.getBalance({ address: seller.account.address })]);
  await B.click(`[data-item="${item(1)}"] [data-test="n-buy"]`);
  await B.waitFor(`!!document.querySelector('[data-test="n-checkout"]')`, 10000, 'the checkout');
  check('checkout shows the price and where the money goes', /12/.test(await B.text('[data-test="n-checkout"]')) && /market/.test(await B.text('[data-test="n-checkout"]')));
  await B.shot('checkout-1440');
  await B.click('[data-test="n-confirm-buy"]');
  await B.waitFor(`!!document.querySelector('[data-test="n-bought"]') || !!document.querySelector('.n-modal .n-err')`, 240000, 'the purchase');
  const owner = await rd(coll, NFT721, 'ownerOf', [1n]);
  const [t1, c1, s1b] = await Promise.all([pub.getBalance({ address: treasury }), pub.getBalance({ address: creator }), pub.getBalance({ address: seller.account.address })]);
  check('buy through the checkout: the NFT moves to the buyer', getAddress(owner) === getAddress(buyer.account.address) && !!(await B.ev(`!!document.querySelector('[data-test="n-bought"]')`)));
  check('the price is split: 2% fee to the Treasury, 5% royalty to the creator, 93% to the seller', t1 - t0 === parseEther('0.24') && c1 - c0 === parseEther('0.6') && s1b - s0 === parseEther('11.16'), `fee ${formatEther(t1 - t0)}, royalty ${formatEther(c1 - c0)}, seller ${formatEther(s1b - s0)}`);

  // 6. provenance, activity and the buyer's page
  await until(async () => (await api(`/market/item/${coll}/1`)).history.some((h) => h.kind === 'sale'), 60000, 'the sale in the item history');
  await B.open(`${BASE}/item/${coll}/1`);
  await B.waitFor(`/Sale/.test((document.querySelector('[data-test="n-prov"]') || {}).innerText || '')`, 60000, 'the provenance');
  const prov = await B.text('[data-test="n-prov"]');
  check('provenance: minted, listed, sold, newest first', /Sale[\s\S]*Listed[\s\S]*Minted/.test(prov), prov.replace(/\s+/g, ' ').slice(0, 160));
  check('the item page now says it is not for sale, last sale 12', /not for sale/i.test(await B.text('[data-test="n-buybox"]')) && /12/.test(await B.text('[data-test="n-buybox"]')));
  await B.shot('item-sold-1440');
  await B.shot('item-sold-390', 390, 844);
  await B.open(`${BASE}/activity?kind=sale`);
  await B.waitFor(`/${NAME}/.test((document.querySelector('[data-test="n-activity"]') || {}).innerText || '')`, 60000, 'the sale in the activity');
  check('activity lists the sale', true);
  await B.open(`${BASE}/account`);
  await B.waitFor(`!!document.querySelector('[data-test="n-collected"] [data-item="${item(1)}"]')`, 60000, 'the buyer’s NFTs');
  check('the buyer’s "Your NFTs" holds it', true);

  // 7. the seller lists #3 and cancels it
  current = seller;
  await B.open(`${BASE}/item/${coll}/3`);
  await B.waitFor(`!!document.querySelector('[data-test="n-price"]')`, 60000, 'the list form for #3');
  await B.type('[data-test="n-price"]', '5');
  await B.click('[data-test="n-list"]');
  await B.waitFor(`/Listed for|failed|cancelled/i.test((document.querySelector('[data-test="n-msg"],.n-err') || {}).innerText || '')`, 240000, 'the second listing');
  await B.waitFor(`!!document.querySelector('[data-test="n-cancel"]')`, 30000, 'the cancel button');
  await B.click('[data-test="n-cancel"]');
  await B.waitFor(`/No longer for sale|failed/i.test((document.querySelector('[data-test="n-msg"],.n-err') || {}).innerText || '')`, 240000, 'the cancellation');
  const [s3] = await rd(MKT, MARKET, 'listings', [coll, 3n]);
  check('cancel a listing from the item page: nothing left on the chain', /^0x0{40}$/.test(s3));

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
  const out = path.join(REPO, 'contracts', 'results', 'nft-ui-testnet.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: BASE, results }, null, 2) + '\n');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} passed`);
  process.exit(failed || bad ? 1 : 0);
}
