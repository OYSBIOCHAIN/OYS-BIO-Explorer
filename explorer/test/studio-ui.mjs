// OysBio Studio (Create) in a real browser against the live testnet, through the app host and its wallet gate:
// a capped token, a meme coin (ownership given up), an NFT collection with its picture, one NFT with a
// trait, a set of 12 from a JSON file, a drop of 115 minted by number from an IPFS folder, a coin lock
// and a token lock, all made through the page with a wallet, then checked on the chain and on the explorer
// (automatic verification, NFT picture, the creator's list). Results: contracts/results/studio-ui-testnet.json.
//
//   node explorer/test/studio-ui.mjs --rpc http://127.0.0.1:19545 [--funder private]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http, parseEther, formatEther, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import * as N from '../../contracts/scripts/net.mjs';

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
  const pub = net.pub;
  const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
  const funderAcc = N.loadAccount(path.join(REPO, 'keys', 'testnet', 'dev-allocations'), alloc(FUNDER).address);
  const funder = N.wallet(net, funderAcc);
  const ok = async (hash) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
    if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
    return r;
  };
  const user = privateKeyToAccount(generatePrivateKey());
  await ok(await funder.sendTransaction({ to: user.address, value: parseEther('30') }));
  const current = { account: user, client: createWalletClient({ account: user, chain: net.chain, transport: http(net.rpc) }) };
  const B = await browser(pub, net.info.chainId, () => current);
  const T = JSON.parse(fs.readFileSync(path.join(REPO, 'explorer', 'web', 'src', 'lib', 'studio-templates.json'), 'utf8')).templates;
  const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });
  const API = String(opt('api', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '') + '/api';
  const apiGet = async (p) => (await fetch(API + p, { headers: { 'user-agent': UA } })).json();
  const set = (sel, value) => B.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const click = (sel) => B.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  const pick = (k) => click(`[data-kind="${k}"]`);
  const files = async (sel, list) => {
    const doc = await B.cdp('DOM.getDocument', { depth: 1 });
    const node = await B.cdp('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: sel });
    await B.cdp('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: list });
  };
  const create = async (label) => {
    await sleep(400);
    if (!(await B.ev(`(() => { const b = document.querySelector('[data-test=create]'); if (!b || b.disabled) return false; b.click(); return true; })()`))) {
      throw new Error(`${label}: the create button is disabled (${await B.ev("[...document.querySelectorAll('.cr-problems li')].map(l => l.textContent).join(' / ')")})`);
    }
    await sleep(1500);
    await B.waitFor(`document.querySelector('[data-test=create]').dataset.busy === '0' && (!!document.querySelector('[data-test=create-done]') || !!document.querySelector('[data-test=create-msg]'))`, 300000, label);
    const err = await B.ev(`(document.querySelector('[data-test=create-msg]') || {}).textContent || ''`);
    if (err) throw new Error(`${label}: ${err}`);
    return B.ev(`document.querySelector('[data-test=created-address]').textContent.trim()`);
  };
  const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ui-'));
  cleanup.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const picture = path.join(REPO, 'explorer', 'web', 'public', 'brand', 'oys-coin.png'); // a real 17 KB picture: the page shrinks it to fit on the chain
  const tAbi = T.token.abi;
  const nAbi = T.nft.abi;
  const vAbi = T.vesting.abi;

  await B.open(`${BASE}/create`);
  await B.waitFor(`!!document.querySelector('[data-kind=token]') && !!document.querySelector('[data-test=token-name]')`, 60000, 'the Create page');
  check('the Create page opens on the app host behind the wallet gate, with five choices', (await B.ev('location.href')).includes('/create') && (await B.ev("document.querySelectorAll('.cr-kind').length")) === 5, await B.ev('location.href'));

  // Reserved names are refused before anything is sent.
  await set('[data-test=token-name]', 'OysBio Coin');
  await set('[data-test=token-symbol]', 'OYS');
  await sleep(300);
  check('the name and symbol of the native coin are refused', /reserved/.test(await B.ev("[...document.querySelectorAll('.cr-problems li')].map(l => l.textContent).join(' ')")) && (await B.ev("document.querySelector('[data-test=create]').disabled")));

  // 1. A token with a cap.
  await set('[data-test=token-name]', `Studio Test ${tag}`);
  await set('[data-test=token-symbol]', `ST${tag}`);
  await set('[data-test=token-supply]', '1000000');
  await click('[data-test=token-capped]');
  await sleep(200);
  await set('[data-test=token-max]', '2500000');
  await files('[data-test=token-logo]', [picture]);
  await B.waitFor(`!!document.querySelector('.cr-coin img')`, 20000, 'the coin picture in the preview');
  const token = getAddress(await create('token'));
  const [tName, tSym, tSupply, tMax, tBal, tOwner] = await Promise.all([read(token, tAbi, 'name'), read(token, tAbi, 'symbol'), read(token, tAbi, 'totalSupply'), read(token, tAbi, 'maxSupply'), read(token, tAbi, 'balanceOf', [user.address]), read(token, tAbi, 'owner')]);
  check('token made through the page: name, symbol, 1,000,000 to the creator, cap 2,500,000, creator is owner', tName === `Studio Test ${tag}` && tSym === `ST${tag}` && tSupply === parseEther('1000000') && tMax === parseEther('2500000') && tBal === tSupply && tOwner === user.address, `${token}`);
  const tv = await apiGet(`/contract/${token}`);
  check('the explorer shows the token verified exactly, by the Studio, with its constructor', tv.match === 'exact' && tv.verifiedBy === 'OysBio Studio' && tv.name === 'OysBioStudioToken' && (tv.constructorDecoded || []).length === 7, `${tv.match} ${tv.verifiedBy}`);
  const tAbout = await read(token, tAbi, 'contractURI');
  let tInfo = null;
  for (let i = 0; i < 10 && !(tInfo && tInfo.logo); i++) {
    tInfo = await apiGet(`/token/${token}`).catch(() => null);
    if (!(tInfo && tInfo.logo)) await sleep(3000);
  }
  check('the token carries its coin picture on the chain and the explorer shows it as its logo', /data:image\//.test(decodeURIComponent(tAbout)) && !!tInfo && /^data:image\//.test(tInfo.logo || ''), tInfo ? `logo ${tInfo.logo ? tInfo.logo.length + ' chars' : 'none'}` : 'no token yet');

  // 2. A meme coin: one trillion, fixed, ownership given up right after launch.
  await pick('meme');
  await set('[data-test=meme-name]', `Reef Frog ${tag}`);
  await set('[data-test=meme-symbol]', `RF${tag}`);
  await files('[data-test=meme-logo]', [picture]);
  await B.waitFor(`!!document.querySelector('.cr-coin img')`, 20000, 'the meme coin picture');
  const meme = getAddress(await create('meme coin'));
  const [mSupply, mMax, mOwner] = await Promise.all([read(meme, tAbi, 'totalSupply'), read(meme, tAbi, 'maxSupply'), read(meme, tAbi, 'owner')]);
  check('meme coin made through the page: 1,000,000,000,000 fixed, its picture on the chain, all to the creator, no owner left, verified', /data:image\//.test(decodeURIComponent(await read(meme, tAbi, 'contractURI'))) &&mSupply === parseEther('1000000000000') && mMax === mSupply && (await read(meme, tAbi, 'balanceOf', [user.address])) === mSupply && mOwner === '0x0000000000000000000000000000000000000000' && (await B.ev("!!document.querySelector('[data-test=created-renounced]')")) && (await apiGet(`/contract/${meme}`)).match === 'exact', `${meme} owner ${mOwner}`);

  // 3. An NFT collection with its own picture, one NFT with traits, then a set of 12 from a JSON file.
  await pick('nft');
  await set('[data-test=nft-name]', `Studio Reef ${tag}`);
  await set('[data-test=nft-symbol]', `SR${tag}`);
  await files('[data-test=nft-cover]', [picture]);
  await B.waitFor(`!!document.querySelector('.cr-cover img')`, 20000, 'the collection picture');
  const nft = getAddress(await create('nft collection'));
  const royalty = await read(nft, nAbi, 'royaltyInfo', [1n, 10000n]);
  const about = await read(nft, nAbi, 'contractURI');
  check('NFT collection made through the page: creator owns it, 5% royalty, its picture stored on the chain, verified', (await read(nft, nAbi, 'owner')) === user.address && royalty[0] === user.address && royalty[1] === 500n && /^data:application\/json/.test(about) && /data:image\//.test(about) && (await apiGet(`/contract/${nft}`)).match === 'exact', `${nft} ${about.length} bytes`);
  await click('[data-test=add-first]');
  await B.waitFor(`!!document.querySelector('[data-test=mint-file]')`, 20000, 'the mint form');
  await files('[data-test=mint-file]', [picture]);
  await B.waitFor(`!!document.querySelector('.cr-drop img')`, 20000, 'the picture preview');
  await set('[data-test=mint-name]', `Reef #1 ${tag}`);
  await set('[data-test=mint-description]', 'Minted by the Studio browser test; 100% on chain #test');
  await set('[data-test=trait-type-0]', 'Color');
  await set('[data-test=trait-value-0]', 'Teal');
  await create('mint one');
  const uri = await read(nft, nAbi, 'tokenURI', [1n]);
  const meta = JSON.parse(decodeURIComponent(uri.slice(uri.indexOf(',') + 1)));
  check('NFT #1 minted through the page: picture, text and a trait stored on the chain', (await read(nft, nAbi, 'ownerOf', [1n])) === user.address && meta.name === `Reef #1 ${tag}` && /^data:image\//.test(meta.image) && /100% on chain #test/.test(meta.description) && meta.attributes?.[0]?.trait_type === 'Color' && meta.attributes?.[0]?.value === 'Teal', `${uri.length} bytes`);
  let media = null;
  for (let i = 0; i < 10 && !(media && media.image); i++) {
    media = await apiGet(`/nft/${nft}/1`).catch(() => null);
    if (!(media && media.image)) await sleep(3000);
  }
  check('the explorer reads the NFT name and picture from the chain', !!media && media.name === `Reef #1 ${tag}` && /^data:image\//.test(media.image || ''), media ? `${media.name} ${media.error || ''}` : 'no answer');

  const set12 = Array.from({ length: 12 }, (_, i) => ({ name: `Reef set ${i + 1}`, description: `Number ${i + 1} of a JSON set`, image: i < 2 ? `${i + 1}.png` : `https://example.org/reef/${i + 1}.png`, attributes: [{ trait_type: 'Batch', value: tag }] }));
  fs.writeFileSync(path.join(tmp, 'set.json'), JSON.stringify(set12, null, 2));
  fs.copyFileSync(picture, path.join(tmp, '1.png'));
  fs.copyFileSync(picture, path.join(tmp, '2.png'));
  await click('[data-test=mint-json]');
  await B.waitFor(`!!document.querySelector('[data-test=mint-json-file]')`, 10000, 'the JSON form');
  await files('[data-test=mint-json-file]', [path.join(tmp, 'set.json')]);
  await files('[data-test=mint-json-images]', [path.join(tmp, '1.png'), path.join(tmp, '2.png')]);
  await B.waitFor(`/12/.test(document.querySelector('[data-test=mint-set]')?.textContent || '') && !/[1-9]\\d* pictures missing/.test(document.querySelector('[data-test=mint-set]')?.textContent || '')`, 20000, 'the set summary');
  await create('mint a JSON set');
  const minted = await read(nft, nAbi, 'totalMinted');
  const u2 = await read(nft, nAbi, 'tokenURI', [2n]);
  const u13 = await read(nft, nAbi, 'tokenURI', [13n]);
  const m2 = JSON.parse(decodeURIComponent(u2.slice(u2.indexOf(',') + 1)));
  const m13 = JSON.parse(decodeURIComponent(u13.slice(u13.indexOf(',') + 1)));
  check('a set of 12 from a JSON file minted through the page: uploaded pictures on the chain, links kept, traits kept', minted === 13n && (await read(nft, nAbi, 'balanceOf', [user.address])) === 13n && m2.name === 'Reef set 1' && /^data:image\//.test(m2.image) && m13.name === 'Reef set 12' && m13.image === 'https://example.org/reef/12.png' && m13.attributes?.[0]?.value === tag, `minted ${minted}`);

  // 4. A drop of 115 from an IPFS folder, minted by number in one transaction.
  await pick('nft');
  await set('[data-test=nft-name]', `Studio Drop ${tag}`);
  await set('[data-test=nft-symbol]', `SD${tag}`);
  await click('[data-test=nft-limited]');
  await sleep(200);
  await set('[data-test=nft-max]', '115');
  await click('[data-test=nft-folder]');
  await sleep(200);
  await set('[data-test=nft-base]', `ipfs://bafystudiotest${tag.toLowerCase()}/`);
  const drop = getAddress(await create('folder collection'));
  await click('[data-test=add-first]');
  await B.waitFor(`!!document.querySelector('[data-test=mint-folder]') && !document.querySelector('[data-test=mint-folder]').disabled`, 20000, 'the folder option');
  await click('[data-test=mint-folder]');
  await B.waitFor(`!!document.querySelector('[data-test=mint-count]')`, 10000, 'the count field');
  await set('[data-test=mint-count]', '115');
  await create('mint 115 by number');
  check('115 NFTs minted by number from the folder in one transaction, and not one more', (await read(drop, nAbi, 'totalMinted')) === 115n && (await read(drop, nAbi, 'balanceOf', [user.address])) === 115n && (await read(drop, nAbi, 'tokenURI', [115n])) === `ipfs://bafystudiotest${tag.toLowerCase()}/115.json` && (await read(drop, nAbi, 'maxSupply')) === 115n, drop);

  // 5. A coin lock that unlocks on one date.
  await pick('lock');
  await set('[data-test=lock-amount]', '5');
  const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  await set('[data-test=lock-date]', date);
  const lock = getAddress(await create('coin lock'));
  const start = await read(lock, vAbi, 'start');
  check('coin lock made through the page: 5 tOYS inside, for the creator, unlocks on the chosen date, nothing releasable yet', (await pub.getBalance({ address: lock })) === parseEther('5') && (await read(lock, vAbi, 'owner')) === user.address && Number(start) === Math.floor(Date.parse(date + 'T00:00:00Z') / 1000) && (await read(lock, vAbi, 'releasable', [])) === 0n, `${lock}`);

  // 6. A token lock released bit by bit: create, then send the tokens (two wallet confirmations).
  await click('[data-test=lock-asset-token]');
  await sleep(200);
  await set('[data-test=lock-token]', token);
  await B.waitFor(`/ST${tag}/.test(document.querySelector('.cr-ok')?.textContent || '')`, 20000, 'the token details');
  await set('[data-test=lock-amount]', '1000');
  await click('[data-test=lock-linear]');
  await sleep(200);
  const tokenLock = getAddress(await create('token lock'));
  check('token lock made through the page: 1,000 of the new token inside, released over time', (await read(token, tAbi, 'balanceOf', [tokenLock])) === parseEther('1000') && Number(await read(tokenLock, vAbi, 'duration')) > 0 && (await apiGet(`/contract/${tokenLock}`)).match === 'exact', tokenLock);

  const list = await apiGet(`/studio/created?by=${user.address}`);
  await B.waitFor(`document.querySelectorAll('[data-test=my-contracts] li').length >= 6`, 30000, 'the contract list');
  check('the page and the API list the six contracts made with this wallet', list.contracts.length === 6 && ['token', 'nft', 'vesting'].every((k) => list.contracts.some((c) => c.template === k)), list.contracts.map((c) => c.template).join(','));
  await B.shot('studio-done');
  check('no page errors and no CSP violations', B.errors.length === 0, B.errors.slice(0, 3).join(' | '));
}

try {
  await main();
} catch (e) {
  check('run', false, e.message);
} finally {
  for (const f of cleanup.reverse()) await f();
}
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length} passed`);
fs.mkdirSync(path.join(REPO, 'contracts', 'results'), { recursive: true });
fs.writeFileSync(path.join(REPO, 'contracts', 'results', 'studio-ui-testnet.json'), JSON.stringify({ date: new Date().toISOString(), base: BASE, passed, total: results.length, results }, null, 2) + '\n');
process.exit(passed === results.length ? 0 : 1);
