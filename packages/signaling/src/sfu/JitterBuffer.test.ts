import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JitterBuffer } from './JitterBuffer';

/** Steady 20 ms cadence, constant 40 ms transit: a calm path. */
function calmTrace(buf: JitterBuffer, packets: number, startSeq = 0): void {
  for (let i = 0; i < packets; i++) {
    const seq = startSeq + i;
    buf.push({ seq, sentAtMs: seq * 20, receivedAtMs: seq * 20 + 40 });
  }
}

test('calm path: everything plays out in order, delay relaxes to the floor', () => {
  const buf = new JitterBuffer();
  calmTrace(buf, 100);
  const released = buf.releaseDue(100 * 20 + 500);
  assert.equal(released.length, 100);
  assert.deepEqual(released, [...released].sort((a, b) => a - b));
  const stats = buf.stats();
  assert.equal(stats.lateDropped, 0);
  assert.equal(stats.jitterMs, 0);
  assert.equal(stats.targetDelayMs, 20); // minDelayMs: no jitter, no waste
});

test('playout schedule preserves the send cadence once the delay settles', () => {
  const buf = new JitterBuffer();
  calmTrace(buf, 10); // target delay settles at the floor on a calm path
  const d0 = buf.push({ seq: 10, sentAtMs: 200, receivedAtMs: 240 });
  const d1 = buf.push({ seq: 11, sentAtMs: 220, receivedAtMs: 260 });
  const d2 = buf.push({ seq: 12, sentAtMs: 240, receivedAtMs: 280 });
  assert.equal(d1.playoutAtMs - d0.playoutAtMs, 20);
  assert.equal(d2.playoutAtMs - d1.playoutAtMs, 20);
  assert.deepEqual(buf.releaseDue(d1.playoutAtMs), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(buf.depth(), 1);
});

test('a packet arriving after its playout time is dropped as late', () => {
  const buf = new JitterBuffer();
  calmTrace(buf, 10);
  // Transit of 900 ms on a path whose playout delay is ~20-60 ms.
  const late = buf.push({ seq: 10, sentAtMs: 200, receivedAtMs: 1100 });
  assert.equal(late.late, true);
  const released = buf.releaseDue(5000);
  assert.ok(!released.includes(10));
  assert.equal(buf.stats().lateDropped, 1);
});

test('jitter burst grows the target delay; calm shrinks it back', () => {
  const buf = new JitterBuffer();
  calmTrace(buf, 50);
  const calmTarget = buf.stats().targetDelayMs;
  assert.equal(calmTarget, 20);
  // Burst: transit alternates 40 ms / 190 ms for 40 packets.
  for (let i = 0; i < 40; i++) {
    const seq = 50 + i;
    const transit = i % 2 === 0 ? 40 : 190;
    buf.push({ seq, sentAtMs: seq * 20, receivedAtMs: seq * 20 + transit });
  }
  const burstTarget = buf.stats().targetDelayMs;
  assert.ok(
    burstTarget > calmTarget + 100,
    `target should grow under jitter: calm ${calmTarget}, burst ${burstTarget}`
  );
  assert.ok(buf.stats().jitterMs > 25);
  // The path calms again; the buffer must hand the latency back.
  calmTrace(buf, 300, 90);
  const recovered = buf.stats().targetDelayMs;
  assert.ok(
    recovered < burstTarget / 2,
    `target should relax after calm: burst ${burstTarget}, recovered ${recovered}`
  );
});

test('target delay is clamped at the configured maximum', () => {
  const buf = new JitterBuffer({ maxDelayMs: 120 });
  for (let i = 0; i < 60; i++) {
    const transit = i % 2 === 0 ? 30 : 400;
    buf.push({ seq: i, sentAtMs: i * 20, receivedAtMs: i * 20 + transit });
  }
  assert.ok(buf.stats().targetDelayMs <= 120);
});
