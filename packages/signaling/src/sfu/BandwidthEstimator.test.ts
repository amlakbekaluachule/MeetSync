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

test('a reordered packet does not poison the next delta (regression)', () => {
  const est = new BandwidthEstimator();
  healthyTrace(est, 100); // last: sent 990, received 1040, all deltas 0
  // Late arrival of an old packet.
  est.addPacket({ sentAtMs: 500, receivedAtMs: 1050, sizeBytes: 1200 });
  // The stream continues on its healthy cadence.
  for (let j = 0; j < 20; j++) {
    est.addPacket({
      sentAtMs: (100 + j) * 10,
      receivedAtMs: (100 + j) * 10 + 50,
      sizeBytes: 1200,
    });
  }
  // The old code overwrote the reference pointers with the stale
  // packet, so the next delta swung by -500 ms and the detector
  // flipped to underuse. The trend must stay flat instead.
  assert.ok(
    Math.abs(est.getTrendSlopeMsPerSec()) < 5,
    `slope should stay flat, got ${est.getTrendSlopeMsPerSec()}`
  );
  assert.notEqual(est.getState(), 'underuse');
});

test('loss burst on a delay-clean path cuts the estimate', () => {
  const est = new BandwidthEstimator();
  // 100 pkt/s with sequence numbers; every 5th packet is dropped by
  // the path (20% loss). Survivors arrive with perfect spacing, so
  // the delay filter sees nothing wrong — only the loss controller
  // can react.
  for (let seq = 0; seq < 600; seq++) {
    if (seq % 5 === 4) continue;
    est.addPacket({
      sentAtMs: seq * 10,
      receivedAtMs: seq * 10 + 50,
      sizeBytes: 1200,
      seq,
    });
  }
  assert.ok(est.getLossFraction() > 0.1, `loss fraction ${est.getLossFraction()}`);
  assert.notEqual(est.getState(), 'overuse'); // delay path stayed clean
  assert.ok(
    est.getEstimateBps() < 300_000,
    `loss must cut the estimate below its start, got ${est.getEstimateBps()}`
  );
});

test('light loss (1%) leaves the delay controller in charge', () => {
  const est = new BandwidthEstimator();
  for (let seq = 0; seq < 500; seq++) {
    if (seq % 100 === 99) continue;
    est.addPacket({
      sentAtMs: seq * 10,
      receivedAtMs: seq * 10 + 50,
      sizeBytes: 1200,
      seq,
    });
  }
  assert.ok(est.getLossFraction() <= 0.02);
  assert.ok(
    est.getEstimateBps() > 900_000,
    `estimate should grow like the healthy path, got ${est.getEstimateBps()}`
  );
});

test('duplicate and reordered sequence numbers are not counted as loss', () => {
  const est = new BandwidthEstimator();
  for (let seq = 0; seq < 200; seq++) {
    est.addPacket({ sentAtMs: seq * 10, receivedAtMs: seq * 10 + 50, sizeBytes: 1200, seq });
    if (seq === 100) {
      // A duplicate and a late retransmission arrive.
      est.addPacket({ sentAtMs: 1000, receivedAtMs: seq * 10 + 55, sizeBytes: 1200, seq: 100 });
      est.addPacket({ sentAtMs: 500, receivedAtMs: seq * 10 + 56, sizeBytes: 1200, seq: 50 });
    }
  }
  assert.equal(est.getLossFraction(), 0);
});
