// The airdrop on its page: the plan that stands still (payments, pots, tasks) and the small sums the page makes with the answers of
// GET /api/tasks. The engine is explorer/lib/tasks.js with chain/testnet/airdrop-tasks.json; test/airdrop-page.test.mjs holds the figures
// here against that file and against the payments of the contract (chain/mainnet/airdrop.json), so the page still tells the plan when the
// server does not answer.
const DAY = 86400;
export const ALL = 3_000_000, MAINNET = 1_000_000; // the whole airdrop, and its part for tasks on Mainnet: payments 7 and 8 of the contract
export const TOTAL = 2_000_000, COIN = 50_000; // one coin of the drawing stands for 50,000 OYS
export const SEASON = { from: 1801440000, to: 1811808000 }; // 1 February 2027 to the end of 31 May 2027, UTC
export const LISTING = Date.UTC(2027, 6, 1) / 1000; // planned
// day after the listing, and the whole amount of that payment
export const PAYMENTS = [[0, 300_000], [92, 200_000], [184, 250_000], [366, 250_000], [540, 500_000], [630, 500_000]]
  .map(([day, oys]) => ({ day, oys, at: LISTING + day * DAY, coins: oys / COIN }));
export const EARLY = 10_000; // places
export const LIMITS = { perInvite: 4 };
export const POTS = [
  { key: 'testing', oys: 1_000_000, title: 'Testing', text: 'Weeks of use and single tasks on the Testnet' },
  { key: 'mining', oys: 270_000, title: 'Testnet mining', text: 'Days of mining, at most five a week' },
  { key: 'invite', oys: 230_000, title: 'Influencers and invitations', text: 'At most 4 OYS for each person you bring who takes part, the quarter for GHAI included' },
  { key: 'contributor', oys: 200_000, title: 'Contributors', text: 'Work that helps OysBio, looked at one by one' },
  { key: 'early', oys: 130_000, title: 'Early people', text: 'The first 10,000 with the Early role' },
  { key: 'discord', oys: 100_000, title: 'Discord', text: 'Posts, memes and articles, and help in our community' },
  { key: 'mainnet', oys: 70_000, title: 'Use of Mainnet', text: 'Weeks with OysBio products on Mainnet, until 31 May 2027. A small part of the 2,000,000, apart from the Mainnet tasks that come later' },
];
// `name` is the product in the answers of the API, `on` the site it opens on
export const WEEKLY = [
  { key: 'swap', name: 'Swap', title: 'Swap', text: 'Change test coins into test dollars, or back', on: 'dex', path: '/swap' },
  { key: 'liquidity', name: 'Liquidity', title: 'Liquidity', text: 'Put two coins into a pool, or take them out', on: 'dex', path: '/liquidity' },
  { key: 'market', name: 'NFT market', title: 'NFT market', text: 'List an NFT or buy one', on: 'nft', path: '/' },
  { key: 'earn', name: 'Staking', title: 'Staking', text: 'Stake test OYS, or take them out again', on: 'app', path: '/earn' },
  { key: 'chat', name: 'Chat', title: 'Chat', text: 'Write a message that your own wallet sends', on: 'app', path: '/chat' },
  { key: 'multisend', name: 'Multi-Send', title: 'Multi-Send', text: 'Pay several addresses at once', on: 'app', path: '/multisend' },
  { key: 'bridge', name: 'Bridge', title: 'Bridge', text: 'Send something from the Testnet to Sepolia', on: 'dex', path: '/bridge' },
];
export const ONCE = [
  { key: 'token', task: 'token', title: 'Create a token', text: 'Or an NFT collection, in the Studio', on: 'app', path: '/create' },
  { key: 'bridge', task: 'bridge', title: 'Use the bridge', text: 'The first time, from the Testnet to Sepolia', on: 'dex', path: '/bridge' },
  { key: 'multisig', task: 'multisig', title: 'Create a multisig', text: 'A wallet that needs several approvals', on: 'app', path: '/multisig' },
  { key: 'names', task: 'name', title: 'Take a wallet name', text: 'The first one is free', on: 'app', path: '/names' },
  { key: 'mail', task: 'mail', title: 'Create a mail address', text: 'At OysBio Mail, with a name on Mainnet. The first name is free', on: 'mail', path: '/' },
];
export const RULES = { daysPerWeek: 2, base: 10, perProduct: 5, maxProducts: 6, streakStep: 0.1, miningDays: 5, weeks: 17, checkDays: 30, checkGrace: 7, checks: 4, once: { name: 5, token: 20, bridge: 20, multisig: 20, mail: 5 } };

export const isAddress = (a) => /^0x[0-9a-f]{40}$/i.test(String(a || '').trim()) && !/^0x0{40}$/.test(String(a).trim());
/** An invitation code as it stands in ?i=, or '' when it cannot be one. */
export const codeOf = (q) => { const c = String(Array.isArray(q) ? q[0] : q || '').trim().toUpperCase(); return /^[A-Z0-9]{6,12}$/.test(c) ? c : ''; };
/** What the page of the human check needs, in the part of the address after #: it is never sent to a server and stands in no log. */
export const joinHash = (address, invite = '') => `#a=${String(address).trim()}${invite ? `&i=${invite}` : ''}`;
export function readJoinHash(hash) {
  const q = new URLSearchParams(String(hash || '').replace(/^#/, '')), a = q.get('a') || '';
  return { address: isAddress(a) ? a : '', invite: codeOf(q.get('i')) };
}

/** The months of the human check: when each begins and ends, until when it can be done, and how it stands. A month that was over before
 *  the person joined is nothing they missed. */
export function months(season, rules, done, now, joined = 0) {
  return Array.from({ length: rules.checks }, (_, i) => {
    const from = season.from + i * rules.checkDays * DAY, to = i === rules.checks - 1 ? season.to : from + rules.checkDays * DAY, until = to + rules.checkGrace * DAY;
    const state = done.includes(i) ? 'done' : now < from && i > 0 ? 'later' : now < until ? 'open' : joined >= to ? 'none' : 'missed';
    return { i, from, to, until, state };
  });
}
/** Every week of the season as a block: points (0 to 1 of the best week so far), or only begun, or still to come. */
export function weekBlocks(row, weeks) {
  const by = new Map(row.weeks.map((w) => [w.week, w])), best = Math.max(1, ...row.weeks.map((w) => w.points));
  return Array.from({ length: weeks }, (_, i) => {
    const w = by.get(i), points = (w && w.points) || 0;
    return { i, points, share: points / best, begun: !!w && !points && (w.days > 0 || w.mined > 0), now: row.week === i, past: row.week != null && i < row.week };
  });
}
