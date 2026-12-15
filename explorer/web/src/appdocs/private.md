# Send privately

Send t{{BASE_SYMBOL}} to one wallet or to many with a signature: no transaction, no gas fee, nothing in the
explorer. Testnet only, with test coins.

Only the sender and the receiver can read a transfer afterwards. The validators check it at the moment it
is sent and do not keep a readable copy.

## Your first private transfer

1. **Open** [Send privately](/private) and sign. The signature makes the key that reads your history, so
   give it only on `app.oys.bio` or in the OysBio Wallet. The first time there is a second signature that
   lets this key open your history. Neither of them moves coins.
2. **Add** at least 1 t{{BASE_SYMBOL}} from your wallet. This is an ordinary transaction. The coins count
   after 20 blocks, about a minute.
3. **Send**: enter the address and the amount and sign. The page says "sent" when two validators have
   signed, usually within a second. A transfer cannot be undone.
4. **Withdraw** to any address that is not a contract, for a fee of 0.001 t{{BASE_SYMBOL}}. The coins normally
   leave within a minute.

The receiver needs nothing: whoever has the key of the address opens the same page and finds the coins. The
first amount for an address without a private balance is at least 1 t{{BASE_SYMBOL}}.

## Many wallets at once

Press **Add a wallet** for more lines, or **Paste a list** with one `address, amount` on each line (a CSV
file works too). With **Same amount for each** a list of addresses is enough.

- 2 to 200 wallets, each of them once, at least 0.01 t{{BASE_SYMBOL}} each.
- One signature, one order: all of them are paid, or none.
- A line with a mistake says what is wrong. Amounts use a point: 1.5, not 1,5.
- Before you sign you see the number of wallets, the sum, what is left and a code of the list. Your wallet
  shows the same number, sum and code.
- Each wallet sees only its own line. Two receivers who compare their receipts can see that they were paid by
  the same order.

## Who can read what

| Step | In the explorer | At the validators |
| --- | --- | --- |
| Send | nothing | checked when it is sent, then kept encrypted for the sender and the receiver |
| Add | your address, the amount, the time | the same |
| Withdraw | the receiving address, the amount, the time | checked when you ask, then the same as everybody |

> **Adding and withdrawing are visible on the chain with their amounts.** The same amount going in and out
> soon after can be connected by anybody.

If the receiver never opened a private balance, the entry waits at the validators until they do. Until then
the validators could read it.

## Where the coins are

The coins of all private balances lie in the private vault, an account of the chain itself. It has no key
and is not a contract: the rules of the chain let coins leave it only with the signatures of two of the
three validators, and limit how much can leave in 24 hours.

Every 10 minutes the validators sign how much the vault holds, how much is owed to everybody, and a
fingerprint of all balances. **Check my balance** makes your device check that your balance is in that sum,
and your wallet that the coins are on the chain.

> **Add coins from this page only.** Coins that an exchange or a contract sends to the vault belong to no
> balance, and there is no way to get them back.

## What you trust OysBio with

- All three validators that sign are run by OysBio on the testnet. One server alone can stop the service, but
  not spend your coins. Two of them together write the book.
- OysBio can pause sending and withdrawing. Balances are kept and can be read during a pause.
- This page comes from OysBio's web server, and the checks run in it. The OysBio Wallet has its own copy of them
  and does not depend on that server.
- The web server keeps the internet address and the time of requests for 14 days, not what is in them.
- There has been no independent audit yet. Private transactions come to mainnet only after one.

Every entry of your history has a receipt with the signatures of two validators. You can save it and show it
to somebody as proof of that one transfer.

Building something? The JSON-RPC methods are in the
[developer docs](https://docs.oys.bio/private-transactions).
