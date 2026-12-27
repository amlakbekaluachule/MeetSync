/**
 * BandwidthEstimator — a delay-based congestion estimator in the
 * spirit of Google Congestion Control (GCC), implemented from scratch.
 *
 * This is a simplified, self-contained version of the algorithm family
 * WebRTC uses — not a port of libwebrtc. The structure follows the
 * published design (draft-ietf-rmcat-gcc):
 *
 *   1. Inter-arrival delay variation: for consecutive packets,
 *      d = (recv_i - recv_{i-1}) - (send_i - send_{i-1}). Positive d
 *      means packets are arriving further apart than they were sent:
 *      a queue is building somewhere on the path.
 *   2. Trendline filter: the cumulative delay variation is regressed
 *      (least squares) against arrival time over a sliding window.
 *      The slope is the queue growth rate.
 *   3. Overuse detector: slope beyond an adaptive threshold gamma
 *      signals overuse; below -gamma, underuse. gamma drifts toward
 *      the observed slope magnitude so a noisy path widens the dead
 *      zone instead of flapping.
 *   4. AIMD rate control: multiplicative increase while the path is
 *      under-used or normal, multiplicative decrease (x0.85) on
 *      overuse.
 *
 * It consumes the timing of packets the SFU *receives* from a
 * publisher (or, mirrored, that a subscriber receives) and produces
 * the bitrate estimate used for simulcast layer selection.
 */

export type LinkState = 'underuse' | 'normal' | 'overuse';

export interface PacketTiming {
  /** Sender-side timestamp, ms (any consistent clock). */
  sentAtMs: number;
  /** Receiver-side timestamp, ms (same clock family as sentAtMs deltas). */
  receivedAtMs: number;
  sizeBytes: number;
}

export interface EstimatorOptions {
  initialBps?: number;
  minBps?: number;
  maxBps?: number;
  /** Trendline window length in samples. */
  windowSize?: number;
  /** Control epoch: estimate updates at most once per this many ms of arrivals. */
  epochMs?: number;
}

interface TrendSample {
  arrivalMs: number;
  cumDelayMs: number;
}

const DEFAULTS = {
  initialBps: 300_000,
  minBps: 30_000,
  maxBps: 10_000_000,
  windowSize: 30,
  epochMs: 100,
};

export class BandwidthEstimator {
  private estimateBps: number;
  private readonly minBps: number;
  private readonly maxBps: number;
  private readonly windowSize: number;
  private readonly epochMs: number;

  private prevSentAtMs: number | null = null;
  private prevReceivedAtMs: number | null = null;
  private cumDelayMs = 0;
  private samples: TrendSample[] = [];
  private trendSlopeMsPerSec = 0;
  /** Adaptive overuse threshold, in ms of delay growth per second. */
  private gamma = 25;
  private state: LinkState = 'normal';
  private lastEpochAtMs: number | null = null;
  private bytesInEpoch = 0;
  private measuredBps = 0;
  private packetsSeen = 0;

  constructor(options: EstimatorOptions = {}) {
    this.estimateBps = options.initialBps ?? DEFAULTS.initialBps;
    this.minBps = options.minBps ?? DEFAULTS.minBps;
    this.maxBps = options.maxBps ?? DEFAULTS.maxBps;
    this.windowSize = options.windowSize ?? DEFAULTS.windowSize;
    this.epochMs = options.epochMs ?? DEFAULTS.epochMs;
  }

  addPacket(p: PacketTiming): void {
    this.packetsSeen++;
    this.bytesInEpoch += p.sizeBytes;

    if (this.prevSentAtMs !== null && this.prevReceivedAtMs !== null) {
      const sendDelta = p.sentAtMs - this.prevSentAtMs;
      const recvDelta = p.receivedAtMs - this.prevReceivedAtMs;
      // Ignore non-monotonic sender timestamps (reordered packets carry
      // no useful queue signal for this simple filter).
      if (sendDelta >= 0) {
        this.cumDelayMs += recvDelta - sendDelta;
        this.samples.push({ arrivalMs: p.receivedAtMs, cumDelayMs: this.cumDelayMs });
        if (this.samples.length > this.windowSize) this.samples.shift();
        this.updateTrend();
      }
    }
    this.prevSentAtMs = p.sentAtMs;
    this.prevReceivedAtMs = p.receivedAtMs;

    if (this.lastEpochAtMs === null) {
      this.lastEpochAtMs = p.receivedAtMs;
    } else if (p.receivedAtMs - this.lastEpochAtMs >= this.epochMs) {
      const elapsedSec = (p.receivedAtMs - this.lastEpochAtMs) / 1000;
      this.measuredBps = elapsedSec > 0 ? (this.bytesInEpoch * 8) / elapsedSec : 0;
      this.bytesInEpoch = 0;
      this.lastEpochAtMs = p.receivedAtMs;
      this.updateEstimate();
    }
  }

  /** Least-squares slope of cumulative delay variation vs arrival time. */
  private updateTrend(): void {
    const n = this.samples.length;
    if (n < 5) {
      this.trendSlopeMsPerSec = 0;
      this.state = 'normal';
      return;
    }
    const xs = this.samples.map((s) => s.arrivalMs / 1000);
    const ys = this.samples.map((s) => s.cumDelayMs);
    const meanX = xs.reduce((a, b) => a + b, 0) / n;
    const meanY = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY);
      den += (xs[i] - meanX) ** 2;
    }
    this.trendSlopeMsPerSec = den > 0 ? num / den : 0;

    const slope = this.trendSlopeMsPerSec;
    // Adapt the threshold toward the observed magnitude (fast when the
    // signal is far outside the dead zone, slow otherwise) so noise
    // widens the dead zone instead of causing oscillation.
    const dtSec = Math.max(
      0.01,
      (this.samples[n - 1].arrivalMs - this.samples[0].arrivalMs) / 1000 / n
    );
    if (Math.abs(slope) > this.gamma) {
      this.gamma += 0.01 * (Math.abs(slope) - this.gamma) * dtSec * 60;
    } else {
      this.gamma += 0.001 * (Math.abs(slope) - this.gamma) * dtSec * 60;
    }
    this.gamma = Math.min(200, Math.max(6, this.gamma));

    if (slope > this.gamma) this.state = 'overuse';
    else if (slope < -this.gamma) this.state = 'underuse';
    else this.state = 'normal';
  }

  private updateEstimate(): void {
    switch (this.state) {
      case 'overuse':
        this.estimateBps *= 0.85;
        break;
      case 'underuse':
        this.estimateBps *= 1.08;
        break;
      default:
        this.estimateBps *= 1.04;
    }
    // Never let the estimate run far ahead of what the path has
    // actually carried recently; that keeps a fresh estimator honest.
    if (this.measuredBps > 0) {
      this.estimateBps = Math.min(this.estimateBps, this.measuredBps * 2.5);
    }
    this.estimateBps = Math.min(
      this.maxBps,
      Math.max(this.minBps, this.estimateBps)
    );
  }

  getEstimateBps(): number {
    return Math.round(this.estimateBps);
  }

  getState(): LinkState {
    return this.state;
  }

  /** Current trendline slope in ms of extra delay per second. */
  getTrendSlopeMsPerSec(): number {
    return this.trendSlopeMsPerSec;
  }

  getMeasuredBps(): number {
    return Math.round(this.measuredBps);
  }

  getPacketCount(): number {
    return this.packetsSeen;
  }
}
