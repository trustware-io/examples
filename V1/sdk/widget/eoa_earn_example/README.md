# Trustware Earn · widget

The Trustware swap widget with its **Earn** screen turned on. Once a wallet is connected, users can pick a yield vault, deposit into it from any supported token, see their vault positions, and withdraw. It follows [Offer vault deposits](https://docs.trustware.io/guides/swap-mode#offer-vault-deposits).

To build the same flow in your own UI, see the [headless Earn example](../../headless-earn).

## Run

Requires Node 24 and `@trustware/sdk` 1.1.17 or later (this example pins 1.1.19). From this directory:

```sh
npm ci --ignore-scripts
cp .env.example .env.local   # add a browser-safe key restricted to your origin
npm run dev
```

Open http://127.0.0.1:3000. Without a key, the page shows a notice and doesn't mount the widget, so nothing calls Trustware.

## Configuration

[`app/config.ts`](app/config.ts) builds the config:

```ts
const config = {
  apiKey,
  mode: 'swap',
  autoDetectProvider: true,
  features: {
    vaultDeposits: { mode: 'open', open: { minTvl: EXAMPLE_MIN_TVL_USD } },
  },
} satisfies TrustwareConfigOptions;
```

- Earn only works with top-level `mode: 'swap'`. It has no effect in deposit mode.
- `open` lets users browse vaults Trustware discovers. `minTvl` is the smallest vault TVL, in USD, to list. `EXAMPLE_MIN_TVL_USD` is an illustrative value, not a recommendation: set your own.
- In `open` mode, `allowManualEntry` defaults to `true`, so users can also enter a vault by its ID and network. Set it to `false` to allow only search results.
- To offer only vaults you choose, use `curated` mode instead:

  ```ts
  vaultDeposits: { mode: 'curated', curated: [{ vaultId: '0xVaultAddress...', network: 'base' }] }
  ```

  Listing a vault doesn't guarantee Trustware can build a deposit into it.

## Positions and withdrawals

The Earn screen lists every vault position Trustware finds for the connected wallet. The widget withdraws a whole position: the vault's asset returns to the same wallet on the vault's chain. If the user chooses to swap the withdrawn asset or deposit it elsewhere, that is a new swap they sign separately. For partial withdrawals, use the headless core.

## Checks

```sh
npm test          # offline config tests
npm run typecheck
npm run build
```

## Limits

- Not run against live services: no API key, deposit or withdrawal was used to test it.
- `npm audit` reports findings in the SDK's own dependencies. Its suggested fix downgrades the SDK to 1.0.7, which has no Earn. Review the current audit before you adopt this example.
