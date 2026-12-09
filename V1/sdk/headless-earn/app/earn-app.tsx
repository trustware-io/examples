"use client";
import { useEffect, useRef, useState } from 'react';
import { formatUnits } from 'viem';
import type { EIP1193, EvmWalletInterface } from '@trustware/sdk';
import type { Position, VaultSummary } from '@trustware/sdk/core';
import {
  NATIVE, buildDeposit, describeBuildError, describeReadError, guardedWallet, positionRow, prepareWithdrawal,
  runWithdrawal, searchParams, sendDeposit,
  type Binding, type ConfirmTx, type SearchFilters, type DepositOutcome, type DepositReview, type EarnSdk, type WithdrawalOutcome, type WithdrawalPlan,
} from './earn';

export type Provider = EIP1193 & {
  on?: (event: string, listener: (value: unknown) => void) => void;
  removeListener?: (event: string, listener: (value: unknown) => void) => void;
};

export type EarnAppProps = {
  sdk: EarnSdk;
  provider: Provider | null;
  // Initializes Trustware and attaches the wallet. Runs on Connect, never on load.
  start: (wallet: EvmWalletInterface) => Promise<void>;
  confirmTx: ConfirmTx;
};

const pct = (fraction: number) => (Number.isFinite(fraction) ? `${(fraction * 100).toFixed(2)}%` : '—');

