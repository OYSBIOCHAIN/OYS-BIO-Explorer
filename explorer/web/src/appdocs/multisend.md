# Multi-Send

[Multi-Send](/multisend) pays many addresses at once: salaries, rewards, an airdrop.

## How to send

1. Choose the asset: {{SYMBOL}} or a token.
2. Add the recipients: **Paste a list** (one line per payment, `address, amount`), load a CSV file (the
   page offers a **CSV template**), or type rows with **Add a row**. **Same amount for everyone** fills
   one amount for all.
3. The page checks every line. **Merge duplicates** and **Remove rows with errors** clean the list; the
   summary shows the total, your balance after, and the network fee.
4. For a token, approve the Multi-Send contract for the total (one wallet confirmation).
5. Press **Review and send** and confirm.

Long lists are split into several transactions by their real gas cost, never by a fixed count. If you
stop halfway, **Continue with the remaining batches** picks up where it stopped.

The contract is `OysBioMultiSender` version 2, verified on the explorer, with an emergency pause held by
the guardian Safe.
