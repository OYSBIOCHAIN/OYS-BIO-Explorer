// The footer of every OysBio site: one map of links, words and addresses.
// The same file lies in website/src/site/ (oys.bio, wallet, docs, faucet, status) and in explorer/web/src/lib/ (explorer, app,
// DEX, NFT, airdrop); the mail login repeats its `line`. Change both copies together: the footer tests compare them.
// Only public pages belong here.

export const CHAIN = {
  mainnet: { id: 69797, name: 'OysBio Chain', symbol: 'OYS' },
  testnet: { id: 69798, name: 'OysBio Chain Testnet', symbol: 'tOYS' },
};

export const MAIL = { contact: 'admin@oys.bio', security: 'security@oys.bio' };

// The main slogan, always in exactly these words. The other places take it from here.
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
  ['X', 'https://x.com/OysBioChain', '<path fill="currentColor" transform="translate(1.8 1.8) scale(.85)" d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>'],
  ['Discord', 'https://discord.gg/TuqUzj28V4', '<path fill="currentColor" d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189z"/>'],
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
  airdrop: { apps: 'apps', say: ['3,000,000 OYS for people', 'who use OysBio.'] },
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
