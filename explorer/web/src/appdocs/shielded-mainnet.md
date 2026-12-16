# Private transfers

An optional trial on mainnet: pay {{SYMBOL}} from a private balance with a zero-knowledge proof that your own device
makes. The validators check the proof; they do not see who pays whom or how much. Nothing on OysBio Chain needs it, and
nobody uses it unless they open the page.

OYS itself stays a transparent coin, and every transaction on the chain is public.

> **Private from the public, the explorer and the validators. Not anonymous:** an offline disclosure key can open a
> single transfer when the law requires it. Not independently audited. Add only what you can do without.

## What a trial means here

| Limit | Value |
| --- | --- |
| All coins in the vault together | 100,000 {{SYMBOL}} at most |
| Smallest deposit | 1 {{SYMBOL}} |
| Deposits | until 1 June 2027, 00:00 UTC, then they end by themselves |
| Out of the vault in 24 hours | 25% of what it held, at least 10,000 and at most 50,000 {{SYMBOL}}; half of it at once, the rest over the day |
| Where | not offered in the United States, the European Union and some other countries |

The trial ends before the release of 1 July 2027. First the deposits stop, on 1 June 2027; nothing else changes on that
day. Private transfers are switched off later in June, and from then on the page is there for withdrawing only. Balances
are paid out after that as before, from every country.

**Withdraw by 10 June 2027.** A full vault takes about 15 days to empty, the trial is closed at the end of that month,
and a withdrawal needs the service of the three validators.

## Your first private transfer

1. **Open** [Private transfers](/shielded) and sign the key text, twice the first time. It moves no coins. Whoever
   has this signature can spend your private balance, so give it on `app.oys.bio` only.
2. **Register**: the first time your wallet also signs your private address, so that others can pay you. That an
   address has one is public.
3. **Add** at least 1 {{SYMBOL}} from your wallet. This is an ordinary transaction. The coins count after 20 blocks,
   about a minute.
4. **Send**: enter the address and the amount. Your device makes the proof, which takes some seconds, longer for a
   list. The first time it loads the circuit files. A transfer cannot be undone.
5. **Withdraw** to any address that is not a contract. The vault pays it in about a minute, later when many
   others are in front, or in parts when its limit for 24 hours is used up.

Whoever is to be paid privately opens the page once first. Somebody who has never opened it has no private address. A
private address on mainnet starts with `oys1`, one on the testnet with `oyst1`; neither works on the other network.

## What it costs

| What | Price |
| --- | --- |
| Send to one wallet, or withdraw | 0.01 {{SYMBOL}}; 0.1 {{SYMBOL}} when the amount needs three or four pieces of your balance |
| Send to 2 to 31 wallets in one go | 0.1 {{SYMBOL}} |
| Add | the network fee of the transaction |

A send to several wallets has one proof: all of them are paid, or none. Everybody together can make 100,000 transfers a
day; a send to several wallets counts as 31, and the last 20,000 are kept for withdrawals
that need at most two pieces of a balance.

## Who can see what

| Step | In the explorer | At the validators |
| --- | --- | --- |
| Send | nothing | a proof and sealed notes |
| Balance | nothing | nothing |
| Add | your address, the amount, the time | the same |
| Withdraw | the receiving address, the amount, the time | the same |

The proof tells the validators that a transfer is right. It does not tell them who pays, whom, or how much. The server
that takes your order sees your internet address and the time, as with every web page.

> **Adding and withdrawing are visible on the chain with their amounts.** The same amount going in and out soon after
> can be connected by anybody. Use other amounts, another address and some time in between.

## What you trust

- The coins lie in a [public contract]({{EXPLORER}}/address/{{PRIVATE_VAULT}}) whose source is verified in the explorer. They leave it only with
  the signatures of all three validators. One validator alone can stop payments for a while. If one of them is away,
  withdrawals wait until it is back.
- All three validators of this service are run by OysBio. They cannot see your transfers, but together they could stop
  the service or refuse a transfer, and together they control the vault.
- The rules of the vault can be changed only by the OysBio Treasury, 48 hours after everybody could see the change.
- The second phase of the trusted setup of the circuits was made by OysBio alone, without a contribution from outside.
  You trust OysBio not to have kept its secret parts.
- The disclosure key is made of two halves. OysBio keeps both, apart from each other and never on a server.
- This page comes from OysBio's web server, and the checks run in it.
- OysBio reviewed the circuits, the contract and the service itself. Nobody independent has.
