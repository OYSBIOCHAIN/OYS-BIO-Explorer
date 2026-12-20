import { createApp } from 'vue';
import App from './App.vue';
import { makeRouter } from './router.js';
import { resolveNetwork, appBase, onNftHost, onToolHost } from './lib/net.js';
import './styles/app.css';
import './styles/oysbio.css';
import './styles/programs.css';
import './styles/apphost.css';
import './styles/dex.css';
import './styles/night.css';

if (location.hash.startsWith('#/')) {
  history.replaceState(null, '', location.pathname.replace(/\/+$/, '') + location.hash.slice(1));
}

resolveNetwork().then(async () => {
  // app, dex and nft: an error there offers a reload, not the explorer's search
  if (onToolHost()) document.documentElement.dataset.site = 'tool';
  // The NFT market site (nft.oys.bio) is its own small app in the same build.
  if (onNftHost()) {
    const [{ default: NftApp }, { makeNftRouter }] = await Promise.all([import('./nft/NftApp.vue'), import('./nft/router.js')]);
    // the same shell as the app and the DEX (apphost), with the market's own pages (nfthost)
    document.documentElement.classList.add('apphost', 'nfthost');
    createApp(NftApp).use(makeNftRouter(appBase())).mount('#app');
    return;
  }
  const router = makeRouter(appBase());
  // Private transactions version 2 (Testnet). Added here because router.js is frozen with version 1 (audit/private-tx-20261214/freeze.txt).
  router.addRoute({ path: '/shielded', name: 'shielded', component: () => import('./pages/Shielded.vue'), meta: { title: 'Private transfers' } });
  createApp(App).use(router).mount('#app');
});

// Installable on phones, tablets and computers (21 December 2026). public/sw.js keeps only the built files and an offline
// page; balances, transactions and every other answer of the API always come from the network.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}));
}
