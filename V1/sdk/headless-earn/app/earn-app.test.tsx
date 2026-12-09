import test from 'node:test';
import assert from 'node:assert/strict';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { BuildRouteResult, EvmWalletInterface } from '@trustware/sdk';
import { EarnApp, type Provider } from './earn-app';
import type { EarnSdk } from './earn';
import { ACCOUNT, HASH, HASH2, OTHER, USDC_ARB, fakeSdk, httpError, position, route, vault } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const text = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
const buttons = (root: ReactTestRenderer, label: string) =>
  root.root.findAll((n) => n.type === 'button' && text(n) === label);
const button = (root: ReactTestRenderer, label: string) => {
  const [found] = buttons(root, label);
  assert.ok(found, `no "${label}" button`);
  return found;
};
const click = (root: ReactTestRenderer, label: string) => act(async () => { button(root, label).props.onClick(); });
const type = (root: ReactTestRenderer, name: string, value: string) =>
  act(async () => { root.root.find((n) => n.type === 'input' && n.props.name === name).props.onChange({ target: { value } }); });

function setup(sdkOverrides: Partial<EarnSdk> = {}) {
  const listeners = new Map<string, (value: unknown) => void>();
  const wallet = { chain: '0xa4b1', account: ACCOUNT };
  const provider: Provider = {
    request: async ({ method }) => (method === 'eth_requestAccounts' ? [wallet.account] : method === 'eth_chainId' ? wallet.chain : null),
    on: (event, listener) => { listeners.set(event, listener); },
    removeListener: (event) => { listeners.delete(event); },
  };
  const fake = fakeSdk(sdkOverrides);
  const started: EvmWalletInterface[] = [];
  const confirmed: [string, number][] = [];
  const props = {
    sdk: fake.sdk,
    provider,
    start: async (wallet: EvmWalletInterface) => { started.push(wallet); },
    confirmTx: async (hash: string, chainId: number) => { confirmed.push([hash, chainId]); return 'success' as const; },
  };
  return { ...fake, props, started, confirmed, wallet, emit: (event: string, value: unknown) => act(async () => listeners.get(event)?.(value)) };
}

async function toReview(s: ReturnType<typeof setup>) {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  assert.deepEqual(s.names(), [], 'nothing is called on load');
  await click(root, 'Connect wallet');
  assert.equal(s.started.length, 1);
  await click(root, 'Search vaults');
  await click(root, 'Select');
  await type(root, 'fromToken', USDC_ARB);
  await type(root, 'fromAmount', '1000000');
  await click(root, 'Build deposit');
  return root;
}

test('deposit: confirm sends once, after review, through the flow functions', async () => {
  const s = setup();
  const root = await toReview(s);
  assert.deepEqual(s.names(), ['searchVaults', 'buildRoute']);
  assert.deepEqual(s.calls[0][1], { allowedNetworks: ['base'], minTvl: 1000000, perPage: 10 });
  assert.ok(text(root.root).includes('Approvals the SDK will request first: 1'));

  await act(async () => {
    const onClick = button(root, 'Confirm deposit').props.onClick;
    onClick();
    onClick();
  });
  assert.deepEqual(s.names(), ['searchVaults', 'buildRoute', 'sendRouteTransaction', 'submitReceipt', 'pollStatus']);
  assert.ok(text(root.root).includes('Route settled.'));
  assert.ok(text(root.root).includes('Load positions to check vault credit'));
  assert.ok(!text(root.root).includes('Deposit complete.'));
  assert.equal(buttons(root, 'Confirm deposit').length, 0);
});

test('deposit: a chain or input change withdraws the confirmation', async () => {
  const s = setup();
  const chain = await toReview(s);
  await s.emit('chainChanged', '0x1');
  assert.equal(buttons(chain, 'Confirm deposit').length, 0);

  const t = setup();
  const input = await toReview(t);
  await type(input, 'fromAmount', '2000000');
  assert.equal(buttons(input, 'Confirm deposit').length, 0);
  assert.ok(![...s.names(), ...t.names()].includes('sendRouteTransaction'));
});

test('deposit: a chain change while building discards the built route', async () => {
  let finish!: (route: BuildRouteResult) => void;
  const s = setup({ buildRoute: () => new Promise<BuildRouteResult>((resolve) => { finish = resolve; }) });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  await click(root, 'Search vaults');
  await click(root, 'Select');
  await type(root, 'fromToken', USDC_ARB);
  await type(root, 'fromAmount', '1000000');
  let building!: Promise<void>;
  await act(async () => { building = button(root, 'Build deposit').props.onClick(); });
  assert.ok(s.names().includes('buildRoute'));
  await s.emit('chainChanged', '0x1');
  await act(async () => { finish(route()); await building; });
  assert.equal(buttons(root, 'Confirm deposit').length, 0);
  assert.ok(text(root.root).includes('changed while building'));
  assert.ok(!s.names().includes('sendRouteTransaction'));
});

test('deposit: the source chain is read from the wallet when building', async () => {
  const s = setup();
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  await click(root, 'Search vaults');
  await click(root, 'Select');
  // Some wallets switch chains without emitting chainChanged.
  s.wallet.chain = '0x2105';
  await type(root, 'fromToken', USDC_ARB);
  await type(root, 'fromAmount', '1000000');
  await click(root, 'Build deposit');
  const build = s.calls.find((c) => c[0] === 'buildRoute')!;
  assert.equal((build[1] as { fromChain: string }).fromChain, '8453');
});

