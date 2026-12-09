import type { TrustwareConfigOptions } from '@trustware/sdk';

// Illustrative only: the smallest vault TVL, in USD, that the Earn screen
// lists. Choose your own floor; this value is not a recommendation.
export const EXAMPLE_MIN_TVL_USD = 1_000_000;

export function earnWidgetSetup(apiKey: string, minTvl: number = EXAMPLE_MIN_TVL_USD) {
  if (!Number.isFinite(minTvl) || minTvl < 0) throw Error('minTvl must be a non-negative number of USD.');
  const config = {
    apiKey,
    // Earn only appears in swap mode.
    mode: 'swap',
    autoDetectProvider: true,
    features: {
      // Open mode: users browse vaults Trustware discovers, at or above the floor.
      vaultDeposits: { mode: 'open', open: { minTvl } },
    },
  } satisfies TrustwareConfigOptions;
  const ready = Boolean(apiKey.trim());
  return { ready, config, message: ready ? '' : 'Set NEXT_PUBLIC_TRUSTWARE_API_KEY in .env.local to a browser-safe Trustware key, then restart.' };
}
