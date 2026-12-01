# NFT pictures, JSON and folders

On [Create](/create), choose **Add NFTs** and pick your collection. There are three ways to add NFTs.

## One NFT

Choose **One NFT**, then:

- **Picture**: upload a file, or give a link (`https://`, `ipfs://` or `ar://`). An uploaded picture
  is made small (about 12 KB) and stored on the chain inside the NFT's data, so it never depends on a
  web host. For full-resolution art, use a link.
- **Name** and **Description**.
- **Traits** (optional): pairs such as Color = Teal. Marketplaces show them as properties.

Press **Mint NFT**. The NFT goes to you, or to the address under **Send them to**.

## A set from JSON

Choose **A set from JSON** to mint many NFTs at once, each with its own data. Give the page:

1. **The JSON**: one file with a list, or several files `1.json`, `2.json` … chosen together (they are
   put in number order).
2. **Pictures** (optional): the picture files the JSON refers to by name.

Each entry uses the common NFT metadata format:

```json
[
  {
    "name": "Reef #1",
    "description": "The first reef of the collection.",
    "image": "1.png",
    "attributes": [
      { "trait_type": "Color", "value": "Teal" },
      { "trait_type": "Rarity", "value": "Rare" }
    ]
  },
  { "name": "Reef #2", "image": "ipfs://bafy…/2.png" },
  { "name": "Reef #3", "image": "https://example.org/reef/3.png",
    "attributes": [ { "trait_type": "Level", "value": 3, "display_type": "number" } ] }
]
```

- `name` is required. `description`, `image`, `attributes`, `external_url` and `animation_url` are
  kept.
- `image` is either the name of one of the chosen picture files (it is made small and stored on the
  chain) or a link.
- The page shows how many NFTs it read, how many pictures it will upload, any missing pictures, and
  how many transactions it needs. Large sets are minted in batches of up to 100 NFTs; your wallet asks
  once per batch. If you stop halfway, the NFTs not yet minted stay in the list, so pressing the button
  again continues without minting anything twice.

The page can give you an example file: **Download an example file** under **JSON format**.

## A folder of 115 (or 10,000)

For a numbered drop, such as 115 pictures, the folder way is the simplest and cheapest:

1. Make a folder with the pictures and one metadata file per NFT, named `1.json` to `115.json`. In each
   file, `image` points to the picture, for example `ipfs://<pictures folder>/1.png`.
2. Upload the folder to IPFS (for example with Pinata, Filebase or NFT.Storage) and copy its link,
   `ipfs://<folder>/`.
3. Create the collection with **A fixed number** = 115 and **In my IPFS or web folder** = that link.
4. In **Add NFTs**, choose **By number from the folder**, enter 115 and press **Mint 115 NFTs**.

All 115 are minted in one transaction (up to 500 per transaction). NFT number N shows `N.json`.

> **Freeze when it is right.** While the collection is not frozen, the owner can correct the folder
> link (`setBaseURI` on the explorer). When everything is right, call `freezeMetadata` to make the
> link final; buyers can check `metadataFrozen` on the explorer.

## Seeing your NFTs

Open the collection on the explorer: each NFT shows its picture, name and traits, read from the chain
or the folder. Wallets and marketplaces read the same data.