test('deposit: an outage during search keeps the filters and does not retry', async () => {
  const s = setup({ searchVaults: async () => { throw Object.assign(new Error('HTTP 503'), { name: 'HttpError', status: 503 }); } });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  await type(root, 'minTvl', '5000000');
  await click(root, 'Search vaults');
  assert.deepEqual(s.names(), ['searchVaults']);
  assert.ok(text(root.root).includes('temporarily unavailable'));
  assert.equal(root.root.find((n) => n.type === 'input' && n.props.name === 'minTvl').props.value, '5000000');
});

test('withdrawal: review first, then each step is sent and confirmed on the vault chain', async () => {
  const s = setup();
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  await click(root, 'Load positions');
  assert.ok(text(root.root).includes('$1.50'));
  await click(root, 'Withdraw all');
  assert.deepEqual(s.names(), ['getVaultPositions', 'getVaultRedeemActions']);
  assert.ok(text(root.root).includes('in 2 transaction(s): approve, redeem'));

  await act(async () => {
    const onClick = button(root, 'Confirm withdrawal').props.onClick;
    onClick();
    onClick();
  });
  assert.deepEqual(s.names().filter((n) => n === 'sendVaultRedeemTx').length, 2);
  assert.deepEqual(s.confirmed, [[HASH, 8453], [HASH, 8453]]);
  assert.ok(text(root.root).includes('Withdrawal complete'));
});

test('withdrawal: an account change cancels the review', async () => {
  const s = setup();
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  await click(root, 'Load positions');
  await click(root, 'Withdraw all');
  await s.emit('accountsChanged', ['0x2222222222222222222222222222222222222222']);
  assert.equal(buttons(root, 'Confirm withdrawal').length, 0);
  assert.ok(!s.names().includes('sendVaultRedeemTx'));
});

async function connected(s: ReturnType<typeof setup>) {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<EarnApp {...s.props} />); });
  await click(root, 'Connect wallet');
  return root;
}

test('search: editing the network or TVL drops the old results and cursor', async () => {
  for (const [name, value] of [['network', 'arbitrum'], ['minTvl', '5000000']] as const) {
    const s = setup();
    const root = await connected(s);
    await click(root, 'Search vaults');
    assert.equal(buttons(root, 'Select').length, 1);
    await type(root, name, value);
    assert.equal(buttons(root, 'Load more').length, 0, name);
    assert.equal(buttons(root, 'Select').length, 0, name);
    await click(root, 'Search vaults');
    const queries = s.calls.filter((c) => c[0] === 'searchVaults').map((c) => c[1] as { page?: number });
    assert.deepEqual(queries.map((q) => q.page), [undefined, undefined], name);
  }
});

test('search: load more asks for the next page of the search shown', async () => {
  const s = setup();
  const root = await connected(s);
  await click(root, 'Search vaults');
  await click(root, 'Load more');
  const queries = s.calls.filter((c) => c[0] === 'searchVaults').map((c) => c[1]);
  assert.deepEqual(queries, [
    { allowedNetworks: ['base'], minTvl: 1000000, perPage: 10 },
    { allowedNetworks: ['base'], minTvl: 1000000, perPage: 10, page: 2 },
  ]);
  assert.equal(buttons(root, 'Select').length, 2);
});

test('search: a failed new search leaves no old results or cursor behind', async () => {
  let fail = false;
  const s = setup({ searchVaults: async () => { if (fail) throw httpError(503); return { vaults: [vault], nextPage: 2 }; } });
  const root = await connected(s);
  await click(root, 'Search vaults');
  fail = true;
  await click(root, 'Search vaults');
  assert.equal(buttons(root, 'Load more').length, 0);
  assert.equal(buttons(root, 'Select').length, 0);
  assert.ok(text(root.root).includes('temporarily unavailable'));
});

test('positions: a late response or error for the previous account is dropped', async () => {
  for (const outcome of ['resolve', 'reject'] as const) {
    let settle!: () => void;
    const s = setup({
      getVaultPositions: () => new Promise((resolve, reject) => {
        settle = () => (outcome === 'resolve' ? resolve([position]) : reject(httpError(503)));
      }),
    });
    const root = await connected(s);
    await act(async () => { button(root, 'Load positions').props.onClick(); });
    await s.emit('accountsChanged', [OTHER]);
    await act(async () => { settle(); });
    assert.equal(buttons(root, 'Withdraw all').length, 0, outcome);
    assert.ok(!text(root.root).includes('$1.50'), outcome);
    assert.ok(!text(root.root).includes('temporarily unavailable'), outcome);
    assert.ok(text(root.root).includes(OTHER), outcome);
  }
});

test('positions: reconnecting as another account clears the previous positions', async () => {
  const s = setup();
  const root = await connected(s);
  await click(root, 'Load positions');
  assert.equal(buttons(root, 'Withdraw all').length, 1);
  s.wallet.account = OTHER;
  await click(root, 'Reconnect wallet');
  assert.equal(buttons(root, 'Withdraw all').length, 0);
  assert.ok(text(root.root).includes(OTHER));
});

test('withdrawal: a failure at a later step still shows the earlier step hashes', async () => {
  let sends = 0;
  const s = setup({ sendVaultRedeemTx: async () => { sends += 1; if (sends === 2) throw new Error('User rejected the request.'); return HASH2; } });
  const root = await connected(s);
  await click(root, 'Load positions');
  await click(root, 'Withdraw all');
  await click(root, 'Confirm withdrawal');
  const shown = text(root.root);
  assert.ok(shown.includes('Stopped at step 2'));
  assert.ok(shown.includes(`Earlier steps confirmed: ${HASH2}`));
  assert.ok(!shown.includes(HASH));
});
