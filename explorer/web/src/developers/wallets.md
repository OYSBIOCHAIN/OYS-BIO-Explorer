# Wallet integration

Every Ethereum wallet works with OysBio Chain: browser extensions (OysBio Wallet, MetaMask, Rabby, OKX, Coinbase Wallet), mobile wallets that accept a custom network, and hardware wallets through them. Your dApp talks to the wallet through the standard EIP-1193 provider.

To add the network to your own wallet, follow [Add OysBio to MetaMask](https://docs.oys.bio/metamask), or use the button on the explorer's home page. OysBio Wallet has both networks built in. These are the values your dApp needs:

| Field | {{NAME}} |
|---|---|
| Network name | {{NAME}} |
| RPC URL | `{{RPC_URL}}` |
| Chain ID | {{CHAIN_ID}} |
| Currency symbol | {{SYMBOL}} |
| Block explorer | `{{EXPLORER}}` |

## Browser dApp without libraries

The complete example is `wallet-dapp.html` on the [Downloads](https://docs.oys.bio/downloads#examples) page: one HTML file, no build step, every call visible.

```js
const CHAIN = {
  chainId: '{{CHAIN_ID_HEX}}', chainName: '{{NAME}}',
  nativeCurrency: { name: '{{SYMBOL}}', symbol: '{{SYMBOL}}', decimals: 18 },
  rpcUrls: ['{{RPC_URL}}'], blockExplorerUrls: ['{{EXPLORER}}'],   // https URLs only for MetaMask
};
const eth = window.ethereum;

// 1. connect first: some wallets let only a connected page switch networks (they answer 4100 otherwise)
const [account] = await eth.request({ method: 'eth_requestAccounts' });

// 2. switch to OysBio, adding it when the wallet does not know it. "Unknown chain" is 4902, or -32603 with
//    data.originalError.code 4902 (MetaMask Mobile). Adding does not always switch, so check afterwards.
const unknownChain = (e) => e?.code === 4902 || e?.data?.originalError?.code === 4902;
async function useOysBio() {
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN.chainId }] });
  } catch (e) {
    if (!unknownChain(e)) throw e;
    await eth.request({ method: 'wallet_addEthereumChain', params: [CHAIN] });
  }
  if (await eth.request({ method: 'eth_chainId' }) !== CHAIN.chainId) throw new Error('Switch the wallet to {{NAME}} first.');
}
await useOysBio();

// 3. send: the wallet signs and broadcasts. chainId makes the wallet refuse it on any other chain.
const hash = await eth.request({ method: 'eth_sendTransaction', params: [{ from: account, to, value: '0x' + (10n ** 16n).toString(16), chainId: CHAIN.chainId }] });

// 4. wait until the transaction is final (Safe), not just included
async function waitForSafe(hash) {
  for (;;) {
    const r = await eth.request({ method: 'eth_getTransactionReceipt', params: [hash] });
    const safe = await eth.request({ method: 'eth_getBlockByNumber', params: ['safe', false] });
    if (r && r.status !== '0x1') throw new Error('reverted');
    if (r && safe && BigInt(safe.number) >= BigInt(r.blockNumber)) return r;
    await new Promise((ok) => setTimeout(ok, 1500));
  }
}
```

Signing without sending (log-in, orders, approvals): `personal_sign` for text, `eth_signTypedData_v4` for EIP-712 typed data with `domain.chainId: {{CHAIN_ID}}`. The example page shows both.

## Browser dApp with viem

```js
import { createWalletClient, createPublicClient, custom, http, parseEther } from 'viem';
import { oysbioTestnet, addOrSwitchChain, waitForSafe } from '@oysbio/sdk';

await addOrSwitchChain(window.ethereum, oysbioTestnet);
const wallet = createWalletClient({ chain: oysbioTestnet, transport: custom(window.ethereum) });
const client = createPublicClient({ chain: oysbioTestnet, transport: http() });
const [account] = await wallet.requestAddresses();
const hash = await wallet.sendTransaction({ account, to, value: parseEther('0.01') });
await waitForSafe(client, { hash });
```

With several wallets installed, listen for EIP-6963 `eip6963:announceProvider` events and let the user pick one; OysBio Explorer does this.

## Backend or exchange (no browser)

`send-and-wait.mjs` on the [Downloads](https://docs.oys.bio/downloads#examples) page: sign with a server key, send, and credit only when the block is safe.

```js
import { createPublicClient, createWalletClient, http, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, waitForSafe } from '@oysbio/sdk';

const chain = oysbioChain('{{NETWORK}}', { rpcUrl: process.env.OYSBIO_RPC_URL });
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const wallet = createWalletClient({ chain, account, transport: http() });
const client = createPublicClient({ chain, transport: http() });

const hash = await wallet.sendTransaction({ to: process.argv[2], value: parseEther('0.01') });
const receipt = await waitForSafe(client, { hash });
console.log('final in block', receipt.blockNumber);
```

**Deposits.** Watch incoming transfers with `eth_getLogs` (tokens) or block scanning (native coin), and credit a deposit only once `eth_getBlockByNumber("safe")` has reached its block and the block hash is unchanged (`isSafe` in the SDK). The explorer API's `/tx/{hash}` returns `finality.safe` as well.

## ethers v6

```js
import { BrowserProvider, JsonRpcProvider, parseEther } from 'ethers';

const provider = new BrowserProvider(window.ethereum, {{CHAIN_ID}});
const signer = await provider.getSigner();
const tx = await signer.sendTransaction({ to, value: parseEther('0.01') });
const read = new JsonRpcProvider('{{RPC_URL}}', {{CHAIN_ID}});
const safe = await read.send('eth_getBlockByNumber', ['safe', false]);
```

## Things to know

- Public RPC never signs: use the wallet (`eth_sendTransaction` goes to the wallet, which signs and sends a raw transaction).
- Fees are EIP-1559; wallets estimate them correctly. A priority fee of 1 gwei or more is enough.
- Mobile wallets that cannot add networks from a dApp take the values in the table above.
- Names: people on OysBio Chain may give you a short name such as `yourname` instead of a 0x address. Accept it where you accept an address, resolve it when the user sends, and show the address beside it; see [Send to a name](https://docs.oys.bio/names#send-to-a-name).
- Payment requests: OysBio Wallet reads EIP-681 links and QR codes with a receiver, a network and an amount; see [Payment links and QR codes](https://docs.oys.bio/payments).
- Tokens: ask the wallet to show a token with `wallet_watchAsset` (`watchToken` in the SDK).
- Hybrid accounts (two keys, transaction type `0x50`): `ecrecover` gives nothing for them, so a log-in or an order that checks a signed message does not work with such an account. Offer a direct transaction instead; see [Hybrid accounts](sdk#hybrid-accounts).
- Multisig treasuries: use the explorer's [Multisig](/multisig) page; any owner wallet signs the approvals.