export function EarnApp({ sdk, provider, start, confirmTx }: EarnAppProps) {
  const [account, setAccount] = useState('');
  const [chainId, setChainId] = useState<number | null>(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');

  const [filters, setFilters] = useState<SearchFilters>({ network: 'base', minTvl: '1000000' });
  // The results, and the cursor for more of them, belong to the search that
  // returned them.
  const [searched, setSearched] = useState<SearchFilters | null>(null);
  const [vaults, setVaults] = useState<VaultSummary[]>([]);
  const [nextPage, setNextPage] = useState<number | undefined>();
  const [searchMessage, setSearchMessage] = useState('');

  const [vault, setVault] = useState<VaultSummary | null>(null);
  const [form, setForm] = useState({ fromToken: NATIVE, fromAmount: '' });
  const [review, setReview] = useState<DepositReview | null>(null);
  const [depositMessage, setDepositMessage] = useState('');
  const [deposit, setDeposit] = useState<DepositOutcome | null>(null);

  const [positions, setPositions] = useState<Position[] | null>(null);
  const [positionsMessage, setPositionsMessage] = useState('');
  const [plan, setPlan] = useState<WithdrawalPlan | null>(null);
  const [withdrawalMessage, setWithdrawalMessage] = useState('');
  const [withdrawal, setWithdrawal] = useState<WithdrawalOutcome | null>(null);

  // Refs, not state: they must change synchronously, before the next click.
  const running = useRef(false);
  const generation = useRef(0);
  const binding = useRef<Binding | null>(null);
  // Changes with the wallet account, so a late response for the old one is dropped.
  const accountEpoch = useRef(0);

  // Any confirmation shown to the user stops counting once this runs.
  function revoke() {
    generation.current += 1;
    setReview(null);
    setPlan(null);
  }

  function forgetAccountData() {
    accountEpoch.current += 1;
    setPositions(null);
    setPositionsMessage('');
  }

  useEffect(() => {
    if (!provider?.on) return;
    const onAccounts = (value: unknown) => {
      revoke();
      forgetAccountData();
      setAccount(Array.isArray(value) && typeof value[0] === 'string' ? value[0] : '');
    };
    // The SDK switches chains itself during a send, so a chain change revokes
    // only outside one. The wallet guard still checks the chain on every send.
    const onChain = (value: unknown) => {
      setChainId(Number(value));
      if (!binding.current) revoke();
    };
    provider.on('accountsChanged', onAccounts);
    provider.on('chainChanged', onChain);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, [provider]);

  // One operation at a time. A second click while one runs does nothing.
  async function exclusive(label: string, work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(label);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy('');
    }
  }

  const connect = () => exclusive('connect', async () => {
    setNotice('');
    try {
      if (!provider) throw Error('No injected EVM wallet was found.');
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      if (!Array.isArray(accounts) || typeof accounts[0] !== 'string') throw Error('The wallet returned no account.');
      await start(guardedWallet(provider, () => binding.current));
      revoke();
      forgetAccountData();
      setAccount(accounts[0]);
      setChainId(Number(await provider.request({ method: 'eth_chainId' })));
    } catch (err) {
      setNotice(`Could not connect: ${(err as Error).message}`);
    }
  });

  // Editing a filter drops the results of the previous search and its cursor.
  function editFilter(key: keyof SearchFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
    setSearched(null);
    setVaults([]);
    setNextPage(undefined);
    setSearchMessage('');
  }

  const search = () => exclusive('search', async () => {
    const query = filters;
    setSearched(null);
    setVaults([]);
    setNextPage(undefined);
    let params;
    try {
      params = searchParams(query);
    } catch (err) {
      setSearchMessage((err as Error).message);
      return;
    }
    try {
      const result = await sdk.searchVaults(params);
      setSearched(query);
      setVaults(result.vaults);
      setNextPage(result.nextPage);
      setSearchMessage(result.vaults.length === 0 ? `No vaults on ${query.network} with at least $${query.minTvl} TVL.` : '');
    } catch (err) {
      setSearchMessage(describeReadError(err));
    }
  });

  // The next page of the search already shown, never of the filters as edited since.
  const loadMore = () => exclusive('search', async () => {
    if (!searched || nextPage === undefined) return;
    try {
      const result = await sdk.searchVaults(searchParams(searched, nextPage));
      setVaults((current) => [...current, ...result.vaults]);
      setNextPage(result.nextPage);
      setSearchMessage('');
    } catch (err) {
      setSearchMessage(describeReadError(err));
    }
  });

  function choose(next: VaultSummary) {
    revoke();
    setVault(next);
    setDeposit(null);
    setDepositMessage('');
  }

  function edit(key: keyof typeof form, value: string) {
    revoke();
    setForm((current) => ({ ...current, [key]: value }));
  }

  const build = () => exclusive('build', async () => {
    if (!vault || !provider) return;
    const gen = generation.current;
    setDeposit(null);
    setDepositMessage('');
    try {
      // The source chain is the wallet's chain now, not the last one rendered.
      const fromChainId = Number(await provider.request({ method: 'eth_chainId' }));
      const built = await buildDeposit(sdk, { vault, account, fromChainId, fromToken: form.fromToken.trim(), fromAmount: form.fromAmount.trim() });
      if (gen !== generation.current) {
        setDepositMessage('The wallet or inputs changed while building. Build again.');
        return;
      }
      setReview(built);
    } catch (err) {
      setDepositMessage(describeBuildError(err));
    }
  });

  const confirmDeposit = () => exclusive('deposit', async () => {
    if (!review) return;
    const reviewed = review;
    const gen = generation.current;
    // Consumed: nothing is left to confirm a second time.
    setReview(null);
    binding.current = { account: reviewed.account, chainId: reviewed.fromChainId, current: () => generation.current === gen };
    setDepositMessage('Confirm in your wallet. An ERC-20 source can need an approval first.');
    try {
      const outcome = await sendDeposit(sdk, reviewed, (hash) => {
        setDepositMessage(`Submitted ${hash}. Waiting for Trustware to settle the deposit; it is not complete yet.`);
      });
      setDeposit(outcome);
      setDepositMessage('');
    } finally {
      binding.current = null;
    }
  });

  const loadPositions = () => exclusive('positions', async () => {
    const epoch = accountEpoch.current;
    try {
      const loaded = await sdk.getVaultPositions(account);
      if (epoch !== accountEpoch.current) return;
      setPositions(loaded);
      setPositionsMessage('');
    } catch (err) {
      if (epoch !== accountEpoch.current) return;
      setPositionsMessage(describeReadError(err));
    }
  });

  const startWithdrawal = (position: Position) => exclusive('withdraw', async () => {
    revoke();
    const gen = generation.current;
    setWithdrawal(null);
    setWithdrawalMessage('');
    try {
      const prepared = await prepareWithdrawal(sdk, position, account);
      if (gen === generation.current) setPlan(prepared);
    } catch (err) {
      setWithdrawalMessage(err instanceof Error && err.name === 'Error' ? err.message : describeReadError(err));
    }
  });

  const confirmWithdrawal = () => exclusive('withdraw', async () => {
    if (!plan) return;
    const confirmed = plan;
    const gen = generation.current;
    setPlan(null);
    binding.current = { account: confirmed.account, chainId: confirmed.chainId, current: () => generation.current === gen };
    setWithdrawalMessage('Confirm each transaction in your wallet.');
    try {
      const outcome = await runWithdrawal(sdk, confirmed, confirmTx, (step, hash) => {
        setWithdrawalMessage(`Step ${step + 1} of ${confirmed.actions.length} submitted (${hash}). Waiting for its receipt.`);
      });
      setWithdrawal(outcome);
      setWithdrawalMessage('');
    } finally {
      binding.current = null;
    }
  });

  const connected = Boolean(account) && chainId !== null;
  const locked = Boolean(busy);
  const estimate = review?.route.route?.estimate;

  return (
    <main className="page">
      <section className="panel">
        <p className="eyebrow">Headless SDK · Trustware Earn</p>
        <h1>Deposit into a vault, then withdraw</h1>
        <button onClick={connect} disabled={locked}>{account ? 'Reconnect wallet' : 'Connect wallet'}</button>
        <p>Wallet: {account || 'not connected'}{chainId !== null ? ` · chain ${chainId}` : ''}</p>
        {notice && <p role="alert" className="warning">{notice}</p>}
      </section>

      <section className="panel">
        <h2>1. Find a vault</h2>
        <fieldset disabled={!connected || locked}>
          <label>Network name<input name="network" value={filters.network} onChange={(e) => editFilter('network', e.target.value)} /></label>
          <label>Minimum TVL (USD)<input name="minTvl" inputMode="numeric" value={filters.minTvl} onChange={(e) => editFilter('minTvl', e.target.value)} /></label>
          <button onClick={() => search()}>Search vaults</button>
        </fieldset>
        {searchMessage && <p role="status">{searchMessage}</p>}
        <ul className="list">
          {vaults.map((v) => (
            <li key={`${v.network.name}:${v.vaultId}`}>
              <strong>{v.name}</strong> · {v.protocol.displayName} · {v.asset.symbol} on {v.network.name} · 7-day APY {pct(v.apy['7day'].total)} · TVL ${v.tvl.usd}
              {v.warnings.map((w) => <p key={w} className="warning">{w}</p>)}
              {v.flags.map((f) => <p key={f.content} className="warning">{f.severity}: {f.content}</p>)}
              <button onClick={() => choose(v)} disabled={locked}>Select</button>
            </li>
          ))}
        </ul>
        {nextPage !== undefined && <button onClick={loadMore} disabled={locked}>Load more</button>}
      </section>

      <section className="panel">
        <h2>2. Deposit</h2>
        {!vault ? <p>Select a vault first.</p> : <>
          <p>Vault: <strong>{vault.name}</strong> ({vault.asset.symbol} on {vault.network.name}, chain {vault.network.chainId})</p>
          <fieldset disabled={locked}>
            <label>Source token on your current chain<input name="fromToken" value={form.fromToken} onChange={(e) => edit('fromToken', e.target.value)} spellCheck={false} /></label>
            <label>Amount (base units of the source token)<input name="fromAmount" inputMode="numeric" value={form.fromAmount} onChange={(e) => edit('fromAmount', e.target.value)} /></label>
            <button onClick={build}>Build deposit</button>
          </fieldset>
        </>}
        {review && vault && (
          <div className="review" aria-label="Deposit review">
            <h3>Review</h3>
            <p>From chain {review.request.fromChain}: {review.request.fromAmount} base units of {review.request.fromToken}.</p>
            <p>Into {vault.name} on chain {review.request.toChain}, credited to {review.request.toAddress}.</p>
            <p>Estimated minimum deposited: {estimate?.toAmountMin ? `${formatUnits(BigInt(estimate.toAmountMin), vault.asset.decimals)} ${vault.asset.symbol}` : 'not quoted'}
              {review.route.finalExchangeRate.fromAmountUSD ? ` · source value $${review.route.finalExchangeRate.fromAmountUSD}` : ''}</p>
            <p>Approvals the SDK will request first: {review.route.route?.execution?.approvals?.length ?? 0}. Send before {review.route.expiresAt.toLocaleTimeString()}.</p>
            <button onClick={confirmDeposit} disabled={locked}>Confirm deposit</button>
            <button onClick={revoke} disabled={locked}>Cancel</button>
          </div>
        )}
        {depositMessage && <p role="status">{depositMessage}</p>}
        {deposit && <DepositResult outcome={deposit} />}
      </section>

      <section className="panel">
        <h2>3. Positions</h2>
        <button onClick={loadPositions} disabled={!connected || locked}>Load positions</button>
        {positionsMessage && <p role="status">{positionsMessage}</p>}
        {positions?.length === 0 && <p>No vault positions for this wallet. A new deposit can take up to a minute to appear.</p>}
        {positions && positions.length > 0 && (
          <table>
            <thead><tr><th>Vault</th><th>Network</th><th>Value (USD)</th><th>Value in asset</th><th /></tr></thead>
            <tbody>
              {positions.map((p) => {
                const row = positionRow(p);
                return (
                  <tr key={row.key}>
                    <td>{row.name}</td><td>{row.network}</td><td>${row.valueUsd}</td><td>{row.inAsset} {row.symbol}</td>
                    <td><button onClick={() => startWithdrawal(p)} disabled={locked}>Withdraw all</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {plan && (
          <div className="review" aria-label="Withdrawal review">
            <h3>Review withdrawal</h3>
            <p>Withdraw all of {plan.position.name} on {plan.position.network.name} (chain {plan.chainId}) in {plan.actions.length} transaction(s): {plan.actions.map((a) => a.name).join(', ')}.</p>
            <p>The {plan.position.asset.symbol} returns to {plan.account} on that chain. Moving it to another chain or token is a separate route.</p>
            <button onClick={confirmWithdrawal} disabled={locked}>Confirm withdrawal</button>
            <button onClick={revoke} disabled={locked}>Cancel</button>
          </div>
        )}
        {withdrawalMessage && <p role="status">{withdrawalMessage}</p>}
        {withdrawal?.kind === 'completed' && <p role="status">Withdrawal complete: {withdrawal.hashes.join(', ')}</p>}
        {withdrawal?.kind === 'stopped' && (
          <p role="alert" className="warning">
            Stopped at step {withdrawal.step + 1}. {withdrawal.message} {withdrawal.hash ? `Check ${withdrawal.hash} before trying again; nothing was resent.` : ''}
            {withdrawal.step > 0 ? ` Earlier steps confirmed: ${withdrawal.hashes.slice(0, withdrawal.step).join(', ')}.` : ''}
          </p>
        )}
      </section>
    </main>
  );
}

function DepositResult({ outcome }: { outcome: DepositOutcome }) {
  switch (outcome.kind) {
    case 'success':
      return <p role="status">Route settled. Intent {outcome.intentId}. Load positions to check vault credit; a new position can take up to a minute to appear.</p>;
    case 'failed':
    case 'expired':
      return <p role="alert" className="warning">Deposit {outcome.kind}. Intent {outcome.intentId}, source transaction {outcome.hash}.</p>;
    case 'pending':
      return <p role="status">Submitted, not settled yet{outcome.status ? ` (status: ${outcome.status})` : ''}. Intent {outcome.intentId}, source transaction {outcome.hash}. Check its status later; don't send it again.</p>;
    case 'unknown':
      return <p role="alert" className="warning">{outcome.message} Intent {outcome.intentId}{outcome.hash ? `, transaction ${outcome.hash}` : ''}. Check your wallet before trying again; nothing was resent.</p>;
    case 'not-sent':
      return <p role="alert" className="warning">{outcome.message}</p>;
  }
}
