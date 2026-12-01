// Routes of the NFT market site (nft.oys.bio). The server serves index.html for exactly these paths and sends any other
// to the app host or the explorer.
import { createRouter, createWebHistory } from 'vue-router';
import { siteName } from '../lib/store.js';
import { isStaleChunk, reloadOnce } from '../router.js';

const ADDR = '(0x[0-9a-fA-F]{40})';
const routes = [
  { path: '/', name: 'n-home', component: () => import('./pages/Home.vue'), meta: { title: '' } },
  { path: '/collections', name: 'n-collections', component: () => import('./pages/Collections.vue'), meta: { title: 'Collections' } },
  { path: `/collection/:addr${ADDR}`, name: 'n-collection', component: () => import('./pages/Collection.vue'), meta: { title: 'Collection' } },
  { path: `/item/:addr${ADDR}/:id(\\d{1,78})`, name: 'n-item', component: () => import('./pages/Item.vue'), meta: { title: 'NFT' } },
  { path: `/account/:addr${ADDR}?`, name: 'n-account', component: () => import('./pages/Account.vue'), meta: { title: 'Account' } },
  { path: '/activity', name: 'n-activity', component: () => import('./pages/Activity.vue'), meta: { title: 'Activity' } },
  { path: '/:rest(.*)*', name: 'n-notfound', component: () => import('./pages/NotFound.vue'), meta: { title: 'Not found' } },
];

export function makeNftRouter(base) {
  const router = createRouter({
    history: createWebHistory(base),
    routes,
    scrollBehavior(to, from, saved) {
      if (saved) return saved;
      if (to.path === from.path) return false;
      return { top: 0 };
    },
  });
  router.afterEach((to) => {
    const t = to.meta.title;
    document.title = t ? `${t} · ${siteName()}` : `${siteName()} · Buy and sell NFTs on OysBio Chain`;
  });
  router.onError((err, to) => {
    if (!isStaleChunk(err)) return;
    const href = to ? router.resolve(to).href : location.href;
    if (reloadOnce(href)) location.assign(href);
  });
  return router;
}
