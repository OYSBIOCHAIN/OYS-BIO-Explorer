// The footer of every OysBio site: one map of links, words and addresses (28 December 2026).
// The same file lies in website/src/site/ (oys.bio, wallet, docs, faucet, status) and in explorer/web/src/lib/ (explorer,
// app, DEX, NFT); the mail login repeats its `line`. Change both copies together: the footer tests compare them.
// Only public pages belong here.

export const CHAIN = {
  mainnet: { id: 69797, name: 'OysBio Chain', symbol: 'OYS' },
  testnet: { id: 69798, name: 'OysBio Chain Testnet', symbol: 'tOYS' },
};

export const MAIL = { contact: 'admin@oys.bio', security: 'security@oys.bio' };

// The main slogan (decided 28 December 2026), always in exactly these words. The other places take it from here.
export const SLOGAN = '$OYS - Powering a healthier world';

// the logo in the footer leads here, on every site
export const HOME = 'https://oys.bio/';

// key: [name, address on Mainnet, address on Testnet]. One address: the same page serves both networks.
export const LINKS = {
  app: ['OysBio App', 'https://app.oys.bio/', 'https://app.oys.bio/testnet/'],
  wallet: ['Wallet', 'https://wallet.oys.bio/'],
  mail: ['Mail', 'https://email.oys.bio/'],
  dex: ['DEX', 'https://dex.oys.bio/', 'https://dex.oys.bio/testnet/'],
  nft: ['NFT market', 'https://nft.oys.bio/', 'https://nft.oys.bio/testnet/'],

  explorer: ['Explorer', 'https://explorer.oys.bio/', 'https://explorer-testnet.oys.bio/'],
  validators: ['Validators', 'https://explorer.oys.bio/validators', 'https://explorer-testnet.oys.bio/validators'],
  status: ['Status', 'https://status.oys.bio/'],
  faucet: ['Faucet', 'https://faucet.oys.bio/'],
  docs: ['Docs', 'https://docs.oys.bio/'],

  foundation: ['Foundation', 'https://foundation.oys.bio/'],
  security: ['Security', 'https://oys.bio/security'],
  addresses: ['Addresses', 'https://oys.bio/contracts'],
  announcements: ['News', 'https://oys.bio/announcements'],
  brand: ['Brand assets', 'https://oys.bio/brand-assets'],

  store: ['Chrome Web Store', 'https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc'],
  install: ['How to install', '#install'],
  vault: ['Quantum vault', '#vault'],
  privacy: ['Privacy policy', 'https://oys.bio/wallet-privacy'],
};

// The round buttons below the sentence: [name, address, drawing on a 24 x 24 field].
export const ICONS = [
  ['GitHub', 'https://github.com/OYSBIOCHAIN', '<path fill="currentColor" d="M12 1.8a10.2 10.2 0 0 0-3.2 19.9c.5.1.7-.2.7-.5v-1.9c-2.8.6-3.4-1.2-3.4-1.2-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.6 1 1.6 1 .9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.3-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .9-.3 2.8 1a9.7 9.7 0 0 1 5.2 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.7 5 .4.3.7.9.7 1.9v2.8c0 .3.2.6.7.5A10.2 10.2 0 0 0 12 1.8z"/>'],
  ['Medium', 'https://medium.com/@oysbiochain', '<g fill="currentColor"><ellipse cx="7.2" cy="12" rx="5.9" ry="6"/><ellipse cx="16.7" cy="12" rx="2.9" ry="5.6"/><ellipse cx="21.7" cy="12" rx="1.1" ry="5"/></g>'],
  ['Email ' + MAIL.contact, 'mailto:' + MAIL.contact, '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.8" width="19" height="14.4" rx="3"/><path d="m3.5 7.5 8.5 6 8.5-6"/></g>'],
];

// Three groups of five links. What is not here is one click away, in the menus and pages of the sites.
const GROUPS = {
  apps: ['Apps', ['app', 'wallet', 'mail', 'dex', 'nft']],
  walletPage: ['Wallet', ['store', 'install', 'vault', 'privacy', 'app']],
  network: ['Network', ['explorer', 'validators', 'status', 'faucet', 'docs']],
  oysbio: ['OysBio', ['foundation', 'security', 'addresses', 'announcements', 'brand']],
};

// one line under the login of email.oys.bio
export const LINE = ['oys.bio', 'explorer.oys.bio', 'docs.oys.bio'];

// apps: the first group; say: the sentence below the logo, in two lines. On oys.bio that sentence is the slogan; the other
// sites say there what they are and carry the slogan once, quietly, above the year.
export const SITES = {
  site: { apps: 'apps', say: ['$OYS - Powering a', 'healthier world'] },
  wallet: { apps: 'walletPage', say: ['Approve only', 'what you understand.'], note: 'The browser wallet for OysBio Chain and other EVM networks, made by the OysBio team.' },
  docs: { apps: 'apps', say: ['Documentation', 'for OysBio Chain.'] },
  faucet: { apps: 'apps', say: ['Test coins', 'for OysBio Chain Testnet.'], testnet: true },
  status: { apps: 'apps', say: ['Live status', 'of OysBio Chain.'] },
  explorer: { apps: 'apps', say: ['Block explorer', 'for OysBio Chain.'] },
  app: { apps: 'apps', say: ['Tools for OysBio Chain,', 'from your own wallet.'] },
  dex: { apps: 'apps', say: ['Trade, swap and bridge', 'from your own wallet.'] },
  nft: { apps: 'apps', say: ['The NFT market', 'of OysBio Chain.'] },
};

export const NOTE = {
  mainnet: 'OysBio Chain is an EVM-compatible Proof of Authority network. $OYS is its native coin, used for network fees and OysBio services.',
  testnet: `${CHAIN.testnet.name} is the public test network of OysBio Chain. Its coin, ${CHAIN.testnet.symbol}, has no value and the network may be reset.`,
};

export function footerGroups(site, { testnet = !!SITES[site].testnet } = {}) {
  return [SITES[site].apps, 'network', 'oysbio'].map((g) => ({
    key: g,
    label: GROUPS[g][0],
    links: GROUPS[g][1].map((k) => {
      const [name, main, test] = LINKS[k];
      return { key: k, name, href: (testnet && test) || main };
    }),
  }));
}
