import { reactive, ref } from 'vue';
import { api } from './api.js';
import { net, apiBase, onAppHost, onNftHost, onDexHost } from './net.js';

export const store = reactive({
  stats: null,
  liveBlock: null,
  connected: false,
  toast: '',
});

export const now = ref(Date.now());
setInterval(() => (now.value = Date.now()), 5000);

export async function loadStats() {
  store.stats = await api('/stats');
  if (store.stats.network.testnet && !document.title.includes('Testnet')) {
    document.title = document.title.replace('OysBio Explorer', siteName());
  }
  if (store.liveBlock == null) store.liveBlock = store.stats.head;
  return store.stats;
}

// after a failed first reading: asked again until the server has answered once
export function retryStats(ms = 10000) {
  setTimeout(() => { if (!store.stats) loadStats().catch(() => retryStats(ms)); }, ms);
}

export const sym = () => (store.stats ? store.stats.network.symbol : isTestnet() ? 'tOYS' : 'OYS');
// Fee vault: from network.feeVault.block on, all gas fees go to the vault contract and nothing is burned. feeVaultAt(n): the
// vault ({ block, address }) when block n pays it, otherwise null.
export const feeVault = () => (store.stats && store.stats.network.feeVault) || null;
export const feeVaultAt = (n) => {
  const f = feeVault();
  return f && n != null && Number(n) >= f.block ? f : null;
};
export const chainName = () => (store.stats ? store.stats.network.name : 'OysBio Chain');
export const isTestnet = () =>
  store.stats ? !!store.stats.network.testnet : !!(net.list.find((n) => n.key === net.key) || {}).testnet;
export const siteName = () => (onNftHost() ? (isTestnet() ? 'OysBio NFT Testnet' : 'OysBio NFT') : onDexHost() ? (isTestnet() ? 'OysBio DEX Testnet' : 'OysBio DEX') : onAppHost() ? (isTestnet() ? 'OysBio Testnet App' : 'OysBio App') : isTestnet() ? 'OysBio Testnet Explorer' : 'OysBio Explorer');

export function labelOf(a) {
  const s = store.stats;
  if (!s || !a) return null;
  if (s.labels && s.labels[a]) return s.labels[a].replace(/^Validator \d+$/, 'Validator');
  if (s.signers && s.signers.includes(a)) return 'Validator';
  return null;
}

// the service contract of this network, whose operations the lists of the explorer leave out; `privateVault` is its old name in
// older servers
export function isService(a) {
  const s = store.stats;
  return !!s && !!a && (s.service === a || (!!s.labels && s.labels[a] === 'Private vault'));
}

let toastTimer = 0;
export function toast(msg) {
  store.toast = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (store.toast = ''), 2200);
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
  } catch {
    toast('Copy is blocked in this browser. Select the text instead.');
  }
}

const blockListeners = new Set();
const reorgListeners = new Set();
export function onBlock(fn) {
  blockListeners.add(fn);
  return () => blockListeners.delete(fn);
}
export function onReorg(fn) {
  reorgListeners.add(fn);
  return () => reorgListeners.delete(fn);
}

// After a dropped connection the browser reconnects by itself (readyState 0), but after a refusal (429, any non-200 answer) it
// closes the EventSource for good (readyState 2). Then connect again after 30 seconds, with at most one pending timer and one
// open connection, so a refusal never turns into a tight loop.
export const LIVE_RETRY_MS = 30000;
let liveSource = null;
let liveRetry = null;
export function connectLive() {
  if (liveRetry) { clearTimeout(liveRetry); liveRetry = null; }
  if (liveSource && liveSource.readyState !== 2) return liveSource;
  const es = new EventSource(apiBase() + '/live');
  liveSource = es;
  es.addEventListener('open', () => (store.connected = true));
  es.addEventListener('error', () => {
    store.connected = false;
    if (es.readyState === 2 && liveSource === es && !liveRetry) liveRetry = setTimeout(() => { liveRetry = null; connectLive(); }, LIVE_RETRY_MS);
  });
  es.addEventListener('block', (ev) => {
    const b = JSON.parse(ev.data);
    store.liveBlock = b.number;
    for (const fn of blockListeners) fn(b);
  });
  es.addEventListener('reorg', (ev) => {
    const r = JSON.parse(ev.data);
    for (const fn of reorgListeners) fn(r);
  });
  return es;
}
