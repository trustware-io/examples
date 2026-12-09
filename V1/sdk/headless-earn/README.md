# Trustware Earn · headless SDK

A Next.js page that uses Trustware Earn through the SDK's headless core, with your own UI and an injected EVM wallet:

1. Find a vault with `Trustware.searchVaults`.
2. Deposit into it from a token on your wallet's current chain, by passing `vault` to `Trustware.buildRoute`.
3. Show the wallet's positions with `Trustware.getVaultPositions`.
4. Withdraw a whole position with `Trustware.getVaultRedeemActions` and `Trustware.sendVaultRedeemTx`.

It follows [Build Earn with the headless core](https://docs.trustware.io/guides/earn-headless). For the prebuilt screen instead, see the [Earn widget example](../widget/eoa_earn_example).

Earn is not the same as the [synchronous vault deposit](../headless-vault-deposit) example. That one encodes its own deposit call as a `hooks.postHook`, and handles positions and withdrawals itself. Here Trustware builds the deposit call from `vault: { vaultId, network }`, and Earn's position and withdrawal methods cover the vault.

## Run

Requires Node 24 and `@trustware/sdk` 1.1.17 or later (this example pins 1.1.19). From this directory:

```sh
npm ci --ignore-scripts
cp .env.example .env.local   # add a browser-safe key restricted to your origin
npm run dev
```

Open http://127.0.0.1:3000. Without a key, the page shows a notice and calls nothing. With a key, nothing is called until you click **Connect wallet**, which validates the key with Trustware. Search runs only when you click **Search vaults**, one page of up to 10 vaults at a time.

## Follow the code

- [`app/earn.ts`](app/earn.ts): every Trustware call, and the checks around them.
- [`app/earn-app.tsx`](app/earn-app.tsx): the page, which calls those functions.
- [`app/client.tsx`](app/client.tsx): initializes Trustware on Connect and passes in the real SDK.

## What the example handles

**Finding a vault**

- A vault in the search results is not a promise that a deposit can be built. When Trustware can't build one, `buildRoute` throws a `RouteError`, and the page shows its reason.
- A `503` means vault data is temporarily unavailable. The page says so and keeps your filters. It doesn't retry, and it doesn't widen the filters for you.
- **Load more** fetches the next page of the search on screen. Editing a filter clears those results, so a new search starts from page one.

**Depositing**

- The source is a token on the wallet's current chain. Enter its address, or `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` for the native token, and an amount in its base units. The destination is the vault's chain and asset, and the position is credited to the connected wallet.
- Nothing is sent until you review the deposit and click **Confirm deposit**. The SDK then requests any token approval the route lists for the exact amount, waits for it to confirm, and sends the deposit. Your wallet can ask twice.
- The page refuses a route that is sponsored, is not on the source chain, or asks for an approval of another token or a larger amount.
- **Submitted** is not **settled**. The page records the receipt, polls status, and reports route settlement when status is `success`. Load positions to check vault credit; a new position can take up to a minute to appear. If the vault deposit call fails, some providers return the delivered tokens to the wallet instead; this fallback is not guaranteed. Check positions and the destination transaction before trying again.

**Positions**

- A position's USD value is `lpToken.balanceUsd`. `asset.balanceUsd` is the wallet's whole balance of that asset, repeated on every row.
- `asset.positionValueInAsset` is in the asset's base units, so it is formatted with `asset.decimals`.

**Withdrawing**

- The page withdraws the whole position, with `all: true`. A partial withdrawal passes `amount` instead: a number of vault **shares** in base units, scaled by `lpToken.decimals`, not `asset.decimals`. This example doesn't implement it.
- Every withdrawal transaction is checked against the vault's chain before any is sent. They are sent in order. Each must have a successful receipt before the next is sent, and the page stops at the first rejection, revert or unconfirmed receipt. Nothing is resent automatically.
- The asset returns to the same wallet on the vault's chain. Moving it to another chain, token or vault is a separate route that the user signs.

**Wallet changes and repeat clicks**

- Changing the account, the chain or a deposit input withdraws a pending review, so you review again.
- The wallet passed to Trustware only sends a transaction for the action you confirmed: the same account, on the same chain.
- One action runs at a time, and a confirmed review is used once, so a double click can't send twice.

## Checks

```sh
npm test          # offline: flow functions, a mocked UI smoke, and the published SDK with fetch stubbed
npm run typecheck
npm run build
```

The tests use synthetic addresses and never reach the network.

## Limits

- Not run against live services: no API key, vault search, deposit or withdrawal was used to test it. Check a small deposit and withdrawal yourself first.
- No recovery: if you reload during a deposit or withdrawal, the page forgets it. Check your wallet before trying again.
- The deposit amount is entered in base units, and the source token must be on the wallet's current chain.
- `npm audit` reports findings in the SDK's own dependencies. Its suggested fix downgrades the SDK to 1.0.7, which has no Earn. Review the current audit before you adopt this example.
