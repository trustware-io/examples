import type { BuildRouteBody, BuildRouteResult, EIP1193, EvmWalletInterface, Transaction, TrustwareCore } from '@trustware/sdk';
import type { Position, VaultRedeemAction, VaultSearchParams, VaultSummary } from '@trustware/sdk/core';
import { createPublicClient, custom, formatUnits } from 'viem';

// The Trustware methods this example calls. The page passes the real `Trustware`
// from `@trustware/sdk`; tests pass a stub with the same shape.
export type EarnSdk = Pick<TrustwareCore,
  'searchVaults' | 'buildRoute' | 'sendRouteTransaction' | 'submitReceipt' | 'pollStatus' |
  'getVaultPositions' | 'getVaultRedeemActions' | 'sendVaultRedeemTx'>;

export const NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
export const PER_PAGE = 10;

const isAddress = (s: unknown): s is string => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s) && !/^0x0{40}$/.test(s);
const isHex = (s: unknown): s is string => typeof s === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(s);
const isBaseUnits = (s: unknown): s is string => typeof s === 'string' && /^[1-9][0-9]{0,77}$/.test(s);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const errorName = (err: unknown) => (err instanceof Error ? err.name : '');

// Read failures (search, positions, withdrawal actions). Every read is one
// request: nothing here retries, and the caller keeps the user's filters.
export function describeReadError(err: unknown): string {
  const status = (err as { status?: unknown })?.status;
  if (errorName(err) === 'HttpError' && status === 503) return 'Vault data is temporarily unavailable. Your filters are kept; try again later.';
  if (errorName(err) === 'RateLimitError') return (err as Error).message;
  if (errorName(err) === 'HttpError' && status === 400) return 'The request was rejected. Check the filters.';
  return 'Vault data could not be loaded.';
}

// ---- Find a vault ----------------------------------------------------------

export type SearchFilters = { network: string; minTvl: string };

export function searchParams(filters: SearchFilters, page?: number): VaultSearchParams {
  const network = filters.network.trim();
  const minTvl = Number(filters.minTvl);
  if (!/^[a-z0-9-]+$/.test(network)) throw Error('Enter a network name, such as base.');
  if (filters.minTvl.trim() === '' || !Number.isFinite(minTvl) || minTvl < 0) throw Error('Minimum TVL must be a number of USD.');
  return { allowedNetworks: [network], minTvl, perPage: PER_PAGE, ...(page === undefined ? {} : { page }) };
}

// Build failures. A RouteError means Trustware can't build a deposit for this
// vault, source and amount; it is an answer, not an outage.
export function describeBuildError(err: unknown): string {
  if (errorName(err) === 'RouteError') return `Trustware can't build this deposit: ${(err as Error).message}`;
  if (errorName(err) === 'HttpError' || errorName(err) === 'RateLimitError') return describeReadError(err);
  return err instanceof Error ? err.message : 'The deposit could not be built.';
}

// ---- Deposit into a vault --------------------------------------------------

export type DepositInput = { vault: VaultSummary; account: string; fromChainId: number; fromToken: string; fromAmount: string };
export type DepositReview = { request: BuildRouteBody; route: BuildRouteResult; account: string; fromChainId: number };

export function depositRequest({ vault, account, fromChainId, fromToken, fromAmount }: DepositInput): BuildRouteBody {
  if (!isAddress(account)) throw Error('Connect an EVM wallet.');
  if (!Number.isSafeInteger(fromChainId) || fromChainId <= 0) throw Error('The wallet is on an unknown chain.');
  if (!isAddress(fromToken)) throw Error('Enter the source token address.');
  if (!isBaseUnits(fromAmount)) throw Error('Enter a positive whole amount in the source token\'s base units.');
  return {
    fromChain: String(fromChainId),
    fromToken,
    fromAmount,
    fromAddress: account,
    toChain: String(vault.network.chainId),
    toToken: vault.asset.address,
    toAddress: account,
    slippage: 1,
    // Trustware builds the deposit call from this. Never combine it with hooks.
    vault: { vaultId: vault.vaultId, network: vault.network.name },
  };
}

// Refuse routes this example cannot execute safely with an injected wallet.
export function checkRoute(route: BuildRouteResult, request: BuildRouteBody): void {
  if (!route.intentId) throw Error('The route has no intent ID.');
  // A sponsored route needs smart-account execution; sendRouteTransaction
  // with a plain EIP-1193 wallet would skip its approval.
  if (route.sponsorship || route.route?.sponsorship) throw Error('Sponsored routes are not supported by this example.');
  const tx = route.txReq;
  if (!tx || !isAddress(tx.to ?? tx.target) || !isHex(tx.data) || Number(tx.chainId) !== Number(request.fromChain)) {
    throw Error('The route transaction is not on the source chain.');
  }
  const estimated = route.route?.estimate?.fromAmount;
  if (estimated !== undefined && estimated !== request.fromAmount) throw Error('The route spends a different amount than requested.');
  for (const approval of route.route?.execution?.approvals ?? []) {
    // The SDK sends each approval for the exact amount. Never accept one for
    // another token, another chain, or more than this deposit spends.
    if (same(request.fromToken, NATIVE) || !same(approval.tokenAddress ?? '', request.fromToken) || !isAddress(approval.spender)
      || (approval.chainId !== undefined && Number(approval.chainId) !== Number(request.fromChain))
      || !isBaseUnits(approval.amount) || BigInt(approval.amount) > BigInt(request.fromAmount)) {
      throw Error('The route asks for an approval this example does not expect.');
    }
  }
}

