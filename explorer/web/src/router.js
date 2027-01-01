import { siteName } from './lib/store.js';
import { createRouter, createWebHistory } from 'vue-router';
import { net, onAppHost, onDexHost, APP_PAGES, DEX_PAGES, needsWallet, wholeLoad, explorerHref, nftHref, dexHref, appHref, airdropHref } from './lib/net.js';
import { isTestnet } from './lib/store.js';
import { wallet } from './lib/wallet.js';
import { gateReady } from './lib/appgate.js';

const routes = [
  { path: '/', name: 'home', component: () => (onAppHost() ? import('./pages/AppHome.vue') : import('./pages/Home.vue')), meta: { title: '' } },
  { path: '/blocks', name: 'blocks', component: () => import('./pages/Blocks.vue'), meta: { title: 'Blocks' } },
  { path: '/txs', name: 'txs', component: () => import('./pages/Txs.vue'), meta: { title: 'Transactions' } },
  { path: '/pending', name: 'pending', component: () => import('./pages/Pending.vue'), meta: { title: 'Pending transactions' } },
  { path: '/tokens', name: 'tokens', component: () => import('./pages/Tokens.vue'), meta: { title: 'Tokens' } },
  { path: '/accounts', name: 'accounts', component: () => import('./pages/Accounts.vue'), meta: { title: 'Top accounts' } },
  { path: '/validators', name: 'validators', component: () => import('./pages/Validators.vue'), meta: { title: 'Validators' } },
  { path: '/contracts', name: 'contracts', component: () => import('./pages/Contracts.vue'), meta: { title: 'Verified contracts' } },
  { path: '/trade', name: 'trade', component: () => import('./pages/Trade.vue'), meta: { title: 'Trade' } },
  { path: '/swap', name: 'swap', component: () => import('./pages/Swap.vue'), meta: { title: 'Swap' } },
  { path: '/bridge', name: 'bridge', component: () => import('./pages/Bridge.vue'), meta: { title: 'Bridge' } },
  // the NFT market has its own site (nft.oys.bio) when the server names one; this page stays for a server without
  { path: '/market', name: 'market', component: () => import('./pages/Market.vue'), meta: { title: 'Market' }, beforeEnter: () => (net.nftUrl ? (location.assign(nftHref('/')), false) : true) },
  { path: '/liquidity', name: 'liquidity', component: () => import('./pages/Liquidity.vue'), meta: { title: 'Liquidity' } },
  { path: '/multisend', name: 'multisend', component: () => import('./pages/MultiSend.vue'), meta: { title: 'Multi-Send' } },
  { path: '/multisig/:safe(0x[0-9a-fA-F]{40})?', name: 'multisig', component: () => import('./pages/MultiSig.vue'), meta: { title: 'Multisig' } },
  { path: '/faucet', name: 'faucet', component: () => import('./pages/Faucet.vue'), meta: { title: 'Faucet' } },
  { path: '/staking', name: 'staking', component: () => import('./pages/Staking.vue'), meta: { title: 'Validator staking' } },
  { path: '/earn', name: 'earn', component: () => import('./pages/Earn.vue'), meta: { title: 'Stake & earn' } },
  // the airdrop has its own site
  { path: '/airdrop/:rest(join)?', name: 'airdrop', component: () => import('./pages/NotFound.vue'), beforeEnter: (to) => { location.assign(airdropHref((to.params.rest ? '/join' : '/') + to.fullPath.slice(to.path.length))); return false; } },
  { path: '/release', name: 'release', component: () => import('./pages/Release.vue'), meta: { title: 'Token release' } },
  { path: '/chat', name: 'chat', component: () => import('./pages/Chat.vue'), meta: { title: 'Chat' } },
  { path: '/portfolio', name: 'portfolio', component: () => import('./pages/Portfolio.vue'), meta: { title: 'Portfolio' } },
  { path: '/stats', name: 'stats', component: () => import('./pages/Stats.vue'), meta: { title: 'Chain statistics' } },
  { path: '/revoke', name: 'revoke', component: () => import('./pages/Revoke.vue'), meta: { title: 'Token approvals' } },
  { path: '/names', name: 'names', component: () => import('./pages/Names.vue'), meta: { title: 'Wallet names' } },
  { path: '/pay', name: 'pay', component: () => import('./pages/Pay.vue'), meta: { title: 'Payment request' } },
  { path: '/docs/:doc?', name: 'docs', component: () => import('./pages/AppDocs.vue'), meta: { title: 'Docs' } },
  { path: '/team', name: 'team', component: () => import('./pages/Team.vue'), meta: { title: 'Team' } },
  { path: '/create', name: 'create', component: () => import('./pages/Create.vue'), meta: { title: 'Create' } },
  // mining on the Testnet belongs to the airdrop site since 1 January 2027; /mining?more keeps the boosters and the figures of the contract
  { path: '/mining', name: 'mining', component: () => import('./pages/Mining.vue'), meta: { title: 'Mining' }, beforeEnter: (to) => { if (!isTestnet() || 'more' in to.query) return true; location.assign(airdropHref('/mining')); return false; } },
  { path: '/privacy', name: 'privacy', component: () => import('./pages/Privacy.vue'), meta: { title: 'Privacy pool' } },
  // Private transactions signed by the validators, on the Testnet. On Mainnet /private stays what it was, and the page of
  // the privacy pool (send, swap, bridge) is at /private/pool on both; old links to its tabs still lead there.
  { path: '/private', name: 'private', component: () => (isTestnet() ? import('./pages/PrivateSend.vue') : import('./pages/Private.vue')), meta: { title: 'Send privately' }, beforeEnter: (to) => (isTestnet() && ['swap', 'bridge'].includes(to.query.tab) ? { path: '/private/pool', query: to.query } : true) },
  { path: '/private/pool', name: 'private-pool', component: () => import('./pages/Private.vue'), meta: { title: 'Private swap and bridge' } },
  { path: '/private/balance', redirect: '/private' },
  { path: '/status', name: 'status', component: () => import('./pages/Status.vue'), meta: { title: 'Network status' } },
  { path: '/governance', name: 'governance', component: () => import('./pages/Governance.vue'), meta: { title: 'Governance' } },
  { path: '/supply', name: 'supply', component: () => import('./pages/Supply.vue'), meta: { title: 'Supply & unlocks' } },
  { path: '/developers/:doc?', name: 'developers', component: () => import('./pages/Developers.vue'), meta: { title: 'Developers' } },
  { path: '/verify', name: 'verify', component: () => import('./pages/Verify.vue'), meta: { title: 'Verify contract' } },
  { path: '/block/:id', name: 'block', component: () => import('./pages/Block.vue'), meta: { title: 'Block' } },
  { path: '/tx/:hash', name: 'tx', component: () => import('./pages/Tx.vue'), meta: { title: 'Transaction' } },
  { path: '/address/:addr', name: 'address', component: () => import('./pages/Address.vue'), meta: { title: 'Address' } },
  { path: '/token/:addr', name: 'token', component: () => import('./pages/Token.vue'), meta: { title: 'Token' } },
  { path: '/:rest(.*)*', name: 'notfound', component: () => import('./pages/NotFound.vue'), meta: { title: 'Not found' } },
];

