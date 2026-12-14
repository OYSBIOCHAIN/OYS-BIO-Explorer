# Testnet: faucet and private transactions

These tools are on the testnet only, at `app.oys.bio/testnet/`. Test coins (t{{BASE_SYMBOL}}) have no
value and the testnet may be reset.

## Faucet

The [faucet](/faucet) sends 0.1 t{{BASE_SYMBOL}} plus a set of test tokens to your address, enough for
hundreds of test transactions. Once per address and once per connection every 24 hours.

| Test token | One request sends | Decimals | Most per mint call |
| --- | --- | --- | --- |
| tUSD | 1,000 | 6 | no cap |
| tUSDC | 1,000 | 6 | 100,000 |
| tUSDT | 1,000 | 6 | 100,000 |
| tETH | 1 | 18 | 100 |
| tBNB | 2 | 18 | 500 |
| tSOL | 10 | 9 | 5,000 |
| tBTC | 0.05 | 8 | 5 |

> **These are not the real coins.** tUSDC, tUSDT, tETH, tBNB, tSOL and tBTC are test stand-ins with the
> same decimals as the coins they are named after, so you can try every app with familiar assets. They
> are not backed by anything, have no value and exist on the testnet only; the contract refuses to be
> deployed on mainnet. Each picture carries a TEST label. Anyone can mint more through the contract's
> public `mint` function, up to the cap per call.

Their addresses are on the faucet page; each contract is verified on the testnet explorer.

## Private transactions

Private transactions (Privacy Pools) let you send t{{BASE_SYMBOL}} without a public link between sender and
receiver, while keeping a way to prove where the money came from.

1. **Unlock**: your wallet signs a message that creates your private keys. It costs nothing. Keep the
   recovery key the page shows; it opens your private balance on any device.
2. **Deposit** at least 0.01 t{{BASE_SYMBOL}}. The deposit is checked and approved after a short waiting
   time (about 10 minutes on the testnet).
3. **Withdraw** to any address privately through the relayer: it pays the network fee for you. Each
   private withdrawal costs 5% of the amount, paid to the OysBio vault; the page shows the fee and what
   the receiver gets before you confirm. You can also withdraw directly from your own wallet, which
   links that wallet to the withdrawal.
4. **Report**: you can make a report that shows an auditor which deposits a withdrawal came from,
   without making it public.

A deposit that is flagged can only go back to the address that made it.

## Private: send, swap and bridge

The [Private](/private) page puts your private balance at the centre and spends it three ways. It uses
the same keys as the private transactions page, so both show the same balance.

1. **Add**: t{{BASE_SYMBOL}} goes straight into the pool. tUSDC, tUSDT, tETH or sepETH from your wallet,
   or ETH from Sepolia, goes to a one-time deposit address that swaps it to t{{BASE_SYMBOL}} and adds it
   to your private balance. Adding is public, like any deposit, and the amount can be spent privately
   after the approval wait (about 10 minutes).
2. **Send** t{{BASE_SYMBOL}} to any address.
3. **Swap**: the receiver gets tUSDC, tUSDT, tETH or sepETH instead.
4. **Bridge**: the receiver gets ETH on Sepolia.

Every payment is a private withdrawal: your device makes the proof and the relayer sends it, so no
wallet of yours signs it or pays its gas. Swaps and bridge transfers go through OysBio Intents: the page
asks for a quote, checks that the one-time deposit address really belongs to that quote, and only then
sends the withdrawal to it. That address can only swap at or above the quoted minimum and deliver as the
quote says; if it cannot settle within 30 minutes, the t{{BASE_SYMBOL}} goes to the receiver's address on
this chain instead, never back to your wallet. The deposit address swaps through the OysBio DeFi pools
itself, at the pools' price: there is no solver inventory and no spread. Costs: the relayer fee of 5% and
the pool fee of 0.3% per pool on the way.

> **One payment spends one deposit.** The most you can send in one go is your largest approved deposit;
> what is left of it stays in your private balance.

> **Not on mainnet yet.** Private transactions come to mainnet only after an independent security
> audit, a legal opinion and the owner's approval.

## Off-chain transfers

On the [Off-chain transfers](/private/balance) page you pay t{{BASE_SYMBOL}} in once and then send it to
anyone with a signature. A transfer is a line in OysBio's books, not a transaction, so the explorer has
nothing to show.

| Step | In the explorer | At OysBio |
| --- | --- | --- |
| Add | your address, the amount, the time | the same |
| Send | nothing | sender, receiver, amount, time |
| Withdraw | the receiving address, the amount, the time | the same, and whose balance it left |

1. **Open** your balance with a signature. It is not a transaction and costs nothing.
2. **Add** coins from your own wallet, at least 0.01 t{{BASE_SYMBOL}}. They count after 20 blocks, about a
   minute. Coins sent from an exchange or a contract cannot be matched to you.
3. **Send** to any address, free and at once. The receiver opens the same page with that address and
   finds the coins. A transfer cannot be undone.
4. **Withdraw** to any address for a small fee that pays the gas, at once or at a moment chosen by
   chance within a day.

> **OysBio holds these coins and sees every transfer.** If you want privacy from OysBio as well, use
> Private transactions above: there your own device proves the payment and nobody holds your coins.

Every 10 minutes all balances are written into one published fingerprint. "Check my balance" makes your
device check that your balance is in it, and your wallet that the coins are on the chain. It shows you
nothing about others. That the total is right can only be checked by somebody who sees every balance, and
nobody from outside has done that yet.
