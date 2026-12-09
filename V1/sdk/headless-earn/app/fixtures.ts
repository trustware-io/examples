// Offline test fixtures. Addresses and hashes are synthetic.
import type { BuildRouteResult } from '@trustware/sdk';
import type { Position, VaultRedeemAction, VaultSummary } from '@trustware/sdk/core';
import type { EarnSdk } from './earn';

export const ACCOUNT = '0x1111111111111111111111111111111111111111';
export const OTHER = '0x2222222222222222222222222222222222222222';
export const USDC_ARB = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
export const VAULT_ID = '0x3333333333333333333333333333333333333333';
export const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const ROUTER = '0x4444444444444444444444444444444444444444';
export const HASH = `0x${'a'.repeat(64)}`;
export const HASH2 = `0x${'b'.repeat(64)}`;

const apy = { base: 0.04, reward: 0, total: 0.04 };

export const vault: VaultSummary = {
  vaultId: VAULT_ID,
  address: VAULT_ID,
  name: 'Example USDC Vault',
  network: { name: 'base', chainId: 8453 },
  asset: { address: ASSET, name: 'USD Coin', symbol: 'USDC', decimals: 6 },
  protocol: { protocolId: 'example', name: 'example', displayName: 'Example' },
  curator: { name: '', displayName: '', websiteUrl: '' },
  tags: [],
  apy: { '1hour': apy, '1day': apy, '7day': apy, '30day': apy },
  tvl: { usd: '25000000', native: '25000000000000' },
  score: { vaultScore: 0, vaultTvlScore: 0, protocolTvlScore: 0, holderScore: 0, assetScore: 0, totalScorePenalty: 0 },
  isTransactional: true,
  warnings: [],
  flags: [],
};

// Share token with 18 decimals, asset with 6: the two must never be mixed up.
export const position: Position = {
  vaultId: VAULT_ID,
  address: VAULT_ID,
  name: 'Example USDC Vault',
  network: { name: 'base', chainId: 8453 },
  asset: { address: ASSET, name: 'USD Coin', symbol: 'USDC', decimals: 6, balanceUsd: '9999.00', positionValueInAsset: '1500000' },
  protocol: { protocolId: 'example', name: 'example', displayName: 'Example' },
  lpToken: { address: VAULT_ID, name: 'Example Share', symbol: 'exUSDC', decimals: 18, balanceNative: '1450000000000000000', balanceUsd: '1.50' },
  isTransactional: true,
  apy,
};

export function route(overrides: Partial<BuildRouteResult> = {}): BuildRouteResult {
  return {
    intentId: 'intent-fixture',
    txReq: { to: ROUTER, data: '0xabcd', value: '0', chainId: 42161 },
    actions: [],
    finalExchangeRate: { fromAmountUSD: '1.00' },
    route: {
      estimate: { fromAmount: '1000000', toAmountMin: '990000' },
      execution: { approvals: [{ tokenAddress: USDC_ARB, spender: ROUTER, amount: '1000000', chainId: '42161' }] },
    },
    expiresAt: new Date(Date.now() + 60_000),
    serverClockOffsetMs: 0,
    ...overrides,
  };
}

export const redeemAction = (name: string, chainId: number | string = 8453): VaultRedeemAction => ({
  name,
  tx: { to: VAULT_ID, data: '0x1234', value: '0', chainId },
});

export function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}: unavailable`), { name: 'HttpError', status });
}

// Records every SDK call. Unstubbed methods throw, so a test fails loudly if
// the flow calls something it shouldn't.
export function fakeSdk(overrides: Partial<EarnSdk> = {}) {
  const calls: [string, ...unknown[]][] = [];
  const record = <T>(name: string, value: (...args: never[]) => T) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return value(...(args as never[]));
  };
  const base: Record<string, (...args: never[]) => unknown> = {
    searchVaults: async () => ({ vaults: [vault], nextPage: 2 }),
    buildRoute: async () => route(),
    sendRouteTransaction: async () => HASH,
    submitReceipt: async () => ({}),
    pollStatus: async () => ({ status: 'success', intentId: 'intent-fixture' }),
    getVaultPositions: async () => [position],
    getVaultRedeemActions: async () => [redeemAction('approve'), redeemAction('redeem')],
    sendVaultRedeemTx: async () => HASH,
    ...(overrides as Record<string, (...args: never[]) => unknown>),
  };
  const sdk = Object.fromEntries(Object.entries(base).map(([name, fn]) => [name, record(name, fn)])) as unknown as EarnSdk;
  return { sdk, calls, names: () => calls.map((c) => c[0]) };
}
