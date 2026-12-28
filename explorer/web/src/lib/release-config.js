// Which release contract the explorer server and the page "Token release" use (kept apart from release-core.js: the menu reads it too).

/**
 * The ONE configuration entry of the page, per chain ID. null: the network has no release contract yet, and the page says so.
 * To open it on a network, write here the two addresses and the block of the contract's creation, and nothing else.
 * Must equal chain/<network>/contracts.json (explorer/test/release.test.mjs checks it). The page sends to these addresses only.
 */
export const RELEASE = {
  69797: null,
  // a trial with test coins: one release day takes 6 seconds
  69798: { address: '0x5f66796d374f94b6800d973b269799393fe9613c', reserve: '0x873bcdc39c7bcb09aa7ca6fbb6d6827474a1c09c', fromBlock: 869567 },
};
