/**
 * SfuRouter — SFU-lite selective forwarding simulation.
 *
 * A selective forwarding unit does not decode media: it receives every
 * simulcast layer from each publisher and, per subscriber, forwards
 * only the one layer that subscriber's downlink can sustain. This
 * class models that decision path faithfully — per-subscriber
 * bandwidth estimation (BandwidthEstimator), budget allocation across
 * publishers with active-speaker priority, layer selection with
 * hysteresis, and forward/drop accounting — without moving real RTP
 * packets. In the full deployment the same decisions drive the Janus
 * gateway's layer switching; here they are exercised deterministically
 * by tests over synthetic packet traces.
 */

import { BandwidthEstimator, type PacketTiming } from './BandwidthEstimator';
import {
  DEFAULT_LAYERS,
  LAYER_HEADROOM,
  selectLayerWithHysteresis,
  type SimulcastLayer,
} from './Simulcast';

/** Must match the upgrade margin used by selectLayerWithHysteresis. */
const UPGRADE_MARGIN = 1.25;

export interface MediaPacket {
  publisherId: string;
  rid: string;
  sizeBytes: number;
  sentAtMs: number;
}

export interface ForwardDecision {
  subscriberId: string;
  forwarded: boolean;
  layerRid: string;
}

export interface SubscriberStats {
  forwardedPackets: number;
  forwardedBytes: number;
  droppedPackets: number;
  layerSwitches: number;
  estimateBps: number;
  /** publisherId -> rid currently forwarded to this subscriber. */
  activeLayers: Record<string, string>;
}

interface Publisher {
  id: string;
  layers: SimulcastLayer[];
}

interface Subscriber {
  id: string;
  estimator: BandwidthEstimator;
  estimateOverrideBps: number | null;
  layers: Map<string, SimulcastLayer>; // publisherId -> current layer
  forwardedPackets: number;
  forwardedBytes: number;
  droppedPackets: number;
  layerSwitches: number;
}

export class SfuRouter {
  private publishers = new Map<string, Publisher>();
  private subscribers = new Map<string, Subscriber>();
  private activeSpeakerId: string | null = null;

  addPublisher(id: string, layers: SimulcastLayer[] = DEFAULT_LAYERS): void {
    this.publishers.set(id, { id, layers });
    for (const sub of this.subscribers.values()) {
      if (!sub.layers.has(id)) sub.layers.set(id, layers[0]);
    }
  }

  removePublisher(id: string): void {
    this.publishers.delete(id);
    for (const sub of this.subscribers.values()) sub.layers.delete(id);
  }

  addSubscriber(id: string): void {
    const sub: Subscriber = {
      id,
      estimator: new BandwidthEstimator(),
      estimateOverrideBps: null,
      layers: new Map(),
      forwardedPackets: 0,
      forwardedBytes: 0,
      droppedPackets: 0,
      layerSwitches: 0,
    };
    for (const pub of this.publishers.values()) {
      sub.layers.set(pub.id, pub.layers[0]);
    }
    this.subscribers.set(id, sub);
  }

  removeSubscriber(id: string): void {
    this.subscribers.delete(id);
  }

  setActiveSpeaker(publisherId: string | null): void {
    this.activeSpeakerId = publisherId;
  }

  /**
   * Feed one packet of the subscriber's downlink feedback trace (the
   * timings of packets as they arrived at the subscriber). This is
   * what drives the subscriber's bandwidth estimate in the simulation.
   */
  feedDownlinkPacket(subscriberId: string, timing: PacketTiming): void {
    this.subscribers.get(subscriberId)?.estimator.addPacket(timing);
  }

  /** Pin a subscriber's estimate (deterministic tests / admin tooling). */
  setSubscriberEstimate(subscriberId: string, bps: number | null): void {
    const sub = this.subscribers.get(subscriberId);
    if (sub) sub.estimateOverrideBps = bps;
  }

  private estimateFor(sub: Subscriber): number {
    return sub.estimateOverrideBps ?? sub.estimator.getEstimateBps();
  }

  /**
   * Split a subscriber's budget across publishers. The active speaker
   * is served first (up to its top layer); the remainder is shared
   * equally. Returns publisherId -> budget bps.
   */
  private allocate(sub: Subscriber): Map<string, number> {
    const budgets = new Map<string, number>();
    const total = this.estimateFor(sub);
    const pubs = [...this.publishers.values()];
    if (pubs.length === 0) return budgets;

    let remaining = total;
    const speaker = pubs.find((p) => p.id === this.activeSpeakerId);
    if (speaker) {
      const top = speaker.layers[speaker.layers.length - 1];
      // Fund the top layer including the selection headroom and the
      // hysteresis upgrade margin, otherwise a funded speaker could
      // never actually be upgraded to it.
      const grant = Math.min(
        (top.maxBitrateBps / LAYER_HEADROOM) * UPGRADE_MARGIN,
        remaining
      );
      budgets.set(speaker.id, grant);
      remaining -= grant;
    }
    const others = pubs.filter((p) => p.id !== this.activeSpeakerId);
    for (const pub of others) {
      budgets.set(pub.id, others.length > 0 ? remaining / others.length : 0);
    }
    return budgets;
  }

  /** Recompute every subscriber's layer for every publisher. */
  refreshLayers(): void {
    for (const sub of this.subscribers.values()) {
      const budgets = this.allocate(sub);
      for (const pub of this.publishers.values()) {
        const current = sub.layers.get(pub.id) ?? pub.layers[0];
        const next = selectLayerWithHysteresis(
          current,
          budgets.get(pub.id) ?? 0,
          pub.layers
        );
        if (next.rid !== current.rid) {
          sub.layers.set(pub.id, next);
          sub.layerSwitches++;
        }
      }
    }
  }

  /**
   * Route one packet published on layer `rid`. The packet is forwarded
   * to a subscriber only if that layer is the subscriber's currently
   * selected layer for the publisher.
   */
  ingestPacket(packet: MediaPacket): ForwardDecision[] {
    const decisions: ForwardDecision[] = [];
    for (const sub of this.subscribers.values()) {
      const selected = sub.layers.get(packet.publisherId);
      const forwarded = selected !== undefined && selected.rid === packet.rid;
      if (forwarded) {
        sub.forwardedPackets++;
        sub.forwardedBytes += packet.sizeBytes;
      } else {
        sub.droppedPackets++;
      }
      decisions.push({
        subscriberId: sub.id,
        forwarded,
        layerRid: selected?.rid ?? 'none',
      });
    }
    return decisions;
  }

  stats(subscriberId: string): SubscriberStats | null {
    const sub = this.subscribers.get(subscriberId);
    if (!sub) return null;
    const activeLayers: Record<string, string> = {};
    for (const [pubId, layer] of sub.layers) activeLayers[pubId] = layer.rid;
    return {
      forwardedPackets: sub.forwardedPackets,
      forwardedBytes: sub.forwardedBytes,
      droppedPackets: sub.droppedPackets,
      layerSwitches: sub.layerSwitches,
      estimateBps: this.estimateFor(sub),
      activeLayers,
    };
  }
}
