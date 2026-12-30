# OysBio Dollar

[OysBio Dollar](/dollar) exchanges USDC on Base for OYSD on OysBio Chain, and OYSD back for USDC. One OYSD is meant to be worth one US dollar.
The exchange is one for one and OysBio takes no fee. You pay the network fee of the chain you send on. The smallest amount is 10.

## USDC to OYSD

You need USDC and a little ETH, both on Base.

1. Open [OysBio Dollar](/dollar), connect your wallet and choose **USDC to OYSD**.
2. Type the amount and press **Exchange for OYSD**. Your wallet asks to use Base; approve the payment.
3. Base needs up to 25 minutes to make the payment final. OysBio then confirms it by hand, and the OYSD arrive in the same
   wallet on OysBio Chain.

Use an ordinary wallet for this. OYSD go to the address that paid, so USDC sent from an exchange or from a contract wallet may
end up where you cannot reach them. Always pay from the page, not to an address someone gives you.

## OYSD to USDC

You need OYSD and a little {{SYMBOL}} for the network fee.

1. Choose **OYSD to USDC**, type the amount and press **Exchange for USDC**.
2. The OYSD are destroyed at once, and the contract records what you are owed.
3. OysBio pays the USDC on Base to the same address. Every payout is confirmed by hand, so it is not instant.

The page lists your exchanges with their state. You can close it; what is under way goes on without it.

## What stands behind OYSD

- New OYSD are only made for USDC that reached the reserve on Base. The contract cannot look at Base itself: OysBio checks the
  payment, and the contract records which payment each new coin was made for and accepts it once. Anyone can compare the
  reserve with the coins in circulation; the page shows both.
- The contract has no function that freezes a balance or takes coins from a holder. Making new coins can be paused; giving OYSD
  back cannot.
- The reserve is held by OysBio in a multisig wallet that needs three of four signatures. The contract on OysBio Chain cannot
  pay out the USDC by itself, so you depend on OysBio for the payout. USDC has risks of its own as well.

The contract of OYSD is [0x2BEE127ECB52c13183c426657253dA8848407175](https://explorer.oys.bio/address/0x2BEE127ECB52c13183c426657253dA8848407175).
Check it before you accept OYSD from anyone: another token can carry the same name.
