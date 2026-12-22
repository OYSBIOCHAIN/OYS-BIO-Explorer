// Contract addresses built into the page, per chain ID, for the features where the page sends funds to a contract
// that the explorer API names: the privacy pool and OysBio Intents (both Testnet only).
//
// Why: on app.oys.bio/testnet the page is served by one server and the testnet API by another. The page already
// recomputes every deposit address from its terms, but the factory, ledger and pool addresses that computation starts
// from came from the API. With these values a server that answers with other contracts is refused instead of trusted.
// They must equal chain/<network>/contracts.json: explorer/test/pins.test.mjs fails when they drift apart, so a new
// deployment updates this file in the same change.
export const PINS = {
  69798: {
    privacy: {
      entrypoint: '0xfb75741be7cc9acaf90a26c19b837a6c9923a0a6',
      pool: '0x50031c60d3ecebba9fbd9bce1a9be4eceb3b678f',
      scope: '0x180b4ae84a293bd79cfe156c5ae243c068aac132ad21bb567ca6cb90df0fe115',
    },
    // router mode since 30 November 2026: deposit addresses swap through the OysBio DeFi pools (no solver inventory);
    // this factory, since 12 December 2026, answers only to the OysBio relayer key
    intents: {
      mode: 'router',
      deposits: '0xa49582aabd5ef4124bc058aa4a7e9d72df6fdd34',
      router: '0xe685e20e8565891f4dd34823c32005df10e7b945',
      wrappedNative: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68',
      route: '0xa44cce36aa09a9a077709e0b7562807c53d9dfe5',
      destination: 11155111,
    },
    // earlier deployments (solver mode, 29 November 2026; router mode, 30 November to 12 December 2026): their deposit
    // addresses are still the depositors of what they shielded, so the page recognises them when a deposit is taken back
    intentsLegacy: [
      { verifier: '0x6d46e0a38282fa3051221d63fd9216891cf17ea1', deposits: '0x9f6800c77850b4b4454d4dae5568ceb006311aa5' },
      { mode: 'router', router: '0xe685e20e8565891f4dd34823c32005df10e7b945', wrappedNative: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68', deposits: '0x4d07dee542ff60b877c2a182ad5f0252f4d3392e' },
    ],
  },
  // Mainnet, since 30 November 2026: the private bridge between other chains through Intents 1Click (not into or
  // out of OysBio Chain yet). The page checks every quote with 1Click itself against these values: the service, the
  // asset of each choice, the confidential swap and OysBio's fee and where it goes.
  69797: {
    xchain: {
      api: 'https://1click.chaindefuser.com',
      // 1Click's quote-signing key (the default of its SDK, @defuse-protocol/one-click-sdk-typescript 0.1.26)
      managerKey: 'ed25519:reYaWhvwu8Jzo3WUM3zhn6VrhuMEF4eADL17qtRVifc',
      confidentiality: 'advanced',
      feeBps: 200,
      feeRecipient: '0x8676360a25584b0e6a1e4ac765c41e2e8b16f26c',
      assets: {
        'base-eth': 'nep141:base.omft.near',
        'base-usdc': 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
        'eth-eth': 'nep141:eth.omft.near',
        'eth-usdc': 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
        'eth-usdt': 'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near',
        'arb-eth': 'nep141:arb.omft.near',
        'hood-eth': 'nep141:hood.omft.near',
        'bsc-bnb': 'nep141:bnb.omdep.near',
        sol: 'nep141:sol.omft.near',
        'sol-usdc': 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near',
        'tron-usdt': 'nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near',
        doge: 'nep141:doge.omft.near',
      },
      // the token contracts a wallet pays on EVM chains (the page sends them, so it must know them itself)
      tokens: {
        'base-usdc': '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        'eth-usdc': '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        'eth-usdt': '0xdac17f958d2ee523a2206206994597c13d831ec7',
      },
      // The standard bridge (since 30 November 2026): a smart router that asks Relay, Across, deBridge and Intents
      // and lets the user compare what arrives, the cost and the time (lib/smart-bridge.js). OysBio's 2% goes to the
      // same vault through each router's own fee field. The page sends a wallet transaction only to these contracts
      // (taken from each router's API and checked on 30 November 2026: Relay's /chains, Across's /suggested-fees and
      // Blockscout's verified SpokePoolPeriphery, deBridge's deployed-contracts page); approvals are for the exact amount.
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
        debridge: { api: 'https://dln.debridge.finance/v1.0', contracts: ['0xef4fb24ad0916217251f553c0596f8edc630eb66', '0x663dc15d3c1ac63ff12e45ab68fea3f0a883c251'] },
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

// Contracts the Earn, Staking, Mining and DEX pages send funds to (review of 22 December 2026, AW2), per chain ID.
// null means the network has no such contract: the page then refuses any address the API names for it. Must equal
// chain/<network>/contracts.json (holderStaking, staking, mining.boosterShop, swap); explorer/test/pins.test.mjs checks it.
export const FUNDS = {
  69797: {
    earn: '0x9eba5e45130d460a758cc836af70c44ddecb1a94',
    staking: '0xb2551d2d3c62031135be4d7215f78a1bfdd45b35',
    miningShop: null,
    dexRouter: '0xee7d7d1f9e854e1ac15b91ace9d2813668f58a97',
    dexWoys: '0x1d67ee9fabd68cc2a9968073f8c2544cde8a3643',
  },
  69798: {
    earn: '0xfec39a67fd2266abe870fb94f03750d898c785af',
    staking: '0x0fc41568527e9f01ce2ac7ac43c7598453cf1cf6',
    // the booster shop, the token it takes and each tier's price in that token's smallest unit (tier id = index)
    miningShop: {
      address: '0x01b5d315fd9a791f67eeefc71d7b61fe25b9b646',
      paymentToken: '0x1a1c6343038afcc526ff5a187e2b31d1e967e313',
      paymentDecimals: 6,
      prices: ['100000000', '500000000', '1000000000', '5000000000', '10000000000'],
    },
    dexRouter: '0xe685e20e8565891f4dd34823c32005df10e7b945',
    dexWoys: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68',
  },
};
const FUNDS_LABEL = { earn: 'Stake & earn', staking: 'validator staking', miningShop: 'booster shop', dexRouter: 'DEX router', dexWoys: 'wrapped OYS' };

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
