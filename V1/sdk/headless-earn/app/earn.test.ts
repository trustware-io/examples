import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NATIVE, buildDeposit, checkRoute, depositRequest, describeBuildError, describeReadError, guardedWallet, positionRow,
  prepareWithdrawal, receiptWaiter, runWithdrawal, searchParams, sendDeposit, type Binding, type DepositInput,
} from './earn';
import { ACCOUNT, ASSET, HASH, HASH2, OTHER, USDC_ARB, VAULT_ID, fakeSdk, httpError, position, redeemAction, route, vault } from './fixtures';

const input: DepositInput = { vault, account: ACCOUNT, fromChainId: 42161, fromToken: USDC_ARB, fromAmount: '1000000' };

test('deposit request names the vault and its chain and asset, and carries no hooks', () => {
  const request = depositRequest(input);
  assert.deepEqual(request.vault, { vaultId: VAULT_ID, network: 'base' });
  assert.equal(request.toChain, '8453');
  assert.equal(request.toToken, ASSET);
  assert.equal(request.toAddress, ACCOUNT);
  assert.equal(request.fromAddress, ACCOUNT);
  assert.equal(request.fromChain, '42161');
  assert.equal('hooks' in request, false);
});

test('deposit request rejects amounts that are not positive base units', () => {
  for (const fromAmount of ['0', '1.5', '1e6', '-1', ' 1', '']) {
    assert.throws(() => depositRequest({ ...input, fromAmount }), /base units/);
  }
  assert.throws(() => depositRequest({ ...input, fromToken: 'usdc' }), /source token/);
});

test('building a deposit sends nothing', async () => {
  const { sdk, names, calls } = fakeSdk();
  const review = await buildDeposit(sdk, input);
  assert.deepEqual(names(), ['buildRoute']);
  assert.deepEqual(calls[0][1], depositRequest(input));
  assert.equal(review.fromChainId, 42161);
});

