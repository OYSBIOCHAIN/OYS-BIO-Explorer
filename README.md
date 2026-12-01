# OysBio Explorer

The block explorer of [OysBio Chain](https://oys.bio): blocks, transactions, tokens, NFTs, accounts, validators, contract
verification and the OysBio apps. It runs live at [explorer.oys.bio](https://explorer.oys.bio) (Mainnet, chain ID 69797)
and [explorer-testnet.oys.bio](https://explorer-testnet.oys.bio) (Testnet, chain ID 69798).

This repository lets anyone run their own copy against their own OysBio node.

| Also from OysBio | |
| --- | --- |
| Run a node | [OYSBIOCHAIN/oys-bio](https://github.com/OYSBIOCHAIN/oys-bio) |
| Contracts, SDK source, documentation | [OYSBIOCHAIN/OYS-BIO-Chain](https://github.com/OYSBIOCHAIN/OYS-BIO-Chain) |
| JavaScript / TypeScript SDK | [`@oysbio/sdk` on npm](https://www.npmjs.com/package/@oysbio/sdk): `npm install @oysbio/sdk viem` |
| Browser wallet | [OYSBIOCHAIN/OYS-BIO-EXTENSIONS](https://github.com/OYSBIOCHAIN/OYS-BIO-EXTENSIONS) and [wallet.oys.bio](https://wallet.oys.bio) |

## Requirements

- **Node.js 22.13 or newer** (the index uses the built-in `node:sqlite`).
- **An OysBio node** with its HTTP RPC enabled (`eth`, `net`, `web3`, `txpool`, `clique`), for the network you index.
  Run it with `--gcmode archive` if the explorer should show balances at older blocks. For internal transactions the
  explorer also reads the node's IPC socket (`debug_traceBlockByNumber`); without it, everything else still works.
  How to run a node: [OYSBIOCHAIN/oys-bio](https://github.com/OYSBIOCHAIN/oys-bio).
- A little disk: the index of the Mainnet was about 120 MB on 1 December 2026, and it grows with the chain.

## Install

```bash
git clone https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer.git
cd OYS-BIO-Explorer
npm ci --prefix explorer
npm ci --prefix explorer/web
npm run build --prefix explorer/web
```

## Run

One network:

```bash
NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 IPC_PATH=/path/to/your/node/geth.ipc \
  node --no-warnings explorer/server.js
```

The explorer listens on `http://127.0.0.1:4000` (Mainnet) or `:4001` (Testnet) and indexes from block 0; the first
pass takes a while, then it follows the chain within a block. Both networks in one process:

```bash
NETWORKS=mainnet,testnet RPC_URL_MAINNET=http://127.0.0.1:8545 RPC_URL_TESTNET=http://127.0.0.1:9545 \
  node --no-warnings explorer/server.js
```

The network settings (chain ID, ports, labels of the genesis accounts) come from `chain/<network>/network.json`, and
the official contracts from `chain/<network>/contracts.json`. Do not edit them for the public networks.

## Settings

Every setting is an environment variable. With several networks, add `_MAINNET` or `_TESTNET` to the per-network ones.

| Variable | Default | Meaning |
| --- | --- | --- |
| `NETWORK` / `NETWORKS` | every folder in `chain/` | Network(s) to index |
| `PORT`, `HOST` | `4000` / `4001`, `127.0.0.1` | Where the web server listens |
| `RPC_URL` | `http://127.0.0.1:<http port of network.json>` | The node's HTTP RPC (per network) |
| `IPC_PATH` | none | The node's IPC socket, for internal transactions (per network) |
| `PUBLIC_RPC_URL`, `PUBLIC_RPC_URLS` | `RPC_URL` | RPC address shown to visitors and used by "Add to wallet" (per network) |
| `TRACE` | on | `off` skips internal transaction traces |
| `TRUST_PROXY` | off | `1` when the explorer runs behind a reverse proxy that sets `X-Forwarded-For` |
| `EXPLORER_URL` | none | The public address of this explorer, needed only with the app, NFT or DEX hosts below |
| `APP_URL`, `NFT_URL`, `DEX_URL` | none | Serve the OysBio app, NFT market or DEX on their own host names from this process |

Keys are never needed to browse and verify. Optional services (the Testnet faucet, the mining relayer, the private
payments relayer) start only when their key folders exist, and are meant for OysBio's own servers.

## Production

Put a reverse proxy with HTTPS in front (nginx or Caddy), forward to the explorer's port, and set `TRUST_PROXY=1`. Keep
the RPC and IPC of the node on `127.0.0.1`; only the explorer's port is behind the proxy. A systemd unit is the simplest
way to keep it running:

```ini
[Service]
WorkingDirectory=/opt/oysbio-explorer
Environment=NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 TRUST_PROXY=1
ExecStart=/usr/bin/node --no-warnings explorer/server.js
Restart=always
User=oysbio-explorer
```

The index lives in `explorer/data/<network>/`. It can always be rebuilt from the chain: stop the explorer, remove the
folder, start it again.

## Tests

```bash
npm test --prefix explorer
```

## Licence and security

MIT, see [LICENSE](LICENSE). Please report security problems privately as described in the
[security policy of OYS-BIO-Chain](https://github.com/OYSBIOCHAIN/OYS-BIO-Chain/blob/main/SECURITY.md).
