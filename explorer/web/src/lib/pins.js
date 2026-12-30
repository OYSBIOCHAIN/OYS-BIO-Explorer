// Contract addresses built into the page, per chain ID, for the features where the page sends funds to a contract that the
// explorer API names: the privacy pool and OysBio Intents (both Testnet only).
//
// Why: on app.oys.bio/testnet the page is served by one server and the testnet API by another. The page recomputes every deposit
// address from its terms; with these values a server that answers with another factory, ledger or pool is refused instead of
// trusted. They must equal chain/<network>/contracts.json: explorer/test/pins.test.mjs fails when they drift apart, so a new
// deployment updates this file in the same change.
export const PINS = {
  69798: {
    privacy: {
      entrypoint: '0xfb75741be7cc9acaf90a26c19b837a6c9923a0a6',
      pool: '0x50031c60d3ecebba9fbd9bce1a9be4eceb3b678f',
      scope: '0x180b4ae84a293bd79cfe156c5ae243c068aac132ad21bb567ca6cb90df0fe115',
    },
    // router mode: deposit addresses swap through the OysBio DeFi pools (no solver inventory); this factory answers only to the
    // OysBio relayer key
    intents: {
      mode: 'router',
      deposits: '0xa49582aabd5ef4124bc058aa4a7e9d72df6fdd34',
      router: '0xe685e20e8565891f4dd34823c32005df10e7b945',
      wrappedNative: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68',
      route: '0xa44cce36aa09a9a077709e0b7562807c53d9dfe5',
      destination: 11155111,
    },
    // earlier deployments (solver mode, router mode): their deposit addresses are still the depositors of what they shielded, so
    // the page recognises them when a deposit is taken back
    intentsLegacy: [
      { verifier: '0x6d46e0a38282fa3051221d63fd9216891cf17ea1', deposits: '0x9f6800c77850b4b4454d4dae5568ceb006311aa5' },
      { mode: 'router', router: '0xe685e20e8565891f4dd34823c32005df10e7b945', wrappedNative: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68', deposits: '0x4d07dee542ff60b877c2a182ad5f0252f4d3392e' },
    ],
  },
  // Mainnet: the private bridge between other chains through Intents (not into or out of OysBio Chain). The page checks every
  // signed quote against these values: the service, the asset of each choice, the confidential swap and OysBio's fee and where it
  // goes. The service address and the asset ids are kept as their SHA-256: the page hashes what the server names and compares.
  69797: {
    xchain: {
      apiHash: '686dcc6a8c253b43508d92535a410cd04a649f2c90a2a51e13976f8c8ff88169',
      // the ed25519 key that signs the quotes, as hex
      managerKey: '0cb7e949e3871ecf284a50b8e774ab29b3f7b2363e398cef1df2e94457b7e943',
      confidentiality: 'advanced',
      feeBps: 200,
      feeRecipient: '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c',
      assetHashes: {
        'base-eth': '2a7e0d7678dca5c75fbc71140efc4e10287ab5900fa7d6a76c7273a155a8da45',
        'base-usdc': '17f20d7bf554a81381e595cbdb490b95df7a5263e68dea80e7a4a62d0b004b37',
        'eth-eth': '902891e5e6b83de6e89d622df3a172daf172e726457e6c84917c97a713c673c3',
        'eth-usdc': '0bb15cc17fc82bc36a186dd47281ab90d728a2d991ffa91527a3fd0946015700',
        'eth-usdt': 'd1dd06fb997a7ea3e52e695cbe4fb91ea0aea6359235163fea8f5d04e3d6209e',
        'arb-eth': 'ccf2cc94e58a732ca5bd124b712351699186f547805f3d489501bf2f543b7053',
        'hood-eth': 'd861ea1c9873049e72032789f2d65babf7293f1cfeeb0e7b88f45f83b000c745',
        'bsc-bnb': '0f77fd00f8bb8ff379668dcedd437853f6386facb84da6edc71497281a4d9997',
        sol: 'cd04652a3c304e3584c77a065539677013d026665ecffedb5d78ab7ef459c7fc',
        'sol-usdc': 'a826a78d769971e460e3fca9bf7eabca5f3f4dfd84a8d281b8f334bb0660a149',
        'tron-usdt': '7dae9fda668e632982deb362706ff1bb11ebe8cb81fae9adac3ae3cbfc1ff93f',
        doge: 'a5439d4e369f7bd20699202650add27ad0e586f284c7860b00d0b6b10de9b734',
      },
      // the token contracts a wallet pays on EVM chains (the page sends them, so it must know them itself)
      tokens: {
        'base-usdc': '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        'eth-usdc': '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        'eth-usdt': '0xdac17f958d2ee523a2206206994597c13d831ec7',
      },
      // The standard bridge: a smart router that asks Relay, Across, deBridge and Intents and lets the user compare what arrives,
      // the cost and the time (lib/smart-bridge.js). OysBio's 2% goes to the same vault through each router's own fee field. The
      // page sends a wallet transaction only to these contracts (Relay's /chains, Across's /suggested-fees and Blockscout's
      // verified SpokePoolPeriphery, deBridge's deployed-contracts page); approvals are for the exact amount.
      standard: {
        feeBps: 200,
        feeRecipient: '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c',
        maxLossBps: 500,
        relay: { api: 'https://api.relay.link', contracts: ['0x4cd00e387622c35bddb9b4c962c136462338bc31'] },
        across: {
          api: 'https://app.across.to/api',
          // SpokePoolPeriphery (the same address on every chain), then each chain's SpokePool
          contracts: {
            1: ['0x97ccdbea4632140639ad5ea9b944aa034eb15fd4', '0x5c7bcd6e7de5423a257d81b442095a1a6ced35c5'],
            8453: ['0x97ccdbea4632140639ad5ea9b944aa034eb15fd4', '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64'],
            42161: ['0x97ccdbea4632140639ad5ea9b944aa034eb15fd4', '0xe35e9842fceaca96570b734083f4a58e8f7c5f2a'],
            56: ['0x97ccdbea4632140639ad5ea9b944aa034eb15fd4', '0x4e8e101924ede233c13e2d8622dc8aed2872d505'],
            4663: ['0x97ccdbea4632140639ad5ea9b944aa034eb15fd4', '0xd29c85f15df544ba632c9e25829fd29d767d7978'],
          },
        },
        // DlnSource and DeBridgeRouter, the same on every EVM chain
        // maxFixFee: the most deBridge's fixed protocol fee may be, per origin chain, in the coin's smallest unit (several times
        // its published fee of about 0.001 ETH or 0.005 BNB); a quote with more is refused
        debridge: {
          api: 'https://dln.debridge.finance/v1.0',
          contracts: ['0xef4fb24ad0916217251f553c0596f8edc630eb66', '0x663dc15d3c1ac63ff12e45ab68fea3f0a883c251'],
          maxFixFee: { 1: '5000000000000000', 8453: '5000000000000000', 42161: '5000000000000000', 4663: '5000000000000000', 56: '25000000000000000' },
        },
        // per asset: the EVM chain and token the wallet pays (token null = the coin), and each router's chain id and
        // currency; a router missing from an asset does not carry it
        assets: {
          'base-eth': { chainId: 8453, token: null, relay: [8453, '0x0000000000000000000000000000000000000000'], across: [8453, '0x0000000000000000000000000000000000000000'], debridge: [8453, '0x0000000000000000000000000000000000000000'] },
          'base-usdc': { chainId: 8453, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', relay: [8453, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'], across: [8453, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'], debridge: [8453, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] },
          'eth-eth': { chainId: 1, token: null, relay: [1, '0x0000000000000000000000000000000000000000'], across: [1, '0x0000000000000000000000000000000000000000'], debridge: [1, '0x0000000000000000000000000000000000000000'] },
          'eth-usdc': { chainId: 1, token: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', relay: [1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'], across: [1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'], debridge: [1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'] },
          'eth-usdt': { chainId: 1, token: '0xdac17f958d2ee523a2206206994597c13d831ec7', relay: [1, '0xdac17f958d2ee523a2206206994597c13d831ec7'], across: [1, '0xdac17f958d2ee523a2206206994597c13d831ec7'], debridge: [1, '0xdac17f958d2ee523a2206206994597c13d831ec7'] },
          'arb-eth': { chainId: 42161, token: null, relay: [42161, '0x0000000000000000000000000000000000000000'], across: [42161, '0x0000000000000000000000000000000000000000'], debridge: [42161, '0x0000000000000000000000000000000000000000'] },
          'hood-eth': { chainId: 4663, token: null, relay: [4663, '0x0000000000000000000000000000000000000000'], across: [4663, '0x0000000000000000000000000000000000000000'], debridge: [4663, '0x0000000000000000000000000000000000000000'] },
          'bsc-bnb': { chainId: 56, token: null, relay: [56, '0x0000000000000000000000000000000000000000'], across: [56, '0x0000000000000000000000000000000000000000'], debridge: [56, '0x0000000000000000000000000000000000000000'] },
          sol: { sample: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', relay: [792703809, '11111111111111111111111111111111'], debridge: [7565164, '11111111111111111111111111111111'] },
          'sol-usdc': { sample: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', relay: [792703809, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'], debridge: [7565164, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'] },
          'tron-usdt': { sample: 'TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH', relay: [728126428, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'], debridge: [100000026, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'] },
          doge: {},
        },
      },
    },
  },
};

// Contracts the Earn, Staking, Mining, DEX and NFT market pages send funds to, per chain ID.
// null means the network has no such contract: the page then refuses any address the API names for it. Must equal
// chain/<network>/contracts.json (holderStaking, staking, mining.boosterShop, swap, market); explorer/test/pins.test.mjs checks
// it.
// The three Safe contracts a new multisig is made with: another factory, singleton or handler could take the Safe.
export const FUNDS = {
  69797: {
    earn: '0x9eba5e45130d460a758cc836af70c44ddecb1a94',
    feeVault: '0x842f1b0b10b44e374d8a80dd9fac17542908794c',
    healthPool: '0x81db2294e357c208f1aeb0aed51c92f4a8ec7e01',
    staking: '0x636ff74208bc884cd4a26a9f0e9ce962c9ac42e0',
    miningShop: null,
    dexRouter: '0xee7d7d1f9e854e1ac15b91ace9d2813668f58a97',
    dexWoys: '0x1d67ee9fabd68cc2a9968073f8c2544cde8a3643',
    nftMarket: '0x187716bb743fbf184d88efe7f635ed627b45f24e',
    // the market contracts before it, newest first: the pages only cancel a price and collect a payment left there
    nftMarketEarlier: ['0xb4d4b09f4d6a5c9b02649605d50766ec9d4eb8cc', '0x00b6ac1eb22d05000a74bb1542fe05434f29f232'],
    // Multi-Send: the page approves tokens to this contract only
    multiSender: '0xa45efce96cbd2bba3c5ead5c55f9fcdfbc3a3d4a',
    safeFactory: '0x4e1dcf7ad4e460cfd30791ccc4f9c8a4f820ec67',
    safeSingleton: '0x29fcb43b46531bca003ddc8fcb67ffe91900c762',
    safeHandler: '0xfd0732dc9e303f09fcef3a7388ad10a83459ec99',
  },
  69798: {
    earn: '0x3337d5d4857232e01078b2b3a1e8920117803cc7',
    feeVault: '0xe6063c83766d29dc35956c3389674b00a92c64ea',
    healthPool: '0xb9ad53fe5904197fcce3884ddb63e4e1d23b8516',
    staking: '0x8614cc4cc6c01ad16ba2ec45b3f287a06a02f25f',
    // the booster shop, the token it takes and each tier's price in that token's smallest unit (tier id = index)
    miningShop: {
      address: '0x96a278a7be5639af1efd738c0df320f66b8f373b',
      paymentToken: '0x1a1c6343038afcc526ff5a187e2b31d1e967e313',
      paymentDecimals: 6,
      prices: ['100000000', '500000000', '1000000000', '5000000000', '10000000000'],
    },
    dexRouter: '0xe685e20e8565891f4dd34823c32005df10e7b945',
    dexWoys: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68',
    nftMarket: '0xf2c3d460fd90941d7ae25b7de77f09c64ad51e34',
    nftMarketEarlier: ['0x0c42d73560877ea1529703f5f5e4701801f64edd', '0xdbe3748bd7c8458e5d6099a8442c1f8d72a91fc9'],
    multiSender: '0xfaebf9c9955c712dc1e802eb5c07aae04858c616',
    safeFactory: '0x31fc3fd8888fb7ec3e47ba27ab627fb2430e964c',
    safeSingleton: '0x1bee241082e1861d933509015a629fd4e818fa3f',
    safeHandler: '0x233c8aed015d5dc5d2e3df368e236fe26aa43a88',
  },
};
const FUNDS_LABEL = { feeVault: 'fee vault', healthPool: 'GHAI', earn: 'Stake & earn', staking: 'validator staking', miningShop: 'booster shop', dexRouter: 'DEX router', dexWoys: 'wrapped OYS', nftMarket: 'NFT market', multiSender: 'Multi-Send', safeFactory: 'Safe factory', safeSingleton: 'Safe', safeHandler: 'Safe handler' };

/**
 * null when `got` (an address) is the pinned contract `key` of `chainId`; otherwise a short reason. An unknown chain,
 * an unknown key and a contract pinned as absent (null) are all refused.
 */
export function fundsMismatch(chainId, key, got, funds = FUNDS) {
  const label = FUNDS_LABEL[key] || key;
  const sec = funds && funds[Number(chainId)];
  if (!sec || !(key in sec)) return `This page does not know the ${label} contract of chain ${chainId}. Nothing was sent.`;
  const want = sec[key];
  if (want == null) return `There is no ${label} contract on this network. Nothing was sent.`;
  const addr = typeof want === 'string' ? want : want.address;
  if (typeof got !== 'string' || got.toLowerCase() !== addr) return `The server named another ${label} contract than this page knows. Nothing was sent.`;
  return null;
}

/** The contracts of a new Safe as the server names them ({ SafeProxyFactory, SafeL2, CompatibilityFallbackHandler }): all three must be the pinned ones. */
export function safeMismatch(chainId, c, funds = FUNDS) {
  const at = (k) => (c && c[k] ? c[k].address : undefined);
  return fundsMismatch(chainId, 'safeFactory', at('SafeProxyFactory'), funds) || fundsMismatch(chainId, 'safeSingleton', at('SafeL2'), funds) || fundsMismatch(chainId, 'safeHandler', at('CompatibilityFallbackHandler'), funds);
}

/** null when `got` is one of the pinned earlier NFT market contracts of `chainId` (cancel and withdraw only); otherwise a short reason. */
export function earlierMarketMismatch(chainId, got, funds = FUNDS) {
  const sec = funds && funds[Number(chainId)];
  const known = (sec && sec.nftMarketEarlier) || [];
  return typeof got === 'string' && known.includes(got.toLowerCase()) ? null : 'The server named an earlier NFT market contract that this page does not know. Nothing was sent.';
}

/** The booster shop: the shop, its payment token and the price of tier `tierId` (the amount approved) must be the pinned ones. */
export function shopMismatch(chainId, shop, tierId, priceRaw, funds = FUNDS) {
  const bad = fundsMismatch(chainId, 'miningShop', shop && shop.address, funds);
  if (bad) return bad;
  const want = funds[Number(chainId)].miningShop;
  if (typeof shop.paymentToken !== 'string' || shop.paymentToken.toLowerCase() !== want.paymentToken) return 'The server named another payment token than this page knows. Nothing was sent.';
  if (!Number.isInteger(tierId) || want.prices[tierId] == null || String(priceRaw) !== want.prices[tierId]) return 'The booster price is not the one this page knows. Nothing was sent.';
  return null;
}

const lc = (v) => (typeof v === 'string' ? v.toLowerCase() : v);

// The Hyperlane bridge of the Bridge page, per chain ID of the page's network: the routers the wallet sends to, the mailboxes,
// the swap bridge, and the other chain (id, name, coin, explorer, the RPC the wallet is given). The page builds the chain it
// switches the wallet to from these values, never from /api/bridge, and refuses to send when the server names anything else.
// null: no Hyperlane bridge on that network (the page refuses one).
// maxFee: the most the bridge may charge per transfer and direction, in the paying chain's coin.
// kind: native when the remote router locks the coin itself (its fee quote then includes the amount); the page reads the fee from
// the contract just before signing with it.
// Must equal chain/<network>/contracts.json bridge, routes[].kind included (explorer/test/bridge-pins.test.mjs,
// explorer/test/continuous-20261226-ag.test.mjs).
export const HYPERLANE = {
  69797: null,
  69798: {
    localMailbox: '0x99eb2bc11a8e2fa980a5fb554d07986e4be672a5',
    remote: {
      chainId: 11155111,
      name: 'Sepolia',
      symbol: 'ETH',
      explorer: 'https://sepolia.etherscan.io',
      walletRpc: 'https://ethereum-sepolia-rpc.publicnode.com',
      mailbox: '0x98002096d59d185e63afc08e61abc9cb096251f2',
    },
    routes: [
      { symbol: 'sepETH', kind: 'native', local: '0xa44cce36aa09a9a077709e0b7562807c53d9dfe5', remote: '0xdbbda1ee70d60d53f715b31505d0e44c7f8a494f', swapBridge: '0xb3018d69573eab27882c67ba95fe9e5bfc14a8c8' },
    ],
    maxFee: { in: '1000000000000000', out: '1000000000000000000' },
  },
};

/**
 * null when /api/bridge (`info`) names exactly the pinned Hyperlane bridge of the page's chain `chainId`, with fees
 * not above the pinned maximum; otherwise the reason, in words. A bridge the server reports as closed needs no pins.
 */
export function bridgeMismatch(chainId, info, pins = HYPERLANE) {
  if (!info || !info.enabled) return null;
  const want = pins[Number(chainId)];
  if (!want) return `This page knows no bridge on chain ${chainId}. Nothing can be sent.`;
  if (Number(info.chainId) !== Number(chainId)) return `The bridge server names chain ${info.chainId}, not ${chainId}. Nothing can be sent.`;
  const rm = info.remote || {};
  if (Number(rm.chainId) !== want.remote.chainId) return `The bridge server names another chain (${rm.chainId}) than ${want.remote.name}. Nothing can be sent.`;
  if (lc(rm.mailbox) !== want.remote.mailbox || lc((info.local || {}).mailbox) !== want.localMailbox) return 'The bridge server names another mailbox than this page knows. Nothing can be sent.';
  const routes = Array.isArray(info.routes) ? info.routes : [];
  if (!routes.length) return 'The bridge server names no route. Nothing can be sent.';
  for (const r of routes) {
    const p = want.routes.find((x) => x.local === lc(r && r.local));
    if (!p || lc(r.remote) !== p.remote || (r.swapBridge != null && lc(r.swapBridge) !== p.swapBridge)) return 'The bridge server names a bridge contract this page does not know. Nothing can be sent.';
    for (const d of ['in', 'out']) {
      let f;
      try { f = BigInt((r.fee || {})[d] || 0); } catch { return 'The bridge server names an unreadable fee. Nothing can be sent.'; }
      if (f < 0n || f > BigInt(want.maxFee[d])) return 'The bridge fee the server names is above what this page accepts. Nothing can be sent.';
    }
  }
  return null;
}

/**
 * The route and the other chain as the page uses them: the server's display fields with every address and chain
 * value replaced by the pinned one. null without pins. Call it only after bridgeMismatch() said null.
 */
export function pinnedBridge(chainId, info, pins = HYPERLANE) {
  const want = pins[Number(chainId)];
  if (!want || !info || !Array.isArray(info.routes) || !info.routes.length) return null;
  const r = info.routes[0];
  const p = want.routes.find((x) => x.local === lc(r && r.local));
  if (!p) return null;
  return { route: { ...r, kind: p.kind, local: p.local, remote: p.remote, swapBridge: r.swapBridge ? p.swapBridge : null }, remote: { ...want.remote }, maxFee: want.maxFee };
}

/**
 * null when the pinned values of `section` for `chainId` (all of them, or only `keys`) equal what `got` says;
 * otherwise the reason, in words. A chain or section without pins is refused: the page does not send funds to
 * contracts it does not know.
 */
export function pinMismatch(chainId, section, got, pins = PINS, keys = null) {
  const want = pins && pins[Number(chainId)] && pins[Number(chainId)][section];
  if (!want) return `this page has no ${section === 'intents' ? 'OysBio Intents' : 'privacy pool'} contracts for chain ${chainId}`;
  for (const k of keys || Object.keys(want)) {
    if (!(k in want) || lc((got || {})[k]) !== lc(want[k])) return `the ${k} the server named is not the one this page knows`;
  }
  return null;
}
