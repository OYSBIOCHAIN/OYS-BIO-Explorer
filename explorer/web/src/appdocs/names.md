# Wallet names

[Names](/names) gives your wallet a short name, such as yourname, that people can remember and send to instead of a long address. The first name is free and needs no coins.

## Take your first name

1. Open [Names](/names) and connect your wallet.
2. Type a name of 5 to 10 characters: a-z and 0-9 only, never starting with 0x. The page says at once whether it is
   free, and suggests others when it is taken.
3. Press **Take …, free** (the button shows your name). Your browser does some work first: short names take more work, up to a few
   minutes, so keep the page open.
4. Your wallet signs twice: once for a hidden reservation, once for the name itself. Signing costs nothing. The free
   relay sends both and pays the gas, so you need no {{SYMBOL}}.

The reservation hides the name until it is yours, so nobody who sees your request can take the name first.

On Mainnet, OysBio Wallet releases before 0.10.15 do not sign Names requests. Chrome updates the wallet by itself; until it
has, use another wallet (MetaMask, for example) for the free name. Buying a name works with the OysBio Wallet.

## Extra names

Once your wallet has its name, each extra name costs **1,000 {{SYMBOL}} once**, plus gas, paid from your wallet to the
fee vault. A bought name never expires and needs no renewal. Your wallet sends the reservation and the registration
itself; the relay is not used.

## Keep, move or give up a name

- **Renew, free**: a free name lasts a year and renews free for the wallet that registered it, one free renewal per
  wallet each period. After it ends, that wallet has 30 more days to renew it before anyone else can take it. A free
  name that came to your wallet from someone else (bought on the NFT market or sent to you) does not renew free: keep
  it by paying **1,000 {{SYMBOL}} once** to make it permanent before it expires, or it runs out on its expiry date.
- **Make primary**: the name others see for your wallet. A name you received or bought does not become your primary
  name by itself.
- **Transfer**: every name is an NFT (ERC-721). Type the receiving address twice; payments sent to the name then go
  to the new holder. You can also sell a name on the NFT market.
- **Release**: anyone can take the name after this. A bought name's fee is not paid back.
- **Cancel unused signatures**, where the page shows it: voids every name signature of your wallet that was not used yet.

## Look up a name

Type a name or an address under **Look up**. No wallet is needed. The page shows the address the name points to and
the history of the name: registrations, renewals and transfers. Names also work in the explorer search box.

## Safety

- The address is what counts: check it before you send, above all after a name changed hands.
- Names that look alike (0 and o; 1, i and l; 5 and s; 8 and b) count as the same name, so nobody can take a twin of yours.
- The relay can never take or move a name without your wallet's signature. Sign name requests only on app.oys.bio.
- The free relay has daily limits per connection and per wallet; the [Names](/names) page shows them.
- Names are optional. Your wallet works the same without one.
