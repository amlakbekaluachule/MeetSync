import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BandwidthEstimator } from './BandwidthEstimator';

/** Constant-rate stream arriving with a fixed network latency. */
function healthyTrace(est: BandwidthEstimator, packets: number): void {
  for (let i = 0; i < packets; i++) {
    est.addPacket({
      sentAtMs: i * 10,
      receivedAtMs: i * 10 + 50,
      sizeBytes: 1200,
    });
  }
}

test('healthy path: estimate grows above the initial value', () => {
  const est = new BandwidthEstimator();
  healthyTrace(est, 500); // 5 simulated seconds at 100 pkt/s
  assert.notEqual(est.getState(), 'overuse');
  assert.ok(
    est.getEstimateBps() > 900_000,
    `expected growth past 900 kbps, got ${est.getEstimateBps()}`
  );
  assert.ok(Math.abs(est.getTrendSlopeMsPerSec()) < 5);
});

test('queue build-up is detected as overuse and cuts the estimate', () => {
  const est = new BandwidthEstimator();
  // Sender keeps a 10 ms cadence but the path delivers packets with a
  // steadily growing spacing: a queue is building.
  let recv = 50;
  for (let i = 0; i < 400; i++) {
    recv += 10 + i * 0.05;
    est.addPacket({ sentAtMs: i * 10, receivedAtMs: recv, sizeBytes: 1200 });
  }
  assert.equal(est.getState(), 'overuse');
  assert.ok(est.getTrendSlopeMsPerSec() > 25);
  assert.ok(
    est.getEstimateBps() < 300_000,
    `expected estimate below the 300 kbps start, got ${est.getEstimateBps()}`
  );
});

test('estimate recovers after congestion clears', () => {
  const est = new BandwidthEstimator();
  let recv = 50;
  for (let i = 0; i < 300; i++) {
    recv += 10 + i * 0.05;
    est.addPacket({ sentAtMs: i * 10, receivedAtMs: recv, sizeBytes: 1200 });
  }
  assert.equal(est.getState(), 'overuse');
  const lowPoint = est.getEstimateBps();
  // Path clears: spacing returns to the send cadence.
  for (let i = 300; i < 900; i++) {
    recv += 10;
    est.addPacket({ sentAtMs: i * 10, receivedAtMs: recv, sizeBytes: 1200 });
  }
  assert.notEqual(est.getState(), 'overuse');
  assert.ok(est.getEstimateBps() > lowPoint);
});

test('estimate stays inside the configured bounds', () => {
  const est = new BandwidthEstimator({ maxBps: 500_000 });
  healthyTrace(est, 1000);
  assert.ok(est.getEstimateBps() <= 500_000);
  const floor = new BandwidthEstimator({ minBps: 50_000 });
  let recv = 0;
  for (let i = 0; i < 600; i++) {
    recv += 10 + i * 0.2;
    floor.addPacket({ sentAtMs: i * 10, receivedAtMs: recv, sizeBytes: 1200 });
  }
  assert.ok(floor.getEstimateBps() >= 50_000);
});

test('reordered packets do not corrupt the trend', () => {
  const est = new BandwidthEstimator();
  healthyTrace(est, 100);
  // A packet with an older sender timestamp arrives late.
  est.addPacket({ sentAtMs: 500, receivedAtMs: 2000, sizeBytes: 1200 });
  healthyTrace(est, 0); // no-op, keeps types honest
  assert.ok(Number.isFinite(est.getEstimateBps()));
  assert.equal(est.getPacketCount(), 101);
});
