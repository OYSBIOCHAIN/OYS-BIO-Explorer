# Deploying contracts

Any EVM toolchain works. The step-by-step guides are on docs.oys.bio: [Foundry](https://docs.oys.bio/foundry), [Hardhat](https://docs.oys.bio/hardhat) and a [quick start](https://docs.oys.bio/quickstart) with a ready ERC-20 token. This page has the settings and the commands.

Three settings matter on OysBio:

| Setting | Value | Why |
|---|---|---|
| EVM version | **`paris`** (default), `shanghai` or `cancun` | London rules plus four newer opcodes: `PUSH0`, `MCOPY`, `TLOAD` and `TSTORE` (the OysBio EVM extension: Mainnet from block 57,000, Testnet from block 147,100). Not on OysBio: blob opcodes, the Cancun change to `SELFDESTRUCT` (EIP-6780) and the initcode size limit (EIP-3860) |
| Chain ID | `{{CHAIN_ID}}` | {{NAME}} |
| RPC | `{{RPC_URL}}` | send signed transactions with `eth_sendRawTransaction` |

Get testnet coins from the [faucet](faucet) first: every deployment pays gas.

## Foundry (recommended): the OysBio template

Download the ready project from [Downloads](https://docs.oys.bio/downloads#solidity-template) (`oysbio-foundry-template.zip`): an ERC-20 token (burnable, EIP-2612 permit, owner mint) on OpenZeppelin 5.4, tests, a deployment script, and `foundry.toml` already set to `evm_version = "paris"`.

**OpenZeppelin version.** The template uses OpenZeppelin Contracts **5.4.0**, which compiles for `paris` and has no known advisories. From 5.5 on, `Strings` (and with it ERC-721, EIP-712 and `ERC20Permit`) imports `Bytes`, which uses the `mcopy` opcode: those versions need `evm_version = "cancun"`. `Clones` and `ReentrancyGuardTransient` need `cancun` in every 5.x release; with `paris`, use `ReentrancyGuard` instead. Avoid `SELFDESTRUCT`: on OysBio it keeps its pre-Cancun behaviour.

**Tested on OysBio.** ERC-20, EIP-2612 permit, ERC-721, ERC-1155 and ERC-4626 from OpenZeppelin 5.4.0, and Uniswap V2 (core 1.0.1, periphery 1.1.0-beta.0) as published, run unchanged on a real OysBio node; the explorer indexes ERC-20, ERC-721 and ERC-1155 transfers. **ERC-4626 vaults:** override `_decimalsOffset()` (for example `return 6;`). With the default of 0, a donation to an empty vault can round the next deposit down to 0 shares. The attacker loses money doing it, but the depositor loses the deposit. Depositors and frontends should also check `previewDeposit` (or a minimum number of shares) before depositing.

```bash
curl -fsSLO https://docs.oys.bio/downloads/oysbio-foundry-template.zip
unzip oysbio-foundry-template.zip -d my-token && cd my-token
forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git --shallow
forge build && forge test
cp .env.example .env                       # PRIVATE_KEY and OYSBIO_TESTNET_RPC
source .env
forge script script/Deploy.s.sol --rpc-url oysbio_testnet --broadcast
```

`foundry.toml` of the template:

```toml
[profile.default]
src = "src"
out = "out"
libs = ["lib"]
solc_version = "0.8.28"
evm_version = "paris"
optimizer = true
optimizer_runs = 200
build_info = true          # needed by `oysbio verify`

[rpc_endpoints]
oysbio_testnet = "${OYSBIO_TESTNET_RPC}"
oysbio = "${OYSBIO_RPC}"
```

## Hardhat

```ts
// hardhat.config.ts (Hardhat 3), in networks: { ... }
oysbioTestnet: { type: 'http', chainType: 'l1', chainId: 69798, url: 'https://testnet-rpc.oys.bio', accounts: [configVariable('OYSBIO_DEPLOY_KEY')] },
oysbio: { type: 'http', chainType: 'l1', chainId: 69797, url: 'https://rpc.oys.bio', accounts: [configVariable('OYSBIO_MAINNET_KEY')] },
```

Compile with `evmVersion: "paris"`, then `npx hardhat run scripts/deploy.ts --network oysbioTestnet`. The whole project, the key store and the settings of Hardhat 2 are on [Deploy with Hardhat](https://docs.oys.bio/hardhat). Hardhat keeps build info in `artifacts/build-info`, which `oysbio verify` reads.

## Remix

Compiler tab: *Advanced Configurations* → EVM version **paris**. Deploy tab: *Injected Provider - MetaMask* with MetaMask on {{NAME}}. Verify afterwards with the explorer's *Verify contract* page (paste the flattened source or the standard JSON input).

## viem (scripts, backends)

```js
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, waitForSafe } from '@oysbio/sdk';

const chain = oysbioChain('{{NETWORK}}', { rpcUrl: '{{RPC_URL}}' });
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const wallet = createWalletClient({ chain, account, transport: http() });
const client = createPublicClient({ chain, transport: http() });

const hash = await wallet.deployContract({ abi, bytecode, args: [] }); // bytecode compiled for paris
const receipt = await waitForSafe(client, { hash });                   // final, not just included
console.log(receipt.contractAddress);
```

## Verifying the source

Verification is open to everyone: it only proves that the published source compiles to the deployed code. The explorer compiles the exact standard JSON input of your build.

**From Foundry or Hardhat** with the [SDK](sdk) command (the key only signs in to the explorer; nothing is sent on chain):

```bash
oysbio verify 0xYourContract src/MyToken.sol:MyToken \
  --network {{NETWORK}} --build-info out/build-info        # Hardhat: artifacts/build-info
# environment: OYSBIO_VERIFY_KEY (a fresh key that holds nothing), optional OYSBIO_EXPLORER_URL
```

**With the Sourcify verifier of Foundry or Hardhat 3** (no key, no sign-in): the explorer answers version 2 of Sourcify's verification API at `{{API}}/sourcify`. The plugin of Hardhat 2 speaks version 1; use the SDK command there.

```bash
forge verify-contract 0xYourContract src/MyToken.sol:MyToken \
  --chain-id {{CHAIN_ID}} --verifier sourcify --verifier-url {{API}}/sourcify/ --watch
```

```js
// hardhat.config.ts (Hardhat 3), then: npx hardhat verify sourcify --network <name in your config> 0xYourContract
verify: { sourcify: { enabled: true, apiUrl: '{{API}}/sourcify' } },
```

The match is the same as on the *Verify contract* page: "exact_match" when the metadata matches too, "match" when only the code does. Lookups: `GET {{API}}/sourcify/v2/contract/{{CHAIN_ID}}/<address>`.

**In the browser**: explorer → *Verify contract* → sign in with your wallet → paste the standard JSON input or single-file source, pick the compiler version and settings.

**Through the API**: `POST {{API}}/verify` after Sign-In with Ethereum, see [Explorer API](api#verification).

Constructor arguments are found automatically from the deployment transaction.

## After deployment

- Wait for **Safe**, not just a receipt, before you treat a deployment or a payment as final: `waitForSafe` (SDK) or `eth_getBlockByNumber("safe")`.
- Contract interactions are listed on the explorer at `{{EXPLORER}}/address/<contract>`; once verified, the *Read contract* and *Write contract* tabs work with any wallet.
- Standard contracts are at their usual addresses on both networks: Multicall3 `0xcA11bde05977b3631167028862bE2a173976CA11`, Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`, CreateX `0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed`, the CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` and the ERC-4337 EntryPoints. All addresses, also those of OysBio: [Contract addresses](https://docs.oys.bio/contracts).
