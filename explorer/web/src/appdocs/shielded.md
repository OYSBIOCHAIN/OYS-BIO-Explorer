# Private transfers

Pay t{{BASE_SYMBOL}} from a private balance with a zero-knowledge proof that your own device makes. The validators
check the proof; they do not see who pays whom or how much. Testnet only, with test coins.

This is an optional service next to the chain. OYS itself stays a transparent coin, and every transaction on the
chain is public.

> **Private from the public, the explorer and the validators. Not anonymous:** an offline disclosure key can open a
> single transfer when the law requires it. Audited internally; an external audit will be commissioned once funding is
> available.

In [OysBio Wallet](https://oys.bio/wallet) 0.10.0 or later the same page opens inside the wallet: press **Private** on
its home. The wallet also tells you when a private transfer comes in, while it is unlocked.

## Your first private transfer

1. **Open** [Private transfers](/shielded) and sign the key text, twice the first time. It moves no coins. Whoever
   has this signature can spend your private balance, so give it on `app.oys.bio` only.
2. **Register**: the first time your wallet also signs your private address, so that others can pay you. That an
   address has one is public.
3. **Add** at least 1 t{{BASE_SYMBOL}} from your wallet. This is an ordinary transaction. The coins count after 20
   blocks, about a minute.
4. **Send**: enter the address and the amount, and choose where it arrives. In **their private balance** nobody sees the
   transfer. Your device makes the proof, which takes some seconds, longer for a list. The first time it loads the
   circuit files. A transfer cannot be undone.
5. **Take coins out**: in Send, choose **their wallet**. They arrive as ordinary coins at any address that is not a
   contract, also your own. This is a withdrawal: the address and the amount are public. The vault pays it in
   about a minute, or in parts when the limit of the chain for 24 hours is used up.

Whoever is to be paid privately opens the page once first. Somebody who has never opened it has no private address.

## Paying a whole list

Choose **Upload a list** and take a CSV or text file with one wallet and one amount on each line, up to 1,000 lines. From
Excel, save the sheet as CSV. The file is read on your device and is not sent anywhere.

```
address,amount
0x1111111111111111111111111111111111111111,1.5
0x2222222222222222222222222222222222222222,20
```

Lines that cannot be paid are marked, for example a wallet that has not opened its private balance yet. You can leave them
out and save them as a file. A list of more than 31 wallets goes out in several sends, one after the other; keep the page
open until the last one. If it stops in between, the wallets that were not paid are still in the form.

## What it costs

| What | Price |
| --- | --- |
| Send to one wallet | 0.01 t{{BASE_SYMBOL}}; 0.1 t{{BASE_SYMBOL}} when the amount needs three or four pieces of your balance |
| Send to 2 to 31 wallets in one go | 0.1 t{{BASE_SYMBOL}} |
| Add | the network fee of the transaction |
| Withdraw | **5% of the amount the receiver gets**, paid on top of it, and the price of a send to one wallet |

The 5% go to the [fee vault of the chain]({{EXPLORER}}/address/0xe6063c83766d29dc35956c3389674b00a92c64ea). A transfer between
private balances does not pay them: its price is public, and a price that follows the amount would show the amount.

A send to several wallets has one proof: all of them are paid, or none.

## Who can see what

| Step | On the public chain | At the validators |
| --- | --- | --- |
| Send | nothing | a proof and sealed notes |
| Balance | nothing | nothing |
| Add | your address, the amount, the time | the same |
| Withdraw | the receiving address, the amount, the time | the same |

The proof tells the validators that a transfer is right. It does not tell them who pays, whom, or how much.

> **Adding and withdrawing are visible on the chain with their amounts.** The same amount going in and out soon after
> can be connected by anybody. Use other amounts, another address and some time in between.

The pages of the explorer do not list what goes in and out of the vault. That is only how the explorer shows it: every
deposit and every withdrawal stays public on the chain, can be opened by its hash, and can be read from any node.

## Your balance of version 1

Version 1 has ended. Every balance of it was moved over, and only its own address can take it:

- **As a private balance.** Open the page with the same wallet. The balance comes as a private entry shortly after your
  private address is registered.
- **Back to your address.** Without a private address, open **A balance of version 1?** on the page and sign the text there. The whole balance
  goes back to the same address on the chain, in public.

## What you trust

- All validators are run by OysBio on the testnet. They cannot spend your coins or see them, but together they
  could stop the service or refuse a transfer.
- The second phase of the trusted setup of the circuits was made by OysBio alone, without a contribution from outside.
  You trust OysBio not to have kept its secret parts.
- The disclosure key is made of two halves. On the testnet OysBio keeps both, apart from each other and never on a
  server.
- This page comes from OysBio's web server, and the checks run in it.
