# Private transfers

Pay t{{BASE_SYMBOL}} from a private balance with a zero-knowledge proof that your own device makes. The validators
check the proof; they do not see who pays whom or how much. Testnet only, with test coins.

This is an optional service next to the chain. OYS itself stays a transparent coin, and every transaction on the
chain is public.

> **Private from the public, the explorer and the validators. Not anonymous:** an offline disclosure key can open a
> single transfer when the law requires it. Not independently audited.

## Your first private transfer

1. **Open** [Private transfers](/shielded) and sign the key text, twice the first time. It moves no coins. Whoever
   has this signature can spend your private balance, so give it on `app.oys.bio` only.
2. **Register**: the first time your wallet also signs your private address, so that others can pay you. That an
   address has one is public.
3. **Add** at least 1 t{{BASE_SYMBOL}} from your wallet. This is an ordinary transaction. The coins count after 20
   blocks, about a minute.
4. **Send**: enter the address and the amount. Your device makes the proof, which takes some seconds, longer for a
   list. The first time it loads the circuit files. A transfer cannot be undone.
5. **Withdraw** to any address that is not a contract. The vault pays it in about a minute, or in parts when the limit
   of the chain for 24 hours is used up.

Whoever is to be paid privately opens the page once first. Somebody who has never opened it has no private address.

## What it costs

| What | Price |
| --- | --- |
| Send to one wallet, or withdraw | 0.01 t{{BASE_SYMBOL}} |
| Send to 2 to 31 wallets in one go | 0.1 t{{BASE_SYMBOL}} |
| Add | the network fee of the transaction |

A send to several wallets has one proof: all of them are paid, or none.

## Who can see what

| Step | In the explorer | At the validators |
| --- | --- | --- |
| Send | nothing | a proof and sealed notes |
| Balance | nothing | nothing |
| Add | your address, the amount, the time | the same |
| Withdraw | the receiving address, the amount, the time | the same |

The proof tells the validators that a transfer is right. It does not tell them who pays, whom, or how much.

> **Adding and withdrawing are visible on the chain with their amounts.** The same amount going in and out soon after
> can be connected by anybody. Use other amounts, another address and some time in between.

## Your balance of version 1

Version 1 has ended. Every balance of it was moved over, and only its own address can take it:

- **As a private balance.** Open the page with the same wallet. The balance comes as a private entry shortly after your
  private address is registered.
- **Back to your address.** Without a private address, open **Withdraw** and sign the text there. The whole balance
  goes back to the same address on the chain, in public.

## What you trust

- All three validators are run by OysBio on the testnet. They cannot spend your coins or see them, but together they
  could stop the service or refuse a transfer.
- The second phase of the trusted setup of the circuits was made by OysBio alone so far. An outside contribution is
  required before any mainnet use.
- The disclosure key is made of two halves. On the testnet OysBio keeps both, apart from each other and never on a
  server.
- This page comes from OysBio's web server, and the checks run in it.

Private transfers come to mainnet only after an independent audit.
