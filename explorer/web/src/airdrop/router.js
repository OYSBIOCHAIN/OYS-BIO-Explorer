// Routes of the airdrop site (airdrop.oys.bio). The server serves index.html for exactly these paths (server.js AIRDROP_PAGE) and sends
// any other to the app host or the explorer.
import { createRouter, createWebHistory } from 'vue-router';
import { isStaleChunk, reloadOnce } from '../router.js';
import { wholeLoad } from '../lib/net.js';

const routes = [
  { path: '/', name: 'a-home', component: () => import('./pages/Home.vue'), meta: { title: '' } },
  { path: '/tasks', name: 'a-tasks', component: () => import('./pages/Tasks.vue'), meta: { title: 'Tasks' } },
  { path: '/mining', name: 'a-mining', component: () => import('./pages/Mining.vue'), meta: { title: 'Mining' } },
  { path: '/leaderboard', name: 'a-board', component: () => import('./pages/Leaderboard.vue'), meta: { title: 'Leaderboard' } },
  { path: '/points', name: 'a-points', component: () => import('./pages/Points.vue'), meta: { title: 'Your points' } },
  { path: '/rules', name: 'a-rules', component: () => import('./pages/Rules.vue'), meta: { title: 'Rules' } },
  // the human check: opened and left with a full page load, because only this page may run the script of Cloudflare
  { path: '/join', name: 'airdrop-join', component: () => import('../pages/AirdropJoin.vue'), meta: { title: 'Human check' } },
  { path: '/:rest(.*)*', name: 'a-notfound', component: () => import('./pages/NotFound.vue'), meta: { title: 'Not found' } },
];

export function makeAirdropRouter() {
  const router = createRouter({
    history: createWebHistory('/'),
    routes,
    scrollBehavior(to, from, saved) {
      if (saved) return saved;
      if (to.hash) return { el: to.hash, top: 100 };
      return to.path === from.path ? false : { top: 0 };
    },
  });
  router.beforeEach((to, from) => {
    if (!wholeLoad(to, from)) return true;
    location.assign(router.resolve(to).href);
    return false;
  });
  router.afterEach((to) => { document.title = to.meta.title ? `${to.meta.title} · OysBio Airdrop` : 'OysBio Airdrop'; });
  router.onError((err, to) => { if (isStaleChunk(err) && reloadOnce(to.fullPath)) location.assign(to.fullPath); });
  return router;
}
