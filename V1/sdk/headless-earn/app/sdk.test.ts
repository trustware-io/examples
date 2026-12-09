// Runs the published @trustware/sdk root entry, the one the page uses, with
// fetch stubbed. No request leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Trustware } from '@trustware/sdk';
import { buildDeposit, describeBuildError, describeReadError, guardedWallet, prepareWithdrawal, searchParams, type Binding } from './earn';
import { ACCOUNT, ASSET, HASH, HASH2, OTHER, ROUTER, USDC_ARB, VAULT_ID, position, redeemAction, route, vault } from './fixtures';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function offline(respond: (url: URL) => Response, run: (urls: URL[]) => Promise<void>) {
  const before = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    urls.push(url);
    if (url.pathname.endsWith('/v1/sdk/validate')) return json(200, { data: {} });
    return respond(url);
  };
  try {
    await Trustware.init({ apiKey: 'offline-fixture-not-a-credential', mode: 'swap', autoDetectProvider: false });
    await run(urls);
  } finally {
    globalThis.fetch = before;
  }
}

test('the installed SDK is 1.1.19 and exposes the Earn methods this example calls', () => {
  const pkg = JSON.parse(readFileSync(new URL('../node_modules/@trustware/sdk/package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '1.1.19');
  for (const name of ['init', 'useWallet', 'searchVaults', 'buildRoute', 'sendRouteTransaction', 'submitReceipt', 'pollStatus',
    'getVaultPositions', 'getVaultRedeemActions', 'sendVaultRedeemTx'] as const) {
    assert.equal(typeof Trustware[name], 'function', name);
  }
});

test('a 503 from vault search is one request, reported as unavailable', async () => {
  await offline(() => json(503, { error: 'vault data unavailable' }), async (urls) => {
    const error = await Trustware.searchVaults(searchParams({ network: 'base', minTvl: '1000000' })).catch((err: unknown) => err);
    assert.equal((error as Error).name, 'HttpError');
    assert.equal((error as { status: number }).status, 503);
    assert.match(describeReadError(error), /temporarily unavailable/);
    const searches = urls.filter((u) => u.pathname.endsWith('/v1/routes/vaults'));
    assert.equal(searches.length, 1);
    assert.deepEqual(searches[0].searchParams.getAll('allowedNetworks'), ['base']);
    assert.equal(searches[0].searchParams.get('perPage'), '10');
  });
});

test('a 429 without a retry time is one request, reported as rate limited', async () => {
  await offline(() => json(429, { error: 'slow down' }), async (urls) => {
    const error = await Trustware.searchVaults(searchParams({ network: 'base', minTvl: '0' })).catch((err: unknown) => err);
    assert.equal((error as Error).name, 'RateLimitError');
    assert.equal(urls.filter((u) => u.pathname.endsWith('/v1/routes/vaults')).length, 1);
  });
});

test('the SDK posts the vault deposit without hooks, and an unbuildable vault is a RouteError', async () => {
  const bodies: unknown[] = [];
  const before = globalThis.fetch;
  await offline(() => json(404, { error: 'no route available for this pair', code: 'no_route_available', providers: [] }), async () => {
    const recording = globalThis.fetch;
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return recording(input, init);
    };
    const error = await buildDeposit(Trustware, { vault, account: ACCOUNT, fromChainId: 42161, fromToken: USDC_ARB, fromAmount: '1000000' })
      .catch((err: unknown) => err);
    assert.equal((error as Error).name, 'RouteError');
    assert.match(describeBuildError(error), /can't build this deposit/);
  });
  assert.equal(globalThis.fetch, before);
  assert.equal(bodies.length, 1);
  const body = bodies[0] as Record<string, unknown>;
  assert.deepEqual(body.vault, { vaultId: VAULT_ID, network: 'base' });
  assert.equal(body.toChain, '8453');
  assert.equal(body.toToken, vault.asset.address);
  assert.equal('hooks' in body, false);
});

test('the wallet guard lets the real SDK send the approval, route and redeem only for the bound action', async () => {
  const sent: Record<string, string>[] = [];
  let chain = '0xa4b1';
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [ACCOUNT];
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { chain = (params as [{ chainId: string }])[0].chainId; return null; }
      if (method === 'eth_sendTransaction') { sent.push((params as [Record<string, string>])[0]); return sent.length === 1 ? HASH : HASH2; }
      throw new Error(`unexpected ${method}`);
    },
  };
  let binding: Binding | null = null;
  const rpc = (data: unknown) => json(200, { success: true, data });
  await offline((url) => {
    if (url.pathname.endsWith('/v1/sdk/rpc/evm/allowance')) return rpc({ allowance: '0' });
    if (url.pathname.endsWith('/v1/sdk/rpc/evm/tx-status')) return rpc({ status: 'success' });
    return json(200, {});
  }, async () => {
    Trustware.useWallet(guardedWallet(provider, () => binding));

    await assert.rejects(() => Trustware.sendRouteTransaction(route(), 42161), /Nothing is confirmed/);
    assert.equal(sent.length, 0);

    binding = { account: ACCOUNT, chainId: 42161, current: () => true };
    assert.equal(await Trustware.sendRouteTransaction(route(), 42161), HASH2);
    assert.deepEqual(sent.map((tx) => [tx.to, tx.from, tx.chainId]), [[USDC_ARB, ACCOUNT, '0xa4b1'], [ROUTER, ACCOUNT, '0xa4b1']]);

    binding = { account: ACCOUNT, chainId: 8453, current: () => true };
    await Trustware.sendVaultRedeemTx(redeemAction('redeem'));
    assert.equal(chain, '0x2105');
    assert.equal(sent[2].chainId, '0x2105');

    binding = { account: OTHER, chainId: 8453, current: () => true };
    await assert.rejects(() => Trustware.sendVaultRedeemTx(redeemAction('redeem')));
    binding = { account: ACCOUNT, chainId: 8453, current: () => false };
    await assert.rejects(() => Trustware.sendVaultRedeemTx(redeemAction('redeem')));
    assert.equal(sent.length, 3);
  });
});

test('a full withdrawal asks the API for all=true with the asset address', async () => {
  const action = { name: 'redeem', tx: { to: VAULT_ID, data: '0x1234', value: '0', chainId: 8453 } };
  await offline(() => json(200, { data: [action] }), async (urls) => {
    const plan = await prepareWithdrawal(Trustware, position, ACCOUNT);
    assert.deepEqual(plan.actions, [action]);
    const redeem = urls.find((u) => u.pathname.includes('/v1/routes/vaults/redeem/'))!;
    assert.equal(redeem.pathname.endsWith(`/vaults/redeem/base/${VAULT_ID}`), true);
    assert.equal(redeem.searchParams.get('all'), 'true');
    assert.equal(redeem.searchParams.get('assetAddress'), ASSET);
    assert.equal(redeem.searchParams.get('address'), ACCOUNT);
    assert.equal(redeem.searchParams.has('amount'), false);
  });
});
