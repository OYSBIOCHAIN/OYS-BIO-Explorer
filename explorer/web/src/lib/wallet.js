import { net, onToolHost } from './net.js';
import { reactive } from 'vue';
import { getAddress, numberToHex, stringToHex } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { api, post } from './api.js';
import { store, loadStats } from './store.js';

export const wallet = reactive({
  session: null,
  account: null,
  chainId: null,
  busy: false,
});

const OYSBIO_WALLET = 'bio.oys.wallet';
const found = new Map();
export const wallets = reactive([]);
let picked = null;
// the exact wallet the visitor chose on this page: two wallets may announce the same name, and the name alone would take the first (W3)
let pickedUuid = null;
try {
  picked = localStorage.getItem('oys_wallet');
} catch {
}
window.addEventListener('eip6963:announceProvider', (e) => {
  const { info, provider } = (e && e.detail) || {};
  if (!info || !provider || found.has(info.uuid)) return;
  found.set(info.uuid, { info, provider });
  const entry = { uuid: info.uuid, name: String(info.name || 'Wallet'), icon: String(info.icon || ''), rdns: String(info.rdns || '') };
  if (entry.rdns === OYSBIO_WALLET) wallets.unshift(entry);
  else wallets.push(entry);
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

export function pickWallet(uuid) {
  const w = found.get(uuid);
  if (!w) return;
  picked = w.info.rdns;
  pickedUuid = uuid;
  try {
    localStorage.setItem('oys_wallet', picked);
  } catch {
  }
}
// Several wallets and no choice yet: connect() asks the visitor in WalletChooser.vue instead of using the first one.
export const chooser = reactive({ open: false });
let chooserWait = null;
export function answerChooser(uuid) {
  chooser.open = false;
  const w = chooserWait;
  chooserWait = null;
  if (uuid) pickWallet(uuid);
  if (w) w(uuid || null);
}
const needsChoice = () => {
  const list = [...found.values()];
  // any page script can announce the OysBio name, so with several wallets the visitor chooses once; a name claimed twice asks again
  return list.length > 1 && list.filter((w) => w.info.rdns === picked).length !== 1;
};
async function chooseIfNeeded() {
  if (!needsChoice()) return;
  const uuid = await new Promise((res) => {
    const prev = chooserWait;
    chooserWait = (u) => { if (prev) prev(u); res(u); };
    chooser.open = true;
  });
  if (!uuid) throw Object.assign(new Error('You cancelled the request in your wallet.'), { code: 4001 });
}
const eth = () => {
  const list = [...found.values()];
  const only = (rdns) => { const m = list.filter((w) => w.info.rdns === rdns); return m.length === 1 ? m[0] : null; };
  const hit = (pickedUuid && found.get(pickedUuid)) || only(picked) || only(OYSBIO_WALLET) || (list.length === 1 ? list[0] : null);
  return hit ? hit.provider : window.oysbio || window.ethereum;
};
export const hasWallet = () => !!eth();
// Requests to the wallet carry plain copies of their parameters. MetaMask passes a request to its extension with
// window.postMessage, which cannot copy Vue's reactive objects (the network list is one): Add to wallet failed with
// "could not be cloned" (2 December 2026). Arrays and plain objects are copied; numbers, strings and bigints stay.
// A bigint becomes a 0x quantity (wallets pass requests on as JSON); a function is a mistake and is refused here
// rather than by the wallet with a message nobody can act on.
const plain = (x) => {
  if (typeof x === 'bigint') return '0x' + x.toString(16);
  if (typeof x === 'function') throw new Error('A wallet request cannot carry a function.');
  if (Array.isArray(x)) return x.map(plain);
  return x && typeof x === 'object' && !(x instanceof Uint8Array) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)])) : x;
};
const ask = (args) => eth().request(plain(args));

// Two copies of OysBio Wallet in one browser (the store's and one loaded by hand) both answer the page: one shares its address, the
// other then refuses to sign for it. A harmless question shows it: more than one answer to the same id.
export function walletTwins(ms = 500) {
  if (!window.oysbio) return Promise.resolve(false);
  return new Promise((done) => {
    const id = crypto.randomUUID();
    let n = 0;
    const on = (e) => { if (e.source === window && e.data && e.data.target === 'oysbio-wallet:page' && e.data.kind === 'result' && e.data.id === id) n++; };
    window.addEventListener('message', on);
    window.postMessage({ target: 'oysbio-wallet:wallet', id, method: 'eth_chainId', params: [] }, window.location.origin);
    setTimeout(() => { window.removeEventListener('message', on); done(n > 1); }, ms);
  });
}
const NO_WALLET = 'No browser wallet found. Install MetaMask (or another EVM wallet), then try again.';

