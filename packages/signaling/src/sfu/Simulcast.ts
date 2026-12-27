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

/**
 * Pick the highest layer whose bitrate fits in `budgetBps` after
 * headroom. Always returns at least the lowest layer: a pixelated
 * picture beats a frozen one, and the estimator will push the budget
 * up again when the path recovers.
 */
export function selectLayerForBudget(
  budgetBps: number,
  layers: SimulcastLayer[] = DEFAULT_LAYERS
): SimulcastLayer {
  const usable = budgetBps * LAYER_HEADROOM;
  let chosen = layers[0];
  for (const layer of layers) {
    if (layer.maxBitrateBps <= usable) chosen = layer;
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
  const ideal = selectLayerForBudget(budgetBps, layers);
  const curIdx = layerIndex(layers, current.rid);
  const idealIdx = layerIndex(layers, ideal.rid);
  if (idealIdx < curIdx) return ideal; // downgrade immediately
  if (idealIdx > curIdx) {
    // Upgrade only if the budget clears the ideal layer with margin.
    return selectLayerForBudget(budgetBps / upgradeMargin, layers);
  }
  return current;
}
