# Payments

[Payments](/pay) makes a payment request: a QR code and a link that carry your address, the network and the amount. The payer checks them and approves the payment in the wallet.

## Ask for an amount

1. Open [Payments](/pay). No wallet is needed; with one connected, your address is filled in.
2. Type the amount in {{SYMBOL}}. The code and the link are ready at once.
3. Show the code, save it as a picture, or press **Copy payment link** and send the link.

The request is made in your browser and sent nowhere. The payment goes straight to your address: OysBio never holds it and
takes no part of it. The payer pays the usual network fee.

## Pay a request

In OysBio Wallet, press **Pay**, then scan the code with the camera, choose a picture of it, or paste the link. The wallet
shows the receiver, the network and the amount, and sends nothing until you approve. Other wallets that read EIP-681
payment links can use the same code.

## Before you hand something over

- A picture that says "paid" proves nothing. Look at your balance, or at your address in the explorer.
- Wait until the payment's block is marked final in the explorer. Payments on the chain cannot be reversed.
- When you pay, compare the first and last characters of the receiver with what the other side tells you.

Requests in a token, and payments that carry an order number, are described for developers at
[docs.oys.bio/payments](https://docs.oys.bio/payments).