export async function refreshSession() {
  try {
    wallet.session = (await api('/auth/me')).address;
  } catch {
    wallet.session = null;
  }
}

// The chain comes from the server of the network the page shows; on the app, DEX and NFT hosts the Testnet's server is
// another one. Its answer must name the chain this host lists for that network (/api/networks, same origin): a changed
// remote server could otherwise switch the wallet to the Mainnet under a "Testnet" header (internal review 22 Dec 2026, WF1).
// also for pages that send to this chain from another one (Bridge.vue, G3)
export async function network() {
  const n = (store.stats || (await loadStats())).network;
  const listed = net.list.find((x) => x.key === net.key);
  if (listed && Number(listed.chainId) > 0 && Number(n.chainId) !== Number(listed.chainId)) {
    throw new Error(`The server of ${listed.name} names chain ${n.chainId}, not ${listed.chainId}. Nothing was sent.`);
  }
  return n;
}

export function chainParams(n, path = onToolHost() ? net.explorerUrl + net.explorerPath : net.path) {
  if (!(Number(n.chainId) > 0)) throw new Error('This network has no chain id here. Reload the page and try again.');
  const p = {
    chainId: '0x' + Number(n.chainId).toString(16),
    chainName: n.name,
    nativeCurrency: { name: n.symbol, symbol: n.symbol, decimals: 18 },
    rpcUrls: n.publicRpcUrls && n.publicRpcUrls.length ? n.publicRpcUrls : [n.publicRpcUrl],
  };
  if (location.protocol === 'https:') {
    p.blockExplorerUrls = [/^https?:\/\//.test(path) ? path : location.origin + path];
    p.iconUrls = [location.origin + '/brand/oys-coin.png', location.origin + '/brand/oys-coin.svg'];
  }
  return p;
}

const unknownChain = (e) =>
  !!e && (e.code === 4902 || (e.data && e.data.originalError && e.data.originalError.code === 4902) ||
    /unrecognized chain|not been added|unknown chain|chain .* not (found|supported)/i.test(e.message || ''));

export async function addNetwork(target) {
  if (!eth()) throw new Error(NO_WALLET);
  const params = target ? chainParams(target, target.path) : chainParams(await network());
  await ask({ method: 'wallet_addEthereumChain', params: [params] });
}

export async function addOrSwitch(target) {
  if (!eth()) throw new Error(NO_WALLET);
  const params = target ? chainParams(target, target.path) : chainParams(await network());
  const toSwitch = () => ask({ method: 'wallet_switchEthereumChain', params: [{ chainId: params.chainId }] });
  try {
    await toSwitch();
    return 'switched';
  } catch (e) {
    // a wallet that lets only connected sites change its network (OysBio Wallet since 0.6.1): connect, then again
    if (e && e.code === 4100) {
      await connect();
      try {
        await toSwitch();
        return 'switched';
      } catch (e2) {
        if (!unknownChain(e2)) throw e2;
      }
    } else if (!unknownChain(e)) throw e;
  }
  await ask({ method: 'wallet_addEthereumChain', params: [params] });
  return 'added';
}

// Providers are remembered here, not marked: OysBio Wallet freezes its provider object so pages
// cannot tamper with it, and writing a property to a frozen object throws.
// Only the wallet in use speaks: with two wallets installed and both connected, an account change in the other one
// must not become the account this page shows, estimates from or bridges to (audit 3 Dec 2026).
const watched = new WeakSet();
function watch(p) {
  if (p.on && !watched.has(p)) {
    watched.add(p);
    p.on('accountsChanged', (a) => {
      if (p === eth()) wallet.account = a && a[0] ? a[0].toLowerCase() : null;
    });
    p.on('chainChanged', (id) => {
      if (p === eth()) wallet.chainId = parseInt(id, 16);
    });
  }
}

export async function restoreAccount() {
  const p = eth();
  if (!p) return null;
  try {
    const a = await p.request({ method: 'eth_accounts' });
    if (a && a[0]) {
      wallet.account = a[0].toLowerCase();
      watch(p);
    }
  } catch {
  }
  return wallet.account;
}

let raw = null;
export async function connect() {
  await chooseIfNeeded();
  if (!eth()) throw new Error(NO_WALLET);
  const p = eth();
  const accounts = await p.request({ method: 'eth_requestAccounts' });
  raw = accounts[0] || null;
  wallet.account = raw ? raw.toLowerCase() : null;
  watch(p);
  if (!wallet.account) throw new Error('The wallet did not share an account.');
  return wallet.account;
}

// The wallet on this explorer's chain, or an error. Adding a network does not always switch to it (MetaMask lets the
// user add without switching), so the chain is read again afterwards (audit 3 Dec 2026).
export async function ensureChain() {
  const n = await network();
  const current = await ask({ method: 'eth_chainId' });
  if (parseInt(current, 16) === n.chainId) return n;
  try {
    await ask({ method: 'wallet_switchEthereumChain', params: [{ chainId: n.chainIdHex }] });
  } catch (e) {
    if (unknownChain(e)) await addNetwork();
    else throw e;
  }
  const now = await ask({ method: 'eth_chainId' });
  if (parseInt(now, 16) !== n.chainId) throw new Error(`Your wallet is not on ${n.name}. Switch it to ${n.name}, then try again.`);
  return n;
}

// The sign-in panel (components/SignIn.vue), opened by the header and by the Verify page.
export const signPanel = reactive({ open: false });

export async function signIn({ uuid, onStep = () => {} } = {}) {
  if (uuid) pickWallet(uuid);
  wallet.busy = true;
  try {
    onStep('connect');
    let account = await account0();
    onStep('sign');
    try {
      return await signAs(account);
    } catch (e) {
      // 4100: the wallet showed an address but holds no permission for it here (seen 17 Dec 2026). Ask for the permission, once.
      if (!e || e.code !== 4100) throw e;
      onStep('again');
      try {
        await ask({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
      } catch (e2) {
        if (e2 && (e2.code === 4001 || e2.code === -32002)) throw e2; // a wallet without this method is asked again all the same
      }
      account = await account0();
      onStep('sign');
      return await signAs(account);
    }
  } finally {
    wallet.busy = false;
  }
}
// the account as the wallet writes it: some wallets compare it letter by letter
async function account0() {
  await connect();
  return raw || wallet.account;
}
async function signAs(account) {
  const n = await network();
  const { nonce } = await api('/auth/nonce');
  const message = createSiweMessage({
    domain: location.host,
    address: getAddress(account),
    statement: 'Sign in to OysBio Explorer to verify contract source code. This does not send a transaction or cost any fee.',
    uri: location.origin,
    version: '1',
    chainId: n.chainId,
    nonce,
    issuedAt: new Date(),
    expirationTime: new Date(Date.now() + 10 * 60 * 1000),
  });
  // personal_sign takes the message as hex (EIP-1474); every wallet accepts that form.
  const signature = await ask({ method: 'personal_sign', params: [stringToHex(message), account] });
  const r = await post('/auth/login', { message, signature });
  wallet.session = r.address;
  return r.address;
}

export async function signOut() {
  await post('/auth/logout', {});
  wallet.session = null;
}

// gas: a limit, nothing (the wallet estimates), or 'estimate': this page estimates on the right chain and adds room. The chat
// needs room: a message writes the block number into two slots, which costs less in the estimate when the last message
// of that address is in the newest block, and a wallet that sends the bare estimate then runs out of gas (21 December 2026).
// expect: the account the page planned with (a job of several transactions); another account in the wallet is refused,
// so a later batch is never paid from an account the user switched to meanwhile (internal review 22 Dec 2026, WF9).
export async function sendTransaction({ to, data, value = 0n, gas, expect }) {
  const from = await connect();
  if (expect && String(from).toLowerCase() !== String(expect).toLowerCase()) {
    throw new Error(`Your wallet is now on ${from}, not on ${expect}, which this job was planned with. Switch back, then try again. Nothing was sent.`);
  }
  const n = await ensureChain();
  if (gas === 'estimate') gas = await estimateWithMargin({ from, to, data, value });
  // chainId in the request: the wallet refuses it if the user changed network after the check above
  return ask({
    method: 'eth_sendTransaction',
    params: [{ from, to, data, chainId: '0x' + Number(n.chainId).toString(16), ...(value > 0n ? { value: numberToHex(value) } : {}), ...(gas ? { gas: numberToHex(gas) } : {}) }],
  });
}

// A transaction on a chain other than this explorer's (the remote side of the bridge). The wallet is switched to that
// chain first, or the chain is added; ensureChain() switches back. A wallet that only knows OysBio Chain refuses.
export async function switchToChain(chain) {
  const id = '0x' + Number(chain.chainId).toString(16);
  const current = await ask({ method: 'eth_chainId' });
  if (parseInt(current, 16) === Number(chain.chainId)) return;
  try {
    await ask({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] });
  } catch (e) {
    if (!unknownChain(e)) throw e;
    await ask({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: id, chainName: chain.name, nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 }, rpcUrls: [chain.walletRpc], ...(chain.explorer ? { blockExplorerUrls: [chain.explorer] } : {}) }],
    });
  }
  const now = await ask({ method: 'eth_chainId' });
  if (parseInt(now, 16) !== Number(chain.chainId)) throw new Error(`Your wallet did not switch to ${chain.name}.`);
}

