// Guided tours of the app host: a spotlight walks through the parts of a page, one short step at a time.
// Steps point at elements with a data-tour attribute; a step whose element is missing is skipped.
import { reactive } from 'vue';

export const TOURS = {
  home: {
    route: '/',
    steps: [
      { at: 'hero', title: 'Welcome to OysBio App', text: 'Create tokens and NFTs, stake, mine and send OYS. Everything runs from your own wallet; nothing moves unless you confirm it there.' },
      { at: 'network', title: 'Mainnet or testnet', text: 'Switch networks here. On the testnet the coins are free test coins, so it is the place to try everything first.' },
      { at: 'gate', title: 'Connect your wallet', text: 'The apps open once a wallet is connected. Connecting only shares your address: it signs nothing and costs no fee.' },
      { at: 'reach', title: 'Chat, mail and payments', text: 'One free name for your wallet is your chat name, your email address and the name people pay.' },
      { at: 'apps', title: 'Every app, one wallet', text: 'Stake & earn, mining, multisig, Multi-Send and validator staking, with their rates, limits and dates. They are read from the contracts, and planned ones are marked. They open once your wallet is connected.' },
      { at: 'studio', title: 'Create without code', text: 'Make your own token, meme coin, NFT collection or token lock. The explorer verifies it automatically.' },
      { at: 'learn', title: 'Help is always here', text: 'The docs explain every feature step by step. Start this tour again any time with the ? button at the top.' },
    ],
  },
  create: {
    route: '/create',
    steps: [
      { at: 'create-kinds', title: 'Pick what to make', text: 'A token, a meme coin, an NFT collection, NFTs for your collection, or a token lock.' },
      { at: 'create-form', title: 'Fill in the details', text: 'Name, symbol, supply, pictures. Anything missing or not allowed is listed before you can continue.' },
      { at: 'create-preview', title: 'Check the preview', text: 'This is what you will get, with the network, the owner and how many wallet confirmations it takes.' },
      { at: 'create-go', title: 'Create it', text: 'Your wallet asks you to confirm. Seconds later the contract is live and verified on the explorer.' },
      { at: 'create-mine', title: 'Your contracts', text: 'Everything this wallet made is listed here, with shortcuts to add NFTs, release a lock or open the explorer.' },
    ],
  },
};

// Pages without a tour open the matching part of the docs from the ? button.
export const DOC_FOR = { airdrop: 'testnet', trade: 'dex', swap: 'dex', liquidity: 'dex', market: 'dex', bridge: 'dex', earn: 'earn', release: 'earn', mining: 'mining', staking: 'staking', multisig: 'multisig', multisend: 'multisend', supply: 'supply', names: 'names', pay: 'payments', faucet: 'testnet', privacy: 'testnet', private: 'private', shielded: 'private', 'private-pool': 'testnet', docs: 'start', team: 'start' };

export const tour = reactive({ name: '', step: 0, active: false });
const SEEN = 'oys_tour_seen';
export const tourSeen = () => {
  try {
    return localStorage.getItem(SEEN) === '1';
  } catch {
    return true;
  }
};
export const markSeen = () => {
  try {
    localStorage.setItem(SEEN, '1');
  } catch {
  }
};

export async function startTour(name, router) {
  const t = TOURS[name];
  if (!t) return;
  if (router && router.currentRoute.value.path !== t.route) {
    await router.push(t.route);
    await new Promise((r) => setTimeout(r, 450));
  }
  window.scrollTo({ top: 0 });
  Object.assign(tour, { name, step: 0, active: true });
}
export function endTour() {
  tour.active = false;
  markSeen();
}
