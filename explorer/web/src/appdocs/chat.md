# Chat

[Chat](/chat) writes messages into {{NAME}} for good, to any address: public ones that anyone can read, and private ones that only the receiver and you can read.

## A public message without opening Chat

On the first screen of [Chat](/chat), under **Or send a public message now**, type the address and the text and
press **Send public message**. Or open the address in the explorer, choose the **Messages** tab and write it there.
No chat key and no signature are needed; your wallet sends one transaction. Anyone can read the text, for good.

## Open your chat

1. Connect your wallet and press **Open chat**.
2. Your wallet signs a fixed text. It costs nothing and sends no transaction. The first time it asks twice,
   to make sure your wallet always signs it the same way. The signature makes your chat keys on this device.
3. Press **Publish chat key** and confirm one transaction. Others can now write to you. The same wallet
   has the same keys on every device, so there is nothing to back up.

Sign the text only on app.oys.bio: a site that has this signature can read your messages.

## Write a message

1. Type the address, an OysBio name (such as yourname) or the name of a saved contact in **New message** and press **Write**. Or open an address
   in the explorer and choose the **Messages** tab.
2. Choose the kind:
   - **Public**: your own transaction, as plain text. Anyone can read it on the chain.
   - **Private**: locked for the receiver and you. The chat relay posts it with other messages and pays the gas,
     so the chain shows neither side. If you send {{SYMBOL}} with it, it goes from your wallet instead: the chain
     then shows both addresses and the amount, never the text.
3. To send {{SYMBOL}} with a message, enter the amount in **Send {{SYMBOL}} with it**; the coins reach the receiver
   in the same transaction.
4. Write up to 1,500 bytes and press **Send**. **Reply** under a message quotes it.

**To an address that has not opened Chat.** A public message reaches it at once. A private one is locked for you
first and marked **Waiting for them to open Chat**. Once they have published their chat key, your app hands it to
them, free, the next time you open your messages. Only you and they can read it.

**Contacts.** Press **Save contact** in a conversation to give the address a name. Names stay in this browser,
for this wallet, and never go on the chain.

**In the explorer.** Every address page has a **Messages** tab: public messages with their text, locked ones marked
*Locked*. Press **Read my locked messages** on that page and sign the fixed text to read the ones written to or by
your wallet. The fixed text names app.oys.bio and explorer.oys.bio: sign it nowhere else, because a site with this
signature can read your messages and write in your name.

## After a private transfer

When a [private transfer](private) to one address is done, the page offers **Add a private message for the
receiver**. Write it and press **Send message**: it reaches the receiver as a private message that names the
amount. You need a published chat key for it.

## Groups

Open **Groups** beside **Chats**. To make one, give it a name, choose who can read it and list the members (addresses,
OysBio names or saved names, one per line, up to 99 besides you):

| | Private group | Public group |
|---|---|---|
| Who reads | the members only | anyone with the group link |
| Who writes | the members | the members you add; messages from others are not shown |
| Remove someone | the group gets a new key they do not get: they cannot read what comes after | what they write is no longer shown; they can still read, like anyone with the link |
| New member | reads from the moment they are added (the group gets a new key) | reads everything |

You made the group, so you are its admin: under **Members** you add and remove people, and a public group shows its link
to copy. In a private group every change of members gives the group a new key. A member can leave the group: you are
told and offered to remove them; until you do, they still hold the key and could read it. If you change the members in
two windows or devices at once, nobody can write until you press **Give the group a new key**: everyone that either change
removed stays out, and anyone only one change added must be added again. A message sent with the old key just after a
change is marked; its sender always sees it. Someone who has not opened Chat yet gets the key when they have and you open your
chat. Group messages go through the relay like private messages: free for you, and the chain shows no member.

To read a public group, paste its link under **Read a public group**; a link you open from an address asks first. The links you open stay in this browser only.
Groups need the relay. OysBio Wallet shows group messages from 0.10.8; with an older release, open Chat on the site for them.

## In OysBio Wallet

In [OysBio Wallet](https://oys.bio/wallet) 0.10.0 or later, press **Chat** on the home of {{NAME}} (from 0.10.18 the
**Chat** tab, then **Open Chat**): the same Chat opens
inside the wallet's own window, with no website. While the wallet is unlocked it opens by itself. The wallet tells you
when something comes in: a count on **Chat** and **Private**, a line on the home and a number on its icon. Under
**Settings, Notifications** you see the list, and you can turn the check off or add alerts on your computer, which never
show the text of a message.

## What to know

| | |
|---|---|
| Who can read it | a public message: anyone. A private one: the receiver and you; the explorer, the relay and OysBio see only locked bytes |
| How long it stays | for good: nobody can change or delete a message, also not you |
| Size | every private message has the same size on the chain, whatever its text |
| Public messages | nobody checks them: never follow a link or an instruction in a message you did not expect |
| Warnings | a message posted by another account than the one it names, written for the other network, or not signed is marked in red |
| Copies | anyone can post a copy of a private message again; Chat shows each message once, where it first appeared, with a note |
| Busy relay | when the relay is busy, Chat offers to send a private message from your wallet: the chain then shows both addresses, never the text |

The contract `OysBioChat` has no owner and no fee, and its source is verified on the explorer. How it
works in detail: [docs.oys.bio/chat](https://docs.oys.bio/chat).