// Builds and checks the route. Sends nothing: a vault from search can still
// fail here, because discovery doesn't guarantee a deposit can be built.
export async function buildDeposit(sdk: EarnSdk, input: DepositInput): Promise<DepositReview> {
  const request = depositRequest(input);
  const route = await sdk.buildRoute(request);
  checkRoute(route, request);
  return { request, route, account: input.account, fromChainId: input.fromChainId };
}

export type DepositOutcome =
  | { kind: 'not-sent'; message: string }
  | { kind: 'unknown'; intentId: string; hash?: string; message: string }
  | { kind: 'pending'; intentId: string; hash: string; status?: string }
  | { kind: 'success' | 'failed' | 'expired'; intentId: string; hash: string; transaction: Transaction };

// Sends a reviewed deposit once. The SDK grants any approval the route lists,
// waits for it to confirm, then sends the route on its own chain.
export async function sendDeposit(
  sdk: EarnSdk,
  review: DepositReview,
  onSubmitted: (hash: string) => void,
  pollTimeoutMs = 180_000,
): Promise<DepositOutcome> {
  const { route, fromChainId } = review;
  const intentId = route.intentId;
  let hash: string;
  try {
    hash = await sdk.sendRouteTransaction(route, fromChainId);
  } catch (err) {
    if (errorName(err) === 'RouteExpiredError') return { kind: 'not-sent', message: 'The route expired before it was sent. Build it again.' };
    // An approval may already be on chain. Never resend this route automatically.
    return { kind: 'unknown', intentId, message: `Sending stopped: ${(err as Error).message}` };
  }
  onSubmitted(hash);
  try {
    await sdk.submitReceipt(intentId, hash);
  } catch (err) {
    return { kind: 'unknown', intentId, hash, message: `The transaction was submitted but its receipt was not recorded: ${(err as Error).message}` };
  }
  let transaction: Transaction;
  try {
    transaction = await sdk.pollStatus(intentId, { timeoutMs: pollTimeoutMs });
  } catch {
    return { kind: 'pending', intentId, hash };
  }
  const status = transaction.status;
  if (status === 'success' || status === 'failed' || status === 'expired') return { kind: status, intentId, hash, transaction };
  return { kind: 'pending', intentId, hash, status };
}

// ---- Show positions --------------------------------------------------------

export type PositionRow = { key: string; name: string; network: string; valueUsd: string; inAsset: string; symbol: string };

export function positionRow(position: Position): PositionRow {
  return {
    key: `${position.network.name}:${position.vaultId}`,
    name: position.name,
    network: position.network.name,
    // lpToken.balanceUsd is this position's value. asset.balanceUsd is the
    // wallet's whole balance of the asset, repeated on every row.
    valueUsd: position.lpToken.balanceUsd,
    // positionValueInAsset is in the asset's base units, so scale by
    // asset.decimals. A partial withdrawal amount is different: it is vault
    // shares, scaled by lpToken.decimals.
    inAsset: formatUnits(BigInt(position.asset.positionValueInAsset), position.asset.decimals),
    symbol: position.asset.symbol,
  };
}

// ---- Withdraw a position ---------------------------------------------------

export type WithdrawalPlan = { position: Position; account: string; chainId: number; actions: VaultRedeemAction[] };

// Fetches the unsigned transactions for a full withdrawal and checks every one
// before anything is sent. Sends nothing.
export async function prepareWithdrawal(sdk: EarnSdk, position: Position, account: string): Promise<WithdrawalPlan> {
  const actions = await sdk.getVaultRedeemActions({
    address: account,
    network: position.network.name,
    vaultId: position.vaultId,
    assetAddress: position.asset.address,
    all: true,
  });
  const chainId = position.network.chainId;
  if (actions.length === 0) throw Error('No withdrawal transactions were returned for this position.');
  for (const action of actions) {
    if (Number(action.tx.chainId) !== chainId) throw Error(`Withdrawal step "${action.name}" is not on the vault's chain.`);
    if (!isAddress(action.tx.to ?? action.tx.target) || !isHex(action.tx.data)) throw Error(`Withdrawal step "${action.name}" is malformed.`);
  }
  return { position, account, chainId, actions };
}

// Resolves once the transaction is mined: 'success', or 'reverted'. Throws when
// it can't tell, such as a timeout, a replaced transaction or the wrong chain.
export type ConfirmTx = (hash: string, chainId: number) => Promise<'success' | 'reverted'>;

