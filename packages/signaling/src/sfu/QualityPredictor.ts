/**
 * QualityPredictor — flag a call that is *about to* get bad, while
 * it still sounds fine.
 *
 * The GCC estimator and the jitter buffer describe the present: the
 * current loss fraction, the current jitter, the current delay
 * trend. By the time those numbers are bad, the call already sounds
 * bad. This module looks at the *trajectory*: it keeps the recent
 * per-second quality samples, fits a least-squares trend to loss
 * and jitter separately, projects both one horizon (default 60 s)
 * into the future, and converts current and projected conditions to
 * an estimated MOS with a small, documented model:
 *
 *   MOS = clamp(4.4 − 18·loss − 0.01·max(0, jitterMs − 25), 1, 4.5)
 *
 * (5% loss costs ~0.9 MOS; jitter only starts costing above a 25 ms
 * base the jitter buffer can absorb.) The outlook is:
 *
 *   - 'degrading' when the projection lands below MOS 3.5 — the
 *     "clearly impaired" line — and is at least 0.15 below the
 *     current MOS, i.e. the call is heading somewhere noticeably
 *     worse than where it is;
 *   - 'watch' when the projected drop is at least 0.1, or the
 *     projection is under 3.8 and falling at all;
 *   - 'stable' otherwise, including improving trends;
 *   - 'insufficient-data' with fewer than 3 samples.
 *
 * This is a linear trend extrapolation, stated plainly: it catches
 * the common real-world failure — a path congesting steadily as a
 * competing flow ramps — and it will miss step changes (a Wi-Fi
 * handover, a microwave oven). It is an early-warning indicator,
 * not a guarantee, and the UI copy says so.
 */

import { BandwidthEstimator } from './BandwidthEstimator';
import { JitterBuffer } from './JitterBuffer';

export interface QualitySample {
  /** Sample time, ms (any monotonic clock). */
  atMs: number;
  /** Packet-loss fraction over the sampling interval, 0..1. */
  lossFraction: number;
  /** Smoothed jitter, ms. */
  jitterMs: number;
  /** Optional GCC delay-trend slope at sample time, ms/s. */
  trendSlopeMsPerSec?: number;
}

export type QualityOutlook =
  | 'stable'
  | 'watch'
  | 'degrading'
  | 'insufficient-data';

export interface PredictorOptions {
  /** How far ahead to project, ms. */
  horizonMs?: number;
  /** Use at most this many of the most recent samples. */
  windowSize?: number;
}

export interface QualityPrediction {
  outlook: QualityOutlook;
  /** MOS estimated from the most recent sample. */
  currentMos: number;
  /** MOS estimated from the trend projection at the horizon. */
  predictedMos: number;
  predictedLossFraction: number;
  predictedJitterMs: number;
  /** Least-squares trends, per minute. Positive is worse. */
  lossSlopePerMin: number;
  jitterSlopePerMin: number;
  samplesUsed: number;
  horizonMs: number;
}

const DEFAULTS = { horizonMs: 60_000, windowSize: 12 };
const MIN_SAMPLES = 3;

export function estimateMos(lossFraction: number, jitterMs: number): number {
  const raw =
    4.4 - 18 * lossFraction - 0.01 * Math.max(0, jitterMs - 25);
  return Math.round(Math.min(4.5, Math.max(1, raw)) * 100) / 100;
}

/** Least-squares slope of ys against xs; 0 when xs has no spread. */
function slope(xs: number[], ys: number[]): number {
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  return den > 0 ? num / den : 0;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function predictQuality(
  samples: QualitySample[],
  options: PredictorOptions = {}
): QualityPrediction {
  const horizonMs = options.horizonMs ?? DEFAULTS.horizonMs;
  const windowSize = options.windowSize ?? DEFAULTS.windowSize;
  const ordered = [...samples].sort((a, b) => a.atMs - b.atMs);
  const used = ordered.slice(-windowSize);
  const last = used[used.length - 1];

  if (!last || used.length < MIN_SAMPLES) {
    const currentMos = last ? estimateMos(last.lossFraction, last.jitterMs) : 4.5;
    return {
      outlook: 'insufficient-data',
      currentMos,
      predictedMos: currentMos,
      predictedLossFraction: last?.lossFraction ?? 0,
      predictedJitterMs: last?.jitterMs ?? 0,
      lossSlopePerMin: 0,
      jitterSlopePerMin: 0,
      samplesUsed: used.length,
      horizonMs,
    };
  }

  // Fit against minutes so slopes read naturally per minute.
  const t0 = used[0].atMs;
  const xsMin = used.map((s) => (s.atMs - t0) / 60_000);
  const lossSlopePerMin = slope(xsMin, used.map((s) => s.lossFraction));
  const jitterSlopePerMin = slope(xsMin, used.map((s) => s.jitterMs));
  const meanLoss = used.reduce((a, s) => a + s.lossFraction, 0) / used.length;
  const meanJitter = used.reduce((a, s) => a + s.jitterMs, 0) / used.length;
  const meanX = xsMin.reduce((a, b) => a + b, 0) / xsMin.length;
  const projectAtMin = (last.atMs - t0 + horizonMs) / 60_000;
  const predictedLoss = Math.max(
    0,
    meanLoss + lossSlopePerMin * (projectAtMin - meanX)
  );
  const predictedJitter = Math.max(
    0,
    meanJitter + jitterSlopePerMin * (projectAtMin - meanX)
  );

  const currentMos = estimateMos(last.lossFraction, last.jitterMs);
  const predictedMos = estimateMos(predictedLoss, predictedJitter);
  const drop = currentMos - predictedMos;

  let outlook: QualityOutlook = 'stable';
  if (predictedMos < 3.5 && drop >= 0.15) outlook = 'degrading';
  else if (drop >= 0.1 || (predictedMos < 3.8 && drop > 0)) outlook = 'watch';

  return {
    outlook,
    currentMos,
    predictedMos,
    predictedLossFraction: Math.round(predictedLoss * 10_000) / 10_000,
    predictedJitterMs: round2(predictedJitter),
    lossSlopePerMin: round2(lossSlopePerMin * 1000) / 1000,
    jitterSlopePerMin: round2(jitterSlopePerMin),
    samplesUsed: used.length,
    horizonMs,
  };
}

/**
 * Build a quality sample from the live SFU stats: the GCC
 * estimator's most recent epoch loss and delay trend, and the
 * jitter buffer's smoothed jitter estimate.
 */
export function sampleFromStats(
  estimator: BandwidthEstimator,
  jitterBuffer: JitterBuffer,
  atMs: number
): QualitySample {
  return {
    atMs,
    lossFraction: estimator.getLossFraction(),
    jitterMs: jitterBuffer.stats().jitterMs,
    trendSlopeMsPerSec: estimator.getTrendSlopeMsPerSec(),
  };
}