export function isStaleChunk(err) {
  const m = String((err && err.message) || err || '');
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading chunk .* failed/i.test(m);
}
export function reloadOnce(href) {
  const key = 'oys-stale-reload';
  try {
    const last = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (last && last.href === href && Date.now() - last.at < 60000) return false;
    sessionStorage.setItem(key, JSON.stringify({ href, at: Date.now() }));
  } catch {  }
  return true;
}

export function makeRouter(base) {
  const router = createRouter({
    history: createWebHistory(base),
    routes,
    scrollBehavior(to, from, saved) {
      if (saved) return saved;
      // an address like /docs/dex#bridge opens at that heading (its scroll-margin keeps it below the header)
      const mark = /^#[a-z0-9][\w-]*$/i.test(to.hash) && to.fullPath !== from.fullPath && document.getElementById(to.hash.slice(1));
      if (mark) {
        mark.scrollIntoView();
        // what arrives after that (the web font, a table) moves the text above the heading: stay at the heading for a moment, unless the reader does something
        const settle = new ResizeObserver(() => { if (mark.isConnected) mark.scrollIntoView(); });
        const acts = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        const leave = () => { settle.disconnect(); for (const a of acts) removeEventListener(a, leave, true); };
        for (const a of acts) addEventListener(a, leave, { capture: true, passive: true });
        settle.observe(document.body);
        setTimeout(leave, 3000);
        return false;
      }
      if (to.path === from.path) {
        // the next page of a list begins at the top of that list, not at the buttons below it
        const list = to.query.page !== from.query.page && document.querySelector('main .pager')?.closest('.card');
        return list && list.getBoundingClientRect().top < 0 ? { el: list, top: 100 } : false;
      }
      return { top: 0 };
    },
  });
  router.beforeEach((to, from) => {
    if (!wholeLoad(to, from)) return true;
    location.assign(router.resolve(to).href);
    return false;
  });
  // With an app host (APP_URL on the server): app pages live there, every other page on the explorer.
  router.beforeEach(async (to) => {
    if (!net.explorerUrl) return true;
    // The DEX host (DEX_URL on the server): Trade, Swap, Bridge and Liquidity, Swap as its home; the app's tools are
    // on the app host and every other page on the explorer. Elsewhere the exchange pages go to the DEX host.
    if (onDexHost()) {
      if (to.name === 'home') return { name: 'swap', query: to.query, hash: to.hash };
      if (DEX_PAGES.has(to.name)) return true;
      location.assign(to.name === 'market' && net.nftUrl ? nftHref('/') : net.appUrl && APP_PAGES.has(to.name) ? appHref(to.fullPath) : explorerHref(to.fullPath));
      return false;
    }
    if (net.dexUrl && DEX_PAGES.has(to.name)) {
      location.assign(dexHref(to.fullPath));
      return false;
    }
    if (!net.appUrl) return true;
    const onApp = onAppHost();
    if (!(APP_PAGES.has(to.name) === onApp || (onApp && to.name === 'home'))) {
      location.assign(onApp ? explorerHref(to.fullPath) : net.appUrl + net.path + to.fullPath);
      return false;
    }
    // App host: the apps open only with a connected wallet; otherwise the home page asks to connect
    // and comes back here afterwards.
    if (onApp && needsWallet(to.name)) {
      await gateReady();
      if (!wallet.account) return { name: 'home', query: { next: to.fullPath } };
    }
    return true;
  });
  router.afterEach((to) => {
    const t = to.meta.title;
    document.title = t ? `${t} · ${siteName()}` : siteName();
  });
  router.onError((err, to) => {
    if (!isStaleChunk(err)) return;
    const href = to ? router.resolve(to).href : location.href;
    if (reloadOnce(href)) location.assign(href);
  });
  return router;
}