// A read (eth_call) on another chain, through the wallet, after switching it there.
export async function callOnChain(chain, { to, data }) {
  await connect();
  await switchToChain(chain);
  return ask({ method: 'eth_call', params: [{ to, data }, 'latest'] });
}

export async function sendOnChain(chain, { to, data, value = 0n, gas }) {
  const from = await connect();
  await switchToChain(chain);
  const limit = gas === 'estimate' ? await estimateWithMargin({ from, to, data, value }) : gas;
  return ask({
    method: 'eth_sendTransaction',
    params: [{ from, to, data, chainId: '0x' + Number(chain.chainId).toString(16), ...(value > 0n ? { value: numberToHex(value) } : {}), ...(limit ? { gas: numberToHex(limit) } : {}) }],
  });
}

// Gas limit from the chain the wallet is on now, with room for state that changes before the transaction is mined
// (a bridge message, for example, costs more when it opens a new level of the message tree).
export async function estimateWithMargin({ from, to, data, value = 0n }) {
  const est = BigInt(await ask({ method: 'eth_estimateGas', params: [{ from, to, data, ...(value > 0n ? { value: numberToHex(value) } : {}) }] }));
  return (est * 13n) / 10n + 50_000n;
}

export async function signTypedData(json) {
  const from = await connect();
  const n = await ensureChain();
  // the chain named inside the data must be the chain of this page's network, never one a server answer brought in
  // (internal review 22 Dec 2026 evening, W4: the multisig page took it from /multisig)
  let domainChain = null;
  try { domainChain = JSON.parse(json)?.domain?.chainId ?? null; } catch { throw new Error('The data to sign could not be read. Nothing was signed.'); }
  if (domainChain !== null && domainChain !== undefined && Number(domainChain) !== Number(n.chainId)) {
    throw new Error(`The data to sign names chain ${domainChain}, not ${n.name} (${n.chainId}). Nothing was signed.`);
  }
  return ask({ method: 'eth_signTypedData_v4', params: [from, json] });
}