test('a vault that can\'t be built surfaces the RouteError and sends nothing', async () => {
  const routeError = Object.assign(new Error('no route available for this pair'), { name: 'RouteError', providers: [] });
  const { sdk, names } = fakeSdk({ buildRoute: async () => { throw routeError; } });
  await assert.rejects(() => buildDeposit(sdk, input), (err) => {
    assert.match(describeBuildError(err), /can't build this deposit: no route available/);
    return true;
  });
  assert.deepEqual(names(), ['buildRoute']);
});

test('route checks refuse sponsored, wrong-chain and unexpected approvals', () => {
  const request = depositRequest(input);
  checkRoute(route(), request);
  const bad = [
    route({ sponsorship: {} as never }),
    route({ txReq: { to: OTHER, data: '0xabcd', chainId: 8453 } }),
    route({ route: { estimate: { fromAmount: '2000000' } } }),
    route({ route: { estimate: { fromAmount: '1000000' }, execution: { approvals: [{ tokenAddress: ASSET, spender: OTHER, amount: '1000000' }] } } }),
    route({ route: { estimate: { fromAmount: '1000000' }, execution: { approvals: [{ tokenAddress: USDC_ARB, spender: OTHER, amount: '1000001' }] } } }),
  ];
  for (const r of bad) assert.throws(() => checkRoute(r, request));
  const native = depositRequest({ ...input, fromToken: NATIVE });
  assert.throws(() => checkRoute(route(), native), /approval/);
});

test('a confirmed deposit sends once, then records the receipt and polls status', async () => {
  const { sdk, names, calls } = fakeSdk();
  const review = await buildDeposit(sdk, input);
  const submitted: string[] = [];
  const outcome = await sendDeposit(sdk, review, (hash) => submitted.push(hash));
  assert.deepEqual(names(), ['buildRoute', 'sendRouteTransaction', 'submitReceipt', 'pollStatus']);
  assert.equal(calls[1][1], review.route);
  assert.equal(calls[1][2], 42161);
  assert.deepEqual(calls[2].slice(1), ['intent-fixture', HASH]);
  assert.deepEqual(submitted, [HASH]);
  assert.equal(outcome.kind, 'success');
});

test('submission is never reported as completion', async () => {
  for (const [status, kind] of [['bridging', 'pending'], ['failed', 'failed'], ['expired', 'expired']] as const) {
    const { sdk } = fakeSdk({ pollStatus: async () => ({ status }) as never });
    const outcome = await sendDeposit(sdk, await buildDeposit(sdk, input), () => {});
    assert.equal(outcome.kind, kind);
  }
  const { sdk } = fakeSdk({ pollStatus: async () => { throw httpError(404); } });
  assert.equal((await sendDeposit(sdk, await buildDeposit(sdk, input), () => {})).kind, 'pending');
});

test('an expired route is reported as not sent; any other send failure is unknown and not retried', async () => {
  const expired = fakeSdk({ sendRouteTransaction: async () => { throw Object.assign(new Error('expired'), { name: 'RouteExpiredError' }); } });
  assert.equal((await sendDeposit(expired.sdk, await buildDeposit(expired.sdk, input), () => {})).kind, 'not-sent');

  const rejected = fakeSdk({ sendRouteTransaction: async () => { throw new Error('User rejected the request.'); } });
  const outcome = await sendDeposit(rejected.sdk, await buildDeposit(rejected.sdk, input), () => {});
  assert.equal(outcome.kind, 'unknown');
  assert.deepEqual(rejected.names(), ['buildRoute', 'sendRouteTransaction']);

  const receipt = fakeSdk({ submitReceipt: async () => { throw new Error('refused'); } });
  const unrecorded = await sendDeposit(receipt.sdk, await buildDeposit(receipt.sdk, input), () => {});
  assert.deepEqual(unrecorded.kind === 'unknown' && unrecorded.hash, HASH);
  assert.equal(receipt.names().filter((n) => n === 'sendRouteTransaction').length, 1);
});

test('position rows use lpToken USD and scale the asset value by asset decimals', () => {
  const row = positionRow(position);
  assert.equal(row.valueUsd, '1.50');
  assert.notEqual(row.valueUsd, position.asset.balanceUsd);
  // 1500000 asset base units at 6 decimals. At the share's 18 decimals it would be ~0.
  assert.equal(row.inAsset, '1.5');
});

test('search sends one page of at most 10 and an outage keeps nothing hidden', () => {
  assert.deepEqual(searchParams({ network: 'base', minTvl: '1000000' }), { allowedNetworks: ['base'], minTvl: 1000000, perPage: 10 });
  assert.equal(searchParams({ network: 'base', minTvl: '0' }, 2).page, 2);
  assert.throws(() => searchParams({ network: 'base', minTvl: '' }), /Minimum TVL/);
  assert.throws(() => searchParams({ network: '', minTvl: '1' }), /network/);
  assert.match(describeReadError(httpError(503)), /temporarily unavailable.*filters are kept/);
  assert.match(describeReadError(Object.assign(new Error('Rate limit exceeded. Try again in 30 seconds.'), { name: 'RateLimitError' })), /30 seconds/);
});

test('withdrawal asks for the full position with the asset address, and sends nothing', async () => {
  const { sdk, names, calls } = fakeSdk();
  const plan = await prepareWithdrawal(sdk, position, ACCOUNT);
  assert.deepEqual(names(), ['getVaultRedeemActions']);
  assert.deepEqual(calls[0][1], { address: ACCOUNT, network: 'base', vaultId: VAULT_ID, assetAddress: ASSET, all: true });
  assert.equal(plan.chainId, 8453);
});

test('withdrawal refuses actions off the vault chain before sending any', async () => {
  const { sdk, names } = fakeSdk({ getVaultRedeemActions: async () => [redeemAction('approve'), redeemAction('redeem', 1)] });
  await assert.rejects(() => prepareWithdrawal(sdk, position, ACCOUNT), /not on the vault's chain/);
  assert.deepEqual(names(), ['getVaultRedeemActions']);
});

test('withdrawal sends in order and waits for each successful receipt', async () => {
  const hashes = [HASH, HASH2];
  const { sdk, names } = fakeSdk({ sendVaultRedeemTx: async () => hashes.shift()! });
  const order: string[] = [];
  const confirm = async (hash: string, chainId: number) => { order.push(`confirm ${hash.slice(0, 4)} on ${chainId}`); return 'success' as const; };
  const outcome = await runWithdrawal(sdk, await prepareWithdrawal(sdk, position, ACCOUNT), confirm, (step) => order.push(`sent ${step}`));
  assert.deepEqual(outcome, { kind: 'completed', hashes: [HASH, HASH2] });
  assert.deepEqual(order, ['sent 0', 'confirm 0xaa on 8453', 'sent 1', 'confirm 0xbb on 8453']);
  assert.deepEqual(names(), ['getVaultRedeemActions', 'sendVaultRedeemTx', 'sendVaultRedeemTx']);
});

test('withdrawal stops at a revert, an unconfirmed receipt or a rejection, and never resends', async () => {
  for (const confirm of [async () => 'reverted' as const, async () => { throw new Error('timed out'); }]) {
    const { sdk, names } = fakeSdk();
    const outcome = await runWithdrawal(sdk, await prepareWithdrawal(sdk, position, ACCOUNT), confirm, () => {});
    assert.equal(outcome.kind, 'stopped');
    assert.equal(outcome.kind === 'stopped' && outcome.hash, HASH);
    assert.equal(names().filter((n) => n === 'sendVaultRedeemTx').length, 1);
  }
  const { sdk, names } = fakeSdk({ sendVaultRedeemTx: async () => { throw new Error('User rejected the request.'); } });
  const outcome = await runWithdrawal(sdk, await prepareWithdrawal(sdk, position, ACCOUNT), async () => 'success', () => {});
  assert.deepEqual(outcome.kind === 'stopped' && [outcome.step, outcome.hashes], [0, []]);
  assert.equal(names().filter((n) => n === 'sendVaultRedeemTx').length, 1);
});

test('receipt waiter refuses a wallet on another chain and reads the receipt status', async () => {
  const requests: string[] = [];
  let chain = '0x1';
  let status = '0x1';
  const provider = {
    request: async ({ method }: { method: string }) => {
      requests.push(method);
      if (method === 'eth_chainId') return chain;
      if (method === 'eth_blockNumber') return '0x10';
      if (method === 'eth_getTransactionReceipt') {
        return { transactionHash: HASH, blockHash: `0x${'c'.repeat(64)}`, blockNumber: '0x10', status, transactionIndex: '0x0',
          from: ACCOUNT, to: VAULT_ID, cumulativeGasUsed: '0x1', gasUsed: '0x1', logs: [], logsBloom: `0x${'0'.repeat(512)}`, type: '0x2', effectiveGasPrice: '0x1', contractAddress: null };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const confirm = receiptWaiter(provider, 2_000);
  await assert.rejects(() => confirm(HASH, 8453), /no longer on chain 8453/);
  assert.ok(!requests.includes('eth_getTransactionReceipt'));
  chain = '0x2105';
  assert.equal(await confirm(HASH, 8453), 'success');
  status = '0x0';
  assert.equal(await confirm(HASH, 8453), 'reverted');
});

test('wallet guard rechecks the confirmation after its wallet reads, right before sending', async () => {
  // Revoke or replace the confirmation while the guard awaits each read.
  for (const during of ['eth_accounts', 'eth_chainId']) {
    for (const change of ['revoke', 'replace'] as const) {
      let sends = 0;
      let current = true;
      let binding: Binding = { account: ACCOUNT, chainId: 8453, current: () => current };
      const provider = {
        request: async ({ method }: { method: string }) => {
          if (method === during) {
            if (change === 'revoke') current = false;
            else binding = { account: ACCOUNT, chainId: 8453, current: () => true };
          }
          if (method === 'eth_accounts') return [ACCOUNT];
          if (method === 'eth_chainId') return '0x2105';
          if (method === 'eth_sendTransaction') { sends += 1; return HASH; }
          throw new Error(`unexpected ${method}`);
        },
      };
      const wallet = guardedWallet(provider, () => binding);
      await assert.rejects(
        () => wallet.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, chainId: '0x2105' }] }),
        /confirmation was withdrawn/,
        `${change} during ${during}`,
      );
      assert.equal(sends, 0, `${change} during ${during}`);
    }
  }
});

test('wallet guard sends only for the confirmed account, chain and confirmation', async () => {
  let account = ACCOUNT;
  let chain = '0xa4b1';
  const sent: unknown[] = [];
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === 'eth_accounts') return [account];
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { chain = (params as [{ chainId: string }])[0].chainId; return null; }
      if (method === 'eth_sendTransaction') { sent.push(params); return HASH; }
      throw new Error(`unexpected ${method}`);
    },
  };
  let current = true;
  let binding: Binding | null = null;
  const wallet = guardedWallet(provider, () => binding);
  const send = (from: string) => wallet.request({ method: 'eth_sendTransaction', params: [{ from, chainId: '0xa4b1' }] });

  await assert.rejects(() => send(ACCOUNT), /Nothing is confirmed/);
  binding = { account: ACCOUNT, chainId: 42161, current: () => current };
  await assert.rejects(() => send(OTHER), /reviewed account/);
  await assert.rejects(() => wallet.switchChain(1), /Refusing to switch/);
  account = OTHER;
  await assert.rejects(() => send(ACCOUNT), /account changed/);
  account = ACCOUNT;
  chain = '0x1';
  await assert.rejects(() => send(ACCOUNT), /different chain/);
  await wallet.switchChain(42161);
  current = false;
  await assert.rejects(() => send(ACCOUNT), /Nothing is confirmed/);
  assert.equal(sent.length, 0);
  current = true;
  assert.equal(await send(ACCOUNT), HASH);
  assert.equal(sent.length, 1);
});
