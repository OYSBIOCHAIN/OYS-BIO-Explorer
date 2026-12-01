import { createApp } from 'vue';
import App from './App.vue';
import { makeRouter } from './router.js';
import { resolveNetwork, appBase, onNftHost } from './lib/net.js';
import './styles/app.css';
import './styles/oysbio.css';
import './styles/programs.css';
import './styles/apphost.css';
import './styles/dex.css';

if (location.hash.startsWith('#/')) {
  history.replaceState(null, '', location.pathname.replace(/\/+$/, '') + location.hash.slice(1));
}

resolveNetwork().then(async () => {
  // The NFT market site (nft.oys.bio) is its own small app in the same build.
  if (onNftHost()) {
    const [{ default: NftApp }, { makeNftRouter }] = await Promise.all([import('./nft/NftApp.vue'), import('./nft/router.js')]);
    document.documentElement.classList.add('nfthost');
    createApp(NftApp).use(makeNftRouter(appBase())).mount('#app');
    return;
  }
  createApp(App).use(makeRouter(appBase())).mount('#app');
});
