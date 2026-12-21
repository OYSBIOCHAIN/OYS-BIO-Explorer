# SDK: @oysbio/sdk

A small JavaScript library on top of [viem](https://viem.sh): OysBio chain definitions, a typed client for the [explorer API](api), helpers for Safe finality, wallets, the faucet and contract verification, and the logic behind the explorer's Multi-Send and multisig pages. It runs in browsers and Node 20+.

## Install

```bash
npm install @oysbio/sdk viem
```

The package is on [npm](https://www.npmjs.com/package/@oysbio/sdk); `viem` 2.57 or newer is a peer dependency.

## Chains

```js
import { oysbio, oysbioTestnet, oysbioChain } from '@oysbio/sdk';
import { createPublicClient, http } from 'viem';

const client = createPublicClient({ chain: oysbioTestnet, transport: http() });   // public endpoints
const local = oysbioChain('{{NETWORK}}', { rpcUrl: '{{RPC_URL}}' });                 // your own node or endpoint
```

`oysbio` (69797) and `oysbioTestnet` (69798) carry the public RPC endpoint, the WebSocket URL and the explorer with its API URL. `EVM_VERSION` is `"paris"` (the default target of the templates); `EVM_VERSIONS` lists the targets that run (`paris`, `shanghai`, `cancun`, see [Deploying contracts](deploy)). `BLOCK_TIME_SECONDS` is 3.

`contractsOf(oysbio)` gives the OysBio contracts of a network: `woys`, `swapFactory`, `swapRouter`, `nftMarket` and `multiSend`. They are pinned in the SDK, so a program need not trust an address from an API.

## Finality

```js
import { waitForSafe, getSafeBlock, isSafe } from '@oysbio/sdk';

const hash = await wallet.sendTransaction({ to, value });
const receipt = await waitForSafe(client, { hash, onStatus: (s) => console.log(s) });  // 'included', then 'safe'
const safe = await getSafeBlock(client);                                               // { number, hash, timestamp }
```

`waitForSafe` throws if the transaction reverted, left the canonical chain, or was not Safe in time (default 180 s). A block is usually Safe a few seconds after it is sealed.

## Explorer API

```js
import { createExplorerClient } from '@oysbio/sdk';

const explorer = createExplorerClient({ chain: oysbioTestnet });   // or { apiUrl: '{{API}}' }
const tx = await explorer.tx(hash);              // tx.finality.safe
const acct = await explorer.address('0x…', { tab: 'transfers' });
const holders = await explorer.token(tokenAddress, { tab: 'holders' });
await explorer.requestFaucet('0xYourAddress');   // testnet
const pools = await explorer.swap();             // OysBio DeFi pools and tokens
const es = new EventSource(explorer.liveUrl);    // new blocks (Server-Sent Events)
```

Every endpoint of the [API](api) has a method (`validatorPerformance`, `swapTrades`, `marketHeld`, `marketItems`, `bridgeMessage`, `intentsQuote`, `miningSubmit`, `privacyRelay` and so on); `explorer.request(path, { query })` reaches any other. Errors throw `ExplorerError` with `status` and the server's message. Pass `apiKey` (or set `OYSBIO_API_KEY`) for the higher rate limit.

## NFT market

```js
import { marketOf, getListing, listCalls, buyCall, minProceeds } from '@oysbio/sdk/market';
import { parseEther } from 'viem';

const market = marketOf(oysbioTestnet);
const [setPrice, approve] = listCalls({ market, collection, tokenId: 7, price: parseEther('12.5') });   // send in this order

const listing = await getListing(client, { collection, tokenId: 7 });   // { seller, price, expires, maxFeeBps, maxRoyaltyBps, live } or null
if (listing?.live) await wallet.sendTransaction(buyCall({ market, collection, tokenId: 7, price: listing.price }));
```

Each function returns a plain call (`{ to, value, data }`) that your wallet sends; the SDK signs nothing. `minProceeds(listing)` is the least the seller receives, because a listing keeps the fee and the royalty of the moment it was made. `cancelCall` and `withdrawCall` work even while the market is paused. The rules of the market are under [OysBio DeFi in the API reference](api).

## Wallets

```js
import { addOrSwitchChain, watchToken, oysbioTestnet } from '@oysbio/sdk';

await addOrSwitchChain(window.ethereum, oysbioTestnet);   // 'switched' or 'added'
await watchToken(window.ethereum, { address, symbol: 'tUSD', decimals: 6 });
```

`addOrSwitchChain` adds the network when the wallet does not know it, and connects first when the wallet lets only connected sites change the network (code 4100, as OysBio Wallet does). See [Wallet integration](wallets) for complete examples.

## Contract verification (Node)

```js
import { createExplorerClient, verifyContract } from '@oysbio/sdk/node';
import { privateKeyToAccount } from 'viem/accounts';

await verifyContract({
  explorer: createExplorerClient({ chain: oysbioTestnet }),
  account: privateKeyToAccount(process.env.PRIVATE_KEY),   // only signs in; sends nothing
  address: '0x…', contract: 'src/MyToken.sol:MyToken', buildInfoDir: 'out/build-info',
});
```

It reads Foundry build info (`build_info = true` in `foundry.toml`, as in the template) and Hardhat build info. A contract that is already verified with an exact match counts as done; a partial match stays an error.

## Command line

```bash
oysbio chain     --network testnet                       # chain ID, endpoints, wallet_addEthereumChain parameters
oysbio faucet    0xYourAddress                           # testnet coins
oysbio safe-block --network testnet                      # newest final block
oysbio wait-safe 0xTxHash                                # waits until the transaction is final
oysbio verify    0xContract src/MyToken.sol:MyToken --build-info out/build-info
oysbio version
```

Run it with `npx oysbio …` in a project that has the package, or install it globally (`npm install -g @oysbio/sdk viem`).

Options: `--network mainnet|testnet` (default testnet), `--rpc <url>`, `--explorer <explorer root>`; or `OYSBIO_NETWORK`, `OYSBIO_RPC_URL`, `OYSBIO_EXPLORER_URL`. `verify` reads the key from `OYSBIO_PRIVATE_KEY` or `PRIVATE_KEY`.

## Multi-Send, multisig and governance

```js
import { planBatches, callFor, checkReceipt } from '@oysbio/sdk/multisend';
import { createSafeCall, safeTxTypedData, packSignatures, execCall, templates } from '@oysbio/sdk/multisig';
import { scheduleTx, executeTx, operationId, actions } from '@oysbio/sdk/governance';
```

The same code the explorer's [Multi-Send](/multisend), [Multisig](/multisig) and [Governance](/governance) pages use: batching transfers by real gas, creating Safes at a predictable address, building the EIP-712 `SafeTx` for owners to sign, the `execTransaction` call, and timelock operations. Each sub-path has TypeScript declarations.
