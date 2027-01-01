export const net = { key: '', path: '', api: '', list: [], appUrl: '', nftUrl: '', dexUrl: '', airdropUrl: '', explorerUrl: '', explorerPath: '' };

// Pages served on the app host (app.oys.bio) when the server has APP_URL; everything else is the explorer.
// Verify contract, network status and governance stay on the explorer.
export const APP_PAGES = new Set(['airdrop', 'trade', 'swap', 'bridge', 'market', 'liquidity', 'multisig', 'multisend', 'mining', 'earn', 'release', 'staking', 'faucet', 'privacy', 'private', 'private-pool', 'shielded', 'supply', 'create', 'docs', 'team', 'portfolio', 'revoke', 'chat', 'names', 'pay']);
// On the app host these are readable before a wallet is connected: the guide, the team, the bridge status, the supply and what the release
// contract does.
export const OPEN_PAGES = new Set(['airdrop', 'docs', 'team', 'bridge', 'revoke', 'names', 'release', 'pay', 'supply']);
export const needsWallet = (name) => APP_PAGES.has(name) && !OPEN_PAGES.has(name);
const sameHost = (url) => {
  try {
    return !!url && location.host === new URL(url).host;
  } catch {
    return false;
  }
};
export const onAppHost = () => sameHost(net.appUrl);
// The NFT market site (nft.oys.bio, NFT_URL on the server): its own pages, served by the same build.
export const onNftHost = () => sameHost(net.nftUrl);
// The exchange site (dex.oys.bio, DEX_URL on the server): Trade, Swap, Bridge and Liquidity.
export const DEX_PAGES = new Set(['trade', 'swap', 'bridge', 'liquidity']);
export const onDexHost = () => sameHost(net.dexUrl);
// The airdrop site (airdrop.oys.bio, AIRDROP_URL on the server): one site for both networks.
export const onAirdropHost = () => sameHost(net.airdropUrl);
// A page of the airdrop, from every other site.
export const airdropHref = (p = '/') => (net.airdropUrl ? new URL(net.airdropUrl).origin : 'https://airdrop.oys.bio') + p;
// A host that serves the tools of a network from another site (the app host, the NFT host, the DEX host): remote
// networks live under /<key>/ there and their pages read that network's explorer API.
export const onToolHost = () => onAppHost() || onNftHost() || onDexHost() || onAirdropHost();

export async function resolveNetwork() {
  let j = {};
  // The NFT, DEX and app hosts are told apart from the explorer only by this answer, so a failed read (a hiccup between the edge
  // and the server) is tried again before the page falls back to the explorer: 4 tries in about 2 s.
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch('/api/networks', { credentials: 'same-origin' });
      if (r.ok) {
        j = await r.json();
        break;
      }
    } catch {
    }
    if (i < 3) await new Promise((res) => setTimeout(res, 300 * 2 ** i));
  }
  net.list = j.networks || [];
  net.appUrl = j.appUrl || '';
  net.nftUrl = j.nftUrl || '';
  net.dexUrl = j.dexUrl || '';
  net.airdropUrl = j.airdropUrl || '';
  net.explorerUrl = j.explorerUrl || '';
  const app = sameHost(net.appUrl) || sameHost(net.nftUrl) || sameHost(net.dexUrl) || sameHost(net.airdropUrl);
  // Every network's explorer, and on the app host the path its tools live under: a remote network
  // (the testnet on another server) is served here under /<key>/ and its pages read the remote API.
  for (const n of net.list) {
    if (n.remote) n.explorer = n.path;
    else n.explorer = (app ? net.explorerUrl : '') + n.path;
    if (app && n.appPath) n.path = n.appPath;
  }
  const p = location.pathname;
  const hit =
    net.list.find((n) => n.path && n.path.startsWith('/') && (p === n.path || p.startsWith(n.path + '/'))) ||
    net.list.find((n) => !n.path);
  if (hit) {
    net.key = hit.key;
    net.path = hit.path;
    net.api = app && hit.api ? hit.api : '';
    if (app && hit.remote) {
      net.explorerUrl = hit.explorer;
      net.explorerPath = '';
    } else net.explorerPath = hit.path;
  }
  return net;
}

// The page of the human check (/join on the airdrop site) may load a script of Cloudflare, every other page none of another site (server.js
// JOIN_PAGE). That permission belongs to the page load, so the way in and the way out are always a full load, never a step inside the app.
export const wholeLoad = (to, from) => !!from.name && to.name !== from.name && (to.name === 'airdrop-join' || from.name === 'airdrop-join');

// The tasks of the airdrop are on the Testnet, whatever network this page shows: their API, and the address of a tool there.
const testnet = () => net.list.find((n) => n.testnet) || null;
export const tasksApi = () => {
  const n = testnet();
  return !n || n.key === net.key ? apiBase() : n.api || `${n.path}/api`;
};
export const testnetHref = (on, p) => {
  if (on === 'mail') return `https://email.oys.bio${p}`; // one for both networks
  const n = testnet(), site = on === 'dex' ? net.dexUrl : on === 'nft' ? net.nftUrl : '';
  if (!n) return net.path + p;
  if (on === 'app' && onAirdropHost()) return new URL(net.appUrl).origin + (n.remote ? `/${n.key}` : n.path) + p;
  if (!site) return n.path + (on === 'nft' && p === '/' ? '/market' : p);
  return new URL(site).origin + (n.remote ? `/${n.key}` : n.path) + p;
};

export const apiBase = () => net.api || net.path + '/api';
export const appBase = () => net.path + '/';
// A page on this network's explorer (from the app host the explorer is another site).
export const explorerHref = (p = '/') => (onToolHost() ? net.explorerUrl + net.explorerPath : net.path) + p;
// The NFT market (on the NFT host when there is one, else this site's old market page).
// A page of another site of this network (the NFT host, the DEX host): a remote network on this host is under /<key>/
// there too; else the path the server's URL carries.
const siteHref = (url, p) => {
  const u = new URL(url);
  const cur = net.list.find((n) => n.key === net.key);
  const prefix = cur && cur.remote ? '/' + cur.key : '';
  return u.origin + (prefix || u.pathname.replace(/\/$/, '')) + p;
};
export const nftHref = (p = '/') => (net.nftUrl ? siteHref(net.nftUrl, p) : net.path + (p === '/' ? '/market' : p));
// The exchange (on the DEX host when there is one, else this site's own pages).
export const dexHref = (p = '/swap') => (net.dexUrl ? siteHref(net.dexUrl, p) : net.path + p);
// The app host (tools) for this network; from the NFT or DEX host, the same network path there.
export const appHref = (p = '/') => {
  if (!net.appUrl) return net.path + p;
  const u = new URL(net.appUrl);
  return u.origin + (onNftHost() || onDexHost() || onAirdropHost() ? net.path : u.pathname.replace(/\/$/, '')) + p;
};
