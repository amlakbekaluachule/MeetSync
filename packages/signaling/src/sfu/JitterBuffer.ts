/**
 * JitterBuffer — adaptive playout buffering for the SFU media path.
 *
 * Network jitter means packets sent at a steady cadence arrive
 * bunched and gapped. Playing each packet out on arrival reproduces
 * that jitter as broken audio/video; buffering everything for a
 * fixed long delay wastes latency on calm paths. A jitter buffer
 * delays playout by an amount that *tracks the observed jitter*:
 *
 *   - Transit time (receivedAt - sentAt) is measured per packet.
 *   - The RFC 3550 interarrival jitter estimator smooths the
 *     absolute transit variation: J = J + (|D| - J) / 16.
 *   - The target playout delay is min + safetyFactor * J, clamped to
 *     [minDelayMs, maxDelayMs]: it grows within a few packets of a
 *     jitter burst starting, and relaxes back down when the path
 *     calms, so steady-state latency stays low.
 *   - Playout times are anchored on the first packet: packet k is
 *     due at anchorReceived + targetDelay + (sentAt_k - anchorSent),
 *     using the target delay in force when the packet arrived (a
 *     scheduled playout never moves afterwards).
 *   - A packet that arrives after its own playout time is useless —
 *     the decoder has already concealed the gap — so it is dropped
 *     and counted as late rather than queued.
 *
 * The buffer is a model of the decision path (like SfuRouter): it
 * schedules and accounts, deterministically, over synthetic traces.
 */

export interface JitterPacket {
  seq: number;
  sentAtMs: number;
  receivedAtMs: number;
}

export interface PlayoutDecision {
  seq: number;
  /** Absolute receiver-clock time the packet is due to play out. */
  playoutAtMs: number;
  /** True when the packet arrived after its playout time and was dropped. */
  late: boolean;
}

export interface JitterBufferOptions {
  minDelayMs?: number;
  maxDelayMs?: number;
  initialDelayMs?: number;
  /** Playout headroom per unit of estimated jitter. */
  safetyFactor?: number;
}

export interface JitterBufferStats {
  pushed: number;
  released: number;
  lateDropped: number;
  jitterMs: number;
  targetDelayMs: number;
}

const DEFAULTS = {
  minDelayMs: 20,
  maxDelayMs: 300,
  initialDelayMs: 60,
  safetyFactor: 4,
};

export class JitterBuffer {
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly safetyFactor: number;
  private targetDelayMs: number;

  private anchorSentAtMs: number | null = null;
  private anchorReceivedAtMs: number | null = null;
  private prevTransitMs: number | null = null;
  private jitterMs = 0;

  private pending = new Map<number, number>(); // seq -> playoutAtMs
  private pushedCount = 0;
  private releasedCount = 0;
  private lateDroppedCount = 0;

  constructor(options: JitterBufferOptions = {}) {
    this.minDelayMs = options.minDelayMs ?? DEFAULTS.minDelayMs;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
    this.safetyFactor = options.safetyFactor ?? DEFAULTS.safetyFactor;
    this.targetDelayMs = options.initialDelayMs ?? DEFAULTS.initialDelayMs;
  }

  /**
   * Offer one arriving packet. Returns its playout schedule, or a
   * late decision (and a drop) when it arrived too late to use.
   */
  push(packet: JitterPacket): PlayoutDecision {
    this.pushedCount++;
    if (this.anchorSentAtMs === null || this.anchorReceivedAtMs === null) {
      this.anchorSentAtMs = packet.sentAtMs;
      this.anchorReceivedAtMs = packet.receivedAtMs;
    }
    this.updateJitter(packet);

    const playoutAtMs =
      this.anchorReceivedAtMs +
      this.targetDelayMs +
      (packet.sentAtMs - this.anchorSentAtMs);
    if (packet.receivedAtMs > playoutAtMs) {
      this.lateDroppedCount++;
      return { seq: packet.seq, playoutAtMs, late: true };
    }
    this.pending.set(packet.seq, playoutAtMs);
    return { seq: packet.seq, playoutAtMs, late: false };
  }

  /**
   * Release every packet due by `nowMs`, in sequence order. Released
   * packets leave the buffer; late-dropped packets never appear here.
   */
  releaseDue(nowMs: number): number[] {
    const due: number[] = [];
    for (const [seq, playoutAt] of this.pending) {
      if (playoutAt <= nowMs) due.push(seq);
    }
    due.sort((a, b) => a - b);
    for (const seq of due) this.pending.delete(seq);
    this.releasedCount += due.length;
    return due;
  }

  /** Packets currently held, waiting for their playout time. */
  depth(): number {
    return this.pending.size;
  }

  stats(): JitterBufferStats {
    return {
      pushed: this.pushedCount,
      released: this.releasedCount,
      lateDropped: this.lateDroppedCount,
      jitterMs: Math.round(this.jitterMs * 100) / 100,
      targetDelayMs: Math.round(this.targetDelayMs * 100) / 100,
    };
  }

  private updateJitter(packet: JitterPacket): void {
    const transitMs = packet.receivedAtMs - packet.sentAtMs;
    if (this.prevTransitMs !== null) {
      const d = Math.abs(transitMs - this.prevTransitMs);
      this.jitterMs += (d - this.jitterMs) / 16;
      const wanted = this.minDelayMs + this.safetyFactor * this.jitterMs;
      this.targetDelayMs = Math.min(
        this.maxDelayMs,
        Math.max(this.minDelayMs, wanted)
      );
    }
    this.prevTransitMs = transitMs;
  }
}