export type WithdrawalOutcome =
  | { kind: 'completed'; hashes: string[] }
  | { kind: 'stopped'; hashes: string[]; step: number; hash?: string; message: string };

// Sends each action in order, on the vault's chain, and requires a successful
// receipt before the next. Stops at the first rejection, revert or unconfirmed
// receipt, and never sends an action twice.
export async function runWithdrawal(
  sdk: EarnSdk,
  plan: WithdrawalPlan,
  confirmTx: ConfirmTx,
  onStep: (step: number, hash: string) => void,
): Promise<WithdrawalOutcome> {
  const hashes: string[] = [];
  for (const [step, action] of plan.actions.entries()) {
    let hash: string;
    try {
      hash = await sdk.sendVaultRedeemTx(action);
    } catch (err) {
      return { kind: 'stopped', hashes, step, message: `Step "${action.name}" was not sent: ${(err as Error).message}` };
    }
    hashes.push(hash);
    onStep(step, hash);
    try {
      if (await confirmTx(hash, plan.chainId) !== 'success') {
        return { kind: 'stopped', hashes, step, hash, message: `Step "${action.name}" reverted.` };
      }
    } catch (err) {
      return { kind: 'stopped', hashes, step, hash, message: `Step "${action.name}" is unconfirmed: ${(err as Error).message}` };
    }
  }
  return { kind: 'completed', hashes };
}

// Waits for a receipt through the injected wallet's own RPC, after checking
// that the wallet is on the chain the transaction was sent on.
export function receiptWaiter(provider: EIP1193, timeoutMs = 180_000): ConfirmTx {
  const client = createPublicClient({ transport: custom(provider) });
  return async (hash, chainId) => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw Error('Invalid transaction hash.');
    const onChain = async () => {
      if (await client.getChainId() !== chainId) throw Error(`the wallet is no longer on chain ${chainId}`);
    };
    await onChain();
    let replaced = false;
    const receipt = await client.waitForTransactionReceipt({
      hash: hash as `0x${string}`,
      timeout: timeoutMs,
      // A sped-up copy of the same transaction is fine; anything else is not it.
      onReplaced: ({ reason }) => { if (reason !== 'repriced') replaced = true; },
    });
    await onChain();
    if (replaced) throw Error('the transaction was replaced');
    return receipt.status === 'success' ? 'success' : 'reverted';
  };
}

// ---- Wallet guard ----------------------------------------------------------

// The action the user confirmed: who signs, on which chain, and whether that
// confirmation still stands.
export type Binding = { account: string; chainId: number; current: () => boolean };

// An EIP-1193 wallet for Trustware.useWallet that only sends a transaction for
// the confirmed action: same account, same chain, confirmation still current.
// It covers every transaction the SDK sends, approvals included.
export function guardedWallet(provider: EIP1193, binding: () => Binding | null): Extract<EvmWalletInterface, { type: 'eip1193' }> {
  async function account() {
    const accounts = await provider.request({ method: 'eth_accounts' });
    if (!Array.isArray(accounts) || typeof accounts[0] !== 'string') throw Error('The wallet is not connected.');
    return accounts[0];
  }
  async function getChainId() {
    const id = Number(await provider.request({ method: 'eth_chainId' }));
    if (!Number.isSafeInteger(id) || id <= 0) throw Error('The wallet reported an invalid chain.');
    return id;
  }
  function active() {
    const b = binding();
    if (!b || !b.current()) throw Error('Nothing is confirmed. Review the action again.');
    return b;
  }
  return {
    ecosystem: 'evm',
    type: 'eip1193',
    async getAddress() {
      const current = await account();
      const b = binding();
      if (b && !same(current, b.account)) throw Error('The wallet account changed. Review the action again.');
      return current;
    },
    getChainId,
    async switchChain(chainId) {
      const b = active();
      if (chainId !== b.chainId) throw Error(`Refusing to switch to chain ${chainId}.`);
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] });
    },
    async request(args) {
      if (args.method === 'eth_sendTransaction') {
        const b = active();
        const tx = (Array.isArray(args.params) ? args.params[0] : undefined) as { from?: string; chainId?: string } | undefined;
        if (!tx?.from || !same(tx.from, b.account)) throw Error('The transaction is not from the reviewed account.');
        if (tx.chainId !== undefined && Number(tx.chainId) !== b.chainId) throw Error('The transaction is not on the reviewed chain.');
        if (!same(await account(), b.account)) throw Error('The wallet account changed. Review the action again.');
        if (await getChainId() !== b.chainId) throw Error('The wallet is on a different chain. Review the action again.');
        // The confirmation may have been revoked or replaced during those reads.
        // Check again, with no await between this check and the send.
        if (binding() !== b || !b.current()) throw Error('The confirmation was withdrawn. Review the action again.');
      }
      return provider.request(args);
    },
  };
}
