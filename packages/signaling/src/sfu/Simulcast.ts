/**
 * Simulcast layer model and selection.
 *
 * A publisher encodes the same video at several resolutions/bitrates
 * ("layers"). The SFU forwards exactly one layer per publisher to each
 * subscriber — the best layer that subscriber's downlink can sustain.
 * This module defines the standard layer ladder and the pure selection
 * function; SfuRouter applies it per subscriber with hysteresis.
 */

export interface SimulcastLayer {
  /** RFC 8852 rid. */
  rid: 'q' | 'h' | 'f';
  width: number;
  height: number;
  maxBitrateBps: number;
  maxFramerate: number;
}

/** Quarter / half / full ladder used by the demo and the SFU router. */
export const DEFAULT_LAYERS: SimulcastLayer[] = [
  { rid: 'q', width: 320, height: 180, maxBitrateBps: 150_000, maxFramerate: 15 },
  { rid: 'h', width: 640, height: 360, maxBitrateBps: 500_000, maxFramerate: 30 },
  { rid: 'f', width: 1280, height: 720, maxBitrateBps: 1_500_000, maxFramerate: 30 },
];

/**
 * Fraction of the estimated bandwidth a single stream may consume.
 * Leaving headroom absorbs estimation error and audio/other streams.
 */
export const LAYER_HEADROOM = 0.85;

export function layerIndex(layers: SimulcastLayer[], rid: string): number {
  return layers.findIndex((l) => l.rid === rid);
}

function requireLayers(layers: SimulcastLayer[]): void {
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error('Simulcast layer ladder must not be empty');
  }
  for (const layer of layers) {
    if (!Number.isFinite(layer.maxBitrateBps) || layer.maxBitrateBps <= 0) {
      throw new Error(
        `Invalid maxBitrateBps for layer "${layer.rid}": ${layer.maxBitrateBps}`
      );
    }
  }
}

/** The lowest-bitrate layer in the ladder, wherever it sits in the array. */
function lowestLayer(layers: SimulcastLayer[]): SimulcastLayer {
  return layers.reduce((a, b) => (b.maxBitrateBps < a.maxBitrateBps ? b : a));
}

/**
 * Pick the highest layer whose bitrate fits in `budgetBps` after
 * headroom. Always returns at least the lowest layer: a pixelated
 * picture beats a frozen one, and the estimator will push the budget
 * up again when the path recovers.
 *
 * Selection is by bitrate, not by array position: the previous
 * implementation took the *last fitting layer in array order*, so a
 * caller passing a ladder that was not sorted ascending silently got
 * a lower layer than the budget allowed (or, with an empty ladder,
 * `undefined` despite the non-nullable return type). A non-finite or
 * negative budget is treated as zero — the lowest layer — rather
 * than letting NaN comparisons pick an arbitrary rung.
 */
export function selectLayerForBudget(
  budgetBps: number,
  layers: SimulcastLayer[] = DEFAULT_LAYERS
): SimulcastLayer {
  requireLayers(layers);
  const budget = Number.isFinite(budgetBps) ? Math.max(0, budgetBps) : 0;
  const usable = budget * LAYER_HEADROOM;
  let chosen = lowestLayer(layers);
  for (const layer of layers) {
    if (layer.maxBitrateBps <= usable && layer.maxBitrateBps > chosen.maxBitrateBps) {
      chosen = layer;
    }
  }
  return chosen;
}

/**
 * Hysteresis wrapper: upgrades require the budget to clear the next
 * layer by a margin (so a stream hovering at a boundary doesn't flap),
 * downgrades happen immediately (a congested path must shed load now).
 */
export function selectLayerWithHysteresis(
  current: SimulcastLayer,
  budgetBps: number,
  layers: SimulcastLayer[] = DEFAULT_LAYERS,
  upgradeMargin = 1.25
): SimulcastLayer {
  if (!Number.isFinite(upgradeMargin) || upgradeMargin < 1) {
    throw new RangeError(`upgradeMargin must be a finite number >= 1, got ${upgradeMargin}`);
  }
  const ideal = selectLayerForBudget(budgetBps, layers);
  const curIdx = layerIndex(layers, current.rid);
  // The current layer is not in this ladder (a stale layer object
  // from a previous ladder): there is no rung to protect with
  // hysteresis, so take the ideal layer directly.
  if (curIdx < 0) return ideal;
  // Compare by bitrate rather than array index so the semantics hold
  // even for a ladder that is not sorted ascending.
  if (ideal.maxBitrateBps < current.maxBitrateBps) return ideal; // downgrade immediately
  if (ideal.maxBitrateBps > current.maxBitrateBps) {
    // Upgrade only if the budget clears the ideal layer with margin.
    return selectLayerForBudget(budgetBps / upgradeMargin, layers);
  }
  return current;
}
