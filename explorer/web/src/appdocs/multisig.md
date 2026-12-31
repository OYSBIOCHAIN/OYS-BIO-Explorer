# Multisig

A multisig (Safe) is a wallet that belongs to several owners and needs a set number of them to approve
before anything moves, for example 2 of 3. One lost or stolen key is not enough to take the funds.

The contracts are Safe 1.4.1, the standard most EVM chains use for treasuries, byte for byte the same
code as on Ethereum.

## Create a Safe

1. Open [Multisig](/multisig) and choose **Create a Safe**.
2. Add the owners' addresses and choose how many must approve.
3. Confirm in your wallet. The Safe's address appears; send {{SYMBOL}} or tokens to it like to any
   address.

## Move funds

1. One owner **proposes** a transfer: receiver, amount, coin or token.
2. The other owners open the Safe on the same page and **sign** in their own wallets. Signing costs no
   fee; the explorer keeps the signatures until the transaction runs.
3. When enough owners have signed, anyone presses **Execute** and pays the fee. The funds move.

Read the receiver and the amount on the page and in your wallet before you sign. The page works out the hash
of every transaction by itself; a row that does not match what the explorer sent cannot be signed.

## Reject a transaction

A signature cannot be taken back, so a wrong transaction is stopped by another one with the same number:

1. Press **Reject** on the transaction. This proposes an empty transaction with the same number.
2. The owners sign it. It needs as many signatures as any other transaction.
3. Press **Execute** on the rejection. When both have enough signatures, the page puts the rejection first.

After that the rejected transaction can never run. The history shows it as **Replaced**.

## Keep the keys apart

Every owner should use a wallet on a separate device. Never keep two owners' keys in one place.
