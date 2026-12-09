import test from 'node:test';
import assert from 'node:assert/strict';
import { EXAMPLE_MIN_TVL_USD, earnWidgetSetup } from './config.ts';

test('Earn is enabled in swap mode with an open, floored vault list', () => {
  const { ready, config } = earnWidgetSetup('browser-key');
  assert.equal(ready, true);
  assert.equal(config.mode, 'swap');
  assert.deepEqual(config.features.vaultDeposits, { mode: 'open', open: { minTvl: EXAMPLE_MIN_TVL_USD } });
  assert.equal('swapMode' in config.features, false);
});

test('the floor is editable and must be a non-negative number', () => {
  assert.equal(earnWidgetSetup('browser-key', 0).config.features.vaultDeposits.open.minTvl, 0);
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => earnWidgetSetup('browser-key', bad));
});

test('without a key the widget is not mounted', () => {
  for (const key of ['', '   ']) {
    const setup = earnWidgetSetup(key);
    assert.equal(setup.ready, false);
    assert.match(setup.message, /NEXT_PUBLIC_TRUSTWARE_API_KEY/);
  }
});
