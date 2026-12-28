# Build on OysBio Chain

OysBio Chain is an EVM chain: Solidity contracts, Ethereum wallets, and the usual tools (Foundry, Hardhat, viem, ethers, MetaMask) work as on Ethereum. A few things are specific to OysBio and are covered in these pages.

| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 69797 (`0x110a5`) | 69798 (`0x110a6`) |
| Currency | OYS | tOYS (no value) |
| Public RPC | `https://rpc.oys.bio`, second endpoint `https://rpc2.oys.bio` | `https://testnet-rpc.oys.bio` |
| WebSocket | `wss://rpc.oys.bio/ws`, `wss://rpc2.oys.bio/ws` | `wss://testnet-rpc.oys.bio/ws` |
| Explorer | `https://explorer.oys.bio` | `https://explorer-testnet.oys.bio` |
| Explorer API | `https://explorer.oys.bio/api` | `https://explorer-testnet.oys.bio/api` |

The public endpoints are open on both networks. This page, read on an explorer, shows the endpoints of that explorer's network: **{{NAME}}**, chain ID **{{CHAIN_ID}}**, RPC `{{RPC_URL}}`, API `{{API}}`.

## Six things that differ from Ethereum

1. **Pick the EVM version.** The chain runs the London rules (EIP-1559) plus four newer opcodes: `PUSH0`, `MCOPY`, `TLOAD` and `TSTORE` (Mainnet from block 57,000, Testnet from block 147,100). Code compiled for `paris`, `shanghai` or `cancun` runs, as long as it does not rely on what OysBio leaves out: blob opcodes, the Cancun change to `SELFDESTRUCT` and the initcode size limit. The templates use `paris`, which works with every tool.
2. **Final means Safe.** Blocks come every 3 seconds, but a block is final only when it is *Safe*: a quorum of the validators (every validator up to three, three of four or five, more than half from six on; when a validator is offline and that quorum is out of reach, after about two minutes the validators that still seal, as long as they are more than half of all) sealed it or built on it, twice. Ask any node with `eth_getBlockByNumber("safe", false)`, or use `waitForSafe` from the SDK. Credit deposits only when their block is Safe.
3. **Sign in your wallet, send raw.** Public RPC never holds keys: `eth_sendTransaction` and `eth_sign*` are refused. Sign locally (wallet, Foundry, viem) and send with `eth_sendRawTransaction`, which every tool does by default.
4. **Fees go to the fee vault.** EIP-1559 with a base fee of a few wei; any priority fee of at least 1 gwei is accepted. The whole gas fee (base fee and priority fee) goes to the network's fee vault contract, not to validators, and nothing is burned (mainnet from block 184,000, testnet from block 289,000). Legacy (type 0) transactions also work.
5. **Verify on OysBio Explorer.** Foundry and Hardhat 3 verify through the explorer's Sourcify API, without a key. The SDK command `oysbio verify` does it from any Foundry or Hardhat build. See [Deploying contracts](deploy#verifying-the-source).
6. **Some accounts have two keys.** A hybrid account signs with ECDSA and ML-DSA-44 and sends transactions of type `0x50`. They are optional and active on both networks. `ecrecover` gives nothing for them; see [Hybrid accounts](sdk#hybrid-accounts).

## Quick start on the testnet

1. **Add the network** to your wallet with the button on the explorer's home page, or with the values above.
2. **Get test coins** from the faucet: [/faucet](faucet) on the testnet explorer, 1 tOYS and seven test tokens (tUSD, tUSDC, tUSDT, tETH, tBNB, tSOL and tBTC, all without value), once per address every 7 days (at most 4 requests per IP address). 1 tOYS pays for hundreds of contract deployments on the testnet.
3. **Start a project** from the Solidity template: [oysbio-foundry-template.zip](https://docs.oys.bio/downloads#solidity-template) (Foundry, OpenZeppelin, already set to `paris`).
4. **Deploy and verify**: [Deploying contracts](deploy).
5. **Read the chain** from your app with the [SDK](sdk) or the [explorer API](api).

## Pages

| Page | What it covers |
|---|---|
| [JSON-RPC](rpc) | Endpoints, supported methods, limits, API keys, WebSocket, errors |
| [Deploying contracts](deploy) | Foundry, Hardhat, Remix and viem; EVM version; verification; finality |
| [Explorer API](api) | REST endpoints for blocks, transactions, addresses, tokens, contracts, names, the exchange, the NFT market, Safe multisig, faucet |
| [SDK](sdk) | `@oysbio/sdk`: chain definitions for viem, explorer client, Safe finality, prices, names, hybrid accounts, NFT market, wallet helpers, verification CLI |
| [Wallet integration](wallets) | Add the network, connect, send, sign, wait for finality: browser and server examples |

## On docs.oys.bio

The full documentation of the network is on [docs.oys.bio](https://docs.oys.bio). Not repeated here:

| Topic | Page |
|---|---|
| Addresses of the standard and the OysBio contracts | [Contract addresses](https://docs.oys.bio/contracts) |
| Names, Chat, payment requests | [Names](https://docs.oys.bio/names), [Chat](https://docs.oys.bio/chat), [Payments](https://docs.oys.bio/payments) |
| Blocks, finality, the two seals of a block, hybrid accounts | [How it works](https://docs.oys.bio/how-it-works), [Hybrid validator seal](https://docs.oys.bio/hybrid-seal) |
| Your own node: anyone may run one, no permission is needed | [Run a node](https://docs.oys.bio/run-a-node), [Snapshots](https://docs.oys.bio/snapshots) |
| Becoming a validator | [How to apply](https://oys.bio/validator-application), [the rules and the guide on GitHub](https://github.com/OYSBIOCHAIN/OYS-BIO-VALIDATORS) |