export async function rpcCall(method, params = []) {
  if (!eth()) throw new Error(NO_WALLET);
  return ask({ method, params });
}

// The receipt is read from the public RPC of the network of the page, not through the wallet: switching network while
// waiting then no longer stalls the page (audit OYS-255). viaWallet: true is for a transaction on ANOTHER chain (bridge
// origin chain), where only the wallet knows the RPC. If the public RPC fails, the wallet is asked as before.
async function publicReceipt(url, hash) {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [hash] }) });
  if (!res.ok) throw new Error('rpc ' + res.status);
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || 'rpc error');
  return j.result;
}

export async function waitForReceipt(hash, { timeoutMs = 180000, intervalMs = 1500, isStopped, viaWallet = false, rpcUrl = null } = {}) {
  const end = Date.now() + timeoutMs;
  const cur = net.list && net.list.find((x) => x.key === net.key);
  // another chain: its own RPC (https only) when the page knows one, so a wallet switched back meanwhile cannot hide the receipt
  const url = viaWallet ? (/^https:\/\//.test(String(rpcUrl || '')) ? rpcUrl : null) : (cur ? (cur.publicRpcUrl || (cur.publicRpcUrls && cur.publicRpcUrls[0])) : null);
  while (Date.now() < end) {
    let r = null;
    if (url) r = await publicReceipt(url, hash).catch(() => undefined);
    if (r === undefined || !url) r = await ask({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null);
    if (r && r.blockNumber) return r;
    if (isStopped && isStopped()) return null;
    await new Promise((res) => setTimeout(res, intervalMs));
  }
  return null;
}

export function walletError(e) {
  if (!e) return 'Something went wrong.';
  if (e.code === 4001 || /User (rejected|denied)/i.test(e.message || '')) return 'You cancelled the request in your wallet.';
  if (e.code === -32002) return 'Your wallet already has a request from this site waiting. Open the wallet and answer it first.';
  // 4100 has two meanings: no permission for the account (wallets say it in many words), or a refusal with its own reason, which is shown
  if (e.code === 4100) return !e.message || /not connected|not been authori[sz]ed|unauthori[sz]ed|eth_requestAccounts/i.test(e.message) ? 'Your wallet did not allow this site to use the account. Open the wallet, connect this site with the account you want, then try again.' : e.message;
  return e.shortMessage || e.message || String(e);
}

// (no listener on window.ethereum here: watch() listens to the wallet in use only, audit 3 Dec 2026)

// Which wallet answers this page: OysBio Wallet says isOysBio on its provider (and, from a later release, its version).
// Names on Mainnet uses it to say when the free registration needs another wallet for now (review NR3-01).
export function walletKind() {
  let p = null;
  try { p = eth(); } catch { p = null; }
  if (!p) return null;
  return { oysbio: p.isOysBio === true, version: typeof p.version === 'string' ? p.version : '' };
}
