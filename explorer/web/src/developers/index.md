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

## Five things that differ from Ethereum

1. **Pick the EVM version.** The chain runs the London rules (EIP-1559) plus four newer opcodes: `PUSH0`, `MCOPY`, `TLOAD` and `TSTORE` (Mainnet from block 57,000, Testnet from block 147,100). Code compiled for `paris`, `shanghai` or `cancun` runs, as long as it does not rely on what OysBio leaves out: blob opcodes, the Cancun change to `SELFDESTRUCT` and the initcode size limit. The templates use `paris`, which works with every tool.
2. **Final means Safe.** Blocks come every 3 seconds, but a block is final only when it is *Safe*: a quorum of the validators (every validator up to three, three of four or five, more than half from six on; when a validator is offline and that quorum is out of reach, after about two minutes the validators that still seal, as long as they are more than half of all) sealed it or built on it, twice. Ask any node with `eth_getBlockByNumber("safe", false)`, or use `waitForSafe` from the SDK. Credit deposits only when their block is Safe.
3. **Sign in your wallet, send raw.** Public RPC never holds keys: `eth_sendTransaction` and `eth_sign*` are refused. Sign locally (wallet, Foundry, viem) and send with `eth_sendRawTransaction`, which every tool does by default.
4. **Fees go to the fee vault.** EIP-1559 with a base fee of a few wei; any priority fee of at least 1 gwei is accepted. The whole gas fee (base fee and priority fee) goes to the network's fee vault contract, not to validators, and nothing is burned (mainnet from block 184,000, testnet from block 289,000). Legacy (type 0) transactions also work.
5. **Verify on OysBio Explorer.** Source verification uses the explorer's own API (Sign-In with Ethereum, standard JSON input). The SDK command `oysbio verify` does it from a Foundry or Hardhat build.

## Quick start on the testnet

1. **Add the network** to your wallet with the button on the explorer's home page, or with the values above.
2. **Get test coins** from the faucet: [/faucet](faucet) on the testnet explorer, 2 tOYS and seven test tokens (tUSD, tUSDC, tUSDT, tETH, tBNB, tSOL and tBTC, all without value), once per address and once per IP address every 24 hours. 2 tOYS pays for hundreds of contract deployments on the testnet.
3. **Start a project** from the Solidity template: `templates/foundry` in the OysBio repository (Foundry, OpenZeppelin, already set to `paris`).
4. **Deploy and verify**: [Deploying contracts](deploy).
5. **Read the chain** from your app with the [SDK](sdk) or the [explorer API](api).

## Pages

| Page | What it covers |
|---|---|
| [JSON-RPC](rpc) | Endpoints, supported methods, limits, API keys, WebSocket, errors |
| [Deploying contracts](deploy) | Foundry, Hardhat, Remix and viem; EVM version; verification; finality |
| [Explorer API](api) | REST endpoints for blocks, transactions, addresses, tokens, contracts, Safe multisig, faucet |
| [SDK](sdk) | `@oysbio/sdk`: chain definitions for viem, explorer client, Safe finality, wallet helpers, verification CLI |
| [Wallet integration](wallets) | Add the network, connect, send, sign, wait for finality: browser and server examples |
