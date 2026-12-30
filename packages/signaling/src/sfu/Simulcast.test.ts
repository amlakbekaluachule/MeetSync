import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LAYERS,
  selectLayerForBudget,
  selectLayerWithHysteresis,
  type SimulcastLayer,
} from './Simulcast';

const [q, h, f] = DEFAULT_LAYERS;
// Budgets are pre-headroom: usable = budget * 0.85.
const BUDGET_F = 2_000_000; // usable 1.7M >= 1.5M (full)
const BUDGET_H = 800_000; //   usable 680k >= 500k, < 1.5M (half)
const BUDGET_Q = 200_000; //   usable 170k >= 150k only (quarter)

test('selects the highest layer the budget sustains', () => {
  assert.equal(selectLayerForBudget(BUDGET_F).rid, 'f');
  assert.equal(selectLayerForBudget(BUDGET_H).rid, 'h');
  assert.equal(selectLayerForBudget(BUDGET_Q).rid, 'q');
});

test('a starved or nonsensical budget still returns the lowest layer', () => {
  assert.equal(selectLayerForBudget(0).rid, 'q');
  assert.equal(selectLayerForBudget(-500_000).rid, 'q');
  assert.equal(selectLayerForBudget(Number.NaN).rid, 'q');
  assert.equal(selectLayerForBudget(Number.POSITIVE_INFINITY).rid, 'q');
});

test('selection is by bitrate, not array order', () => {
  // Regression: the old loop took the last *fitting* layer in array
  // order, so this shuffled ladder returned 'q' on a full budget.
  const shuffled: SimulcastLayer[] = [f, q, h];
  assert.equal(selectLayerForBudget(BUDGET_F, shuffled).rid, 'f');
  assert.equal(selectLayerForBudget(BUDGET_H, shuffled).rid, 'h');
  assert.equal(selectLayerForBudget(0, shuffled).rid, 'q');
});

test('an empty or invalid ladder throws instead of returning undefined', () => {
  assert.throws(() => selectLayerForBudget(BUDGET_F, []), /must not be empty/);
  assert.throws(
    () => selectLayerForBudget(BUDGET_F, [{ ...q, maxBitrateBps: 0 }]),
    /Invalid maxBitrateBps/
  );
  assert.throws(
    () => selectLayerForBudget(BUDGET_F, [{ ...q, maxBitrateBps: Number.NaN }]),
    /Invalid maxBitrateBps/
  );
});

test('hysteresis: downgrades are immediate', () => {
  assert.equal(selectLayerWithHysteresis(f, BUDGET_Q).rid, 'q');
  assert.equal(selectLayerWithHysteresis(f, BUDGET_H).rid, 'h');
});

test('hysteresis: upgrades require the margin, then happen', () => {
  // Budget exactly at the full-layer threshold has no margin: stay.
  const atThreshold = 1_500_000 / 0.85;
  assert.equal(selectLayerWithHysteresis(h, atThreshold).rid, 'h');
  // 25% above the threshold clears the default 1.25 margin: upgrade.
  assert.equal(selectLayerWithHysteresis(h, atThreshold * 1.3).rid, 'f');
  // Already at the ideal layer: no change.
  assert.equal(selectLayerWithHysteresis(f, BUDGET_F).rid, 'f');
});

test('hysteresis: a current layer outside the ladder takes the ideal directly', () => {
  const foreign: SimulcastLayer = {
    rid: 'f',
    width: 1920,
    height: 1080,
    maxBitrateBps: 3_000_000,
    maxFramerate: 60,
  };
  // 'f' rid exists in the ladder but with a different bitrate; index
  // based logic would treat it as the ladder's full layer. Bitrate
  // comparison sees a 3 Mbps current layer and a half-layer budget:
  // immediate downgrade to the ideal.
  assert.equal(selectLayerWithHysteresis(foreign, BUDGET_H).rid, 'h');
  // Current layer 'f' is not in a [q, h] ladder at all: no hysteresis
  // rung to protect, so the ideal for that ladder is taken directly.
  assert.equal(selectLayerWithHysteresis(f, BUDGET_F, [q, h]).rid, 'h');
});

test('hysteresis: an upgrade margin below 1 is rejected', () => {
  assert.throws(() => selectLayerWithHysteresis(h, BUDGET_F, DEFAULT_LAYERS, 0.5), RangeError);
  assert.throws(() => selectLayerWithHysteresis(h, BUDGET_F, DEFAULT_LAYERS, Number.NaN), RangeError);
});
