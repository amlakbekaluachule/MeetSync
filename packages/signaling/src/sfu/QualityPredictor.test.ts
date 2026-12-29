import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateMos,
  predictQuality,
  sampleFromStats,
} from './QualityPredictor';
import type { QualitySample } from './QualityPredictor';
import { BandwidthEstimator } from './BandwidthEstimator';
import { JitterBuffer } from './JitterBuffer';

/** `count` samples, `stepMs` apart, loss/jitter moving linearly. */
function series(
  count: number,
  stepMs: number,
  lossFrom: number,
  lossTo: number,
  jitterFrom: number,
  jitterTo: number
): QualitySample[] {
  const out: QualitySample[] = [];
  for (let i = 0; i < count; i++) {
    const f = count === 1 ? 0 : i / (count - 1);
    out.push({
      atMs: i * stepMs,
      lossFraction: lossFrom + (lossTo - lossFrom) * f,
      jitterMs: jitterFrom + (jitterTo - jitterFrom) * f,
    });
  }
  return out;
}

test('estimateMos follows the documented model', () => {
  assert.equal(estimateMos(0, 20), 4.4); // clean path; jitter under the 25ms base is free
  assert.equal(estimateMos(0.05, 25), 3.5); // 5% loss costs 0.9
  assert.equal(estimateMos(0.1, 75), 2.1); // 10% loss + 50ms excess jitter
  assert.equal(estimateMos(0.5, 300), 1); // clamped at the floor
  assert.equal(estimateMos(0, 0), 4.4);
});

test('a steadily congesting path is flagged degrading while it still sounds acceptable', () => {
  // 9 samples over 4 minutes: loss 0.5% -> 3%, jitter 20 -> 45ms.
  const samples = series(9, 30_000, 0.005, 0.03, 20, 45);
  const p = predictQuality(samples);
  assert.equal(p.outlook, 'degrading');
  // The point of the predictor: the warning fires *before* the
  // collapse — current MOS is still at/above the 3.5 impairment line
  // while the 60-second projection is already below it.
  assert.ok(p.currentMos >= 3.5, `current MOS ${p.currentMos}`);
  assert.ok(p.predictedMos < 3.5, `predicted MOS ${p.predictedMos}`);
  assert.ok(Math.abs(p.lossSlopePerMin - 0.00625) < 0.001);
  assert.ok(Math.abs(p.jitterSlopePerMin - 6.25) < 0.1);
  assert.ok(Math.abs(p.predictedLossFraction - 0.0363) < 0.001);
});

test('a flat, healthy path is stable', () => {
  const samples = series(9, 30_000, 0.01, 0.01, 25, 25);
  const p = predictQuality(samples);
  assert.equal(p.outlook, 'stable');
  assert.equal(p.currentMos, 4.22);
  assert.equal(p.predictedMos, 4.22);
  assert.equal(p.lossSlopePerMin, 0);
});

test('an improving path is stable, not degrading', () => {
  const samples = series(9, 30_000, 0.06, 0.01, 60, 30);
  const p = predictQuality(samples);
  assert.equal(p.outlook, 'stable');
  assert.ok(p.predictedMos > p.currentMos);
});

test('a mild negative trend lands on watch, between stable and degrading', () => {
  // Loss 1% -> 2.5%, jitter 25 -> 40ms over 4 minutes: projected MOS
  // drops ~0.1 but stays above the 3.5 line.
  const samples = series(9, 30_000, 0.01, 0.025, 25, 40);
  const p = predictQuality(samples);
  assert.equal(p.outlook, 'watch');
  assert.ok(p.predictedMos >= 3.5);
  // Nominal drop is 0.105; the rounded outputs subtract to ~0.1
  // (3.8 - 3.7 is 0.09999... in floating point), so assert with slack.
  assert.ok(p.currentMos - p.predictedMos >= 0.09);
});

test('noisy but trendless samples stay stable', () => {
  const samples: QualitySample[] = [];
  for (let i = 0; i < 10; i++) {
    samples.push({
      atMs: i * 10_000,
      lossFraction: i % 2 === 0 ? 0.009 : 0.011,
      jitterMs: i % 2 === 0 ? 24 : 26,
    });
  }
  assert.equal(predictQuality(samples).outlook, 'stable');
});

test('fewer than three samples is insufficient data', () => {
  assert.equal(predictQuality([]).outlook, 'insufficient-data');
  const two = series(2, 30_000, 0.01, 0.02, 25, 30);
  const p = predictQuality(two);
  assert.equal(p.outlook, 'insufficient-data');
  assert.equal(p.samplesUsed, 2);
});

test('only the configured window of recent samples drives the trend', () => {
  // Ancient history was terrible; the recent window is clean. With a
  // 5-sample window the predictor must judge the recent path only.
  const samples = [
    ...series(10, 10_000, 0.2, 0.15, 120, 100),
    ...series(5, 10_000, 0.01, 0.01, 25, 25).map((s, i) => ({
      ...s,
      atMs: 100_000 + i * 10_000,
    })),
  ];
  const p = predictQuality(samples, { windowSize: 5 });
  assert.equal(p.samplesUsed, 5);
  assert.equal(p.outlook, 'stable');
});

test('sampleFromStats reads the GCC estimator and jitter buffer', () => {
  const estimator = new BandwidthEstimator();
  const jitter = new JitterBuffer();
  // A clean 50 pps stream: constant 40ms transit, no loss, no queue.
  for (let i = 0; i < 40; i++) {
    const sentAt = i * 20;
    estimator.addPacket({ sentAtMs: sentAt, receivedAtMs: sentAt + 40, sizeBytes: 1200, seq: i + 1 });
    jitter.push({ seq: i + 1, sentAtMs: sentAt, receivedAtMs: sentAt + 40 });
  }
  const sample = sampleFromStats(estimator, jitter, 800);
  assert.equal(sample.lossFraction, 0);
  assert.equal(sample.jitterMs, 0);
  assert.equal(sample.trendSlopeMsPerSec, 0);
  assert.equal(sample.atMs, 800);
});
