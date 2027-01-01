import { createApp } from 'vue';
import { Spot } from './components/Ui.js';
import App from './App.vue';
import { makeRouter } from './router.js';
import { resolveNetwork, appBase, onAirdropHost, onNftHost, onToolHost } from './lib/net.js';
import { useSeo } from './lib/seo.js';
import { arrowKeys } from './lib/arrow-keys.js';
import './styles/fonts.css';
import './styles/app.css';
import './styles/oysbio.css';
import './styles/programs.css';
import './styles/apphost.css';
import './styles/dex.css';
import './styles/night.css';

if (location.hash.startsWith('#/')) {
  history.replaceState(null, '', location.pathname.replace(/\/+$/, '') + location.hash.slice(1));
}

// Back and forward: the page comes back where it was left. The rows of a page come from the API a moment after it opens, so the
// saved place is given once the page is tall enough to hold it (at most 1.2 seconds later), not before.
function keepPlace(router) {
  const own = router.options.scrollBehavior;
  router.options.scrollBehavior = (to, from, saved) => {
    if (!saved || !own) return own ? own(to, from, saved) : false;
    return new Promise((done) => {
      const t0 = performance.now(), el = document.scrollingElement || document.documentElement;
      const wait = () => (el.scrollHeight >= saved.top + window.innerHeight || performance.now() - t0 > 1200 ? done(own(to, from, saved)) : requestAnimationFrame(wait));
      wait();
    });
  };
  // after the first page, a new page fades in (night.css, html.moved); the first paint is never held back
  router.afterEach((to, from) => { if (from.matched.length && to.path !== from.path) document.documentElement.classList.add('moved'); });
  return router;
}

arrowKeys();
resolveNetwork().then(async () => {
  // app, dex, nft and airdrop: an error there offers a reload, not the explorer's search
  if (onToolHost()) document.documentElement.dataset.site = 'tool';
  // The NFT market site (nft.oys.bio) is its own small app in the same build.
  if (onNftHost()) {
    const [{ default: NftApp }, { makeNftRouter }] = await Promise.all([import('./nft/NftApp.vue'), import('./nft/router.js')]);
    // the same shell as the app and the DEX (apphost), with the market's own pages (nfthost)
    document.documentElement.classList.add('apphost', 'nfthost');
    createApp(NftApp).component('Spot', Spot).use(useSeo(keepPlace(makeNftRouter(appBase())))).mount('#app');
    return;
  }
  // So is the airdrop (airdrop.oys.bio).
  if (onAirdropHost()) {
    const [{ default: AirdropApp }, { makeAirdropRouter }] = await Promise.all([import('./airdrop/AirdropApp.vue'), import('./airdrop/router.js')]);
    document.documentElement.classList.add('apphost', 'airhost');
    createApp(AirdropApp).component('Spot', Spot).use(useSeo(keepPlace(makeAirdropRouter()))).mount('#app');
    return;
  }
  const router = makeRouter(appBase());
  // Private transactions version 2 (Testnet). Added here because router.js stays frozen with version 1.
  router.addRoute({ path: '/shielded', name: 'shielded', component: () => import('./pages/Shielded.vue'), meta: { title: 'Private transfers' } });
  createApp(App).component('Spot', Spot).use(useSeo(keepPlace(router))).mount('#app');
});

// Installable on phones, tablets and computers. public/sw.js keeps only the built files and an offline page; balances,
// transactions and every other answer of the API always come from the network.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol === 'https:') {
  // the build mark (the hash in the name of this built script) names the worker's store, so a new build has a new store
  const build = (String(import.meta.url).match(/-([A-Za-z0-9_-]{8,})\.js(?:$|\?)/) || [])[1] || '';
  addEventListener('load', () => navigator.serviceWorker.register(build ? `/sw.js?v=${build}` : '/sw.js', { scope: '/' }).catch(() => {}));
}
