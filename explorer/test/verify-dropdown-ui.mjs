#!/usr/bin/env node
// The EVM version dropdown of the Verify page, as a signed-in visitor sees it (read-only: signs in to the explorer
// with a throwaway key, which is free and sends no transaction; nothing is submitted).
//   node explorer/test/verify-dropdown-ui.mjs [--explorer https://explorer-testnet.oys.bio] [--shot file.png]
// Checks: the dropdown offers paris, shanghai and cancun; paris is selected when the page opens.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createExplorerClient } from '../../sdk/src/explorer.js';

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const EXPLORER = String(arg('explorer', 'https://explorer-testnet.oys.bio')).replace(/\/$/, '');
const SHOT = arg('shot', null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); ok ? pass++ : fail++; };

// sign in over the API and keep the session cookie the explorer sets
let cookie = '';
const f = async (url, init) => { const r = await fetch(url, init); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return r; };
const account = privateKeyToAccount(generatePrivateKey());
await createExplorerClient({ apiUrl: EXPLORER + '/api', fetch: f }).signIn(account);
const [cName, ...cRest] = cookie.split('=');
if (!cName || !cRest.length) throw new Error('the explorer did not set a session cookie');

const exe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
const port = 9500 + Math.floor(Math.random() * 80);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-verify-ui-'));
const browser = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
try {
  let t;
  for (let i = 0; i < 80 && !t; i++) { t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null); if (!t) await sleep(250); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value;
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await cdp('Network.setCookie', { name: cName, value: cRest.join('='), domain: new URL(EXPLORER).host, path: '/', secure: true, httpOnly: true });
  await cdp('Page.navigate', { url: EXPLORER + '/verify' });
  let state = null;
  for (let i = 0; i < 40 && !state; i++) {
    await sleep(500);
    state = await ev(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'paris')); return s ? { options: [...s.options].map((o) => o.value), selected: s.value } : null; })()`);
  }
  check('signed in, the Verify form shows an EVM version dropdown', !!state, state ? '' : (await ev('document.body.innerText.slice(0, 200)')));
  if (state) {
    check('the dropdown offers paris, shanghai and cancun', ['paris', 'shanghai', 'cancun'].every((e) => state.options.includes(e)), state.options.join(', '));
    check('paris is selected when the page opens', state.selected === 'paris', state.selected);
    if (SHOT) {
      // show the list open in the picture
      await ev(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'paris')); s.size = 6; s.style.height = 'auto'; s.scrollIntoView({ block: 'center' }); })()`);
      await sleep(400);
      const s = await cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(SHOT, Buffer.from(s.result.data, 'base64'));
    }
  }
  ws.close();
} finally {
  browser.kill();
  await sleep(600);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
console.log(`verify-dropdown-ui (${EXPLORER}): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
