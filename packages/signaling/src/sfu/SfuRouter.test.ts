import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SfuRouter } from './SfuRouter';
import { DEFAULT_LAYERS, selectLayerForBudget, selectLayerWithHysteresis } from './Simulcast';

test('layer selection follows the budget ladder', () => {
  assert.equal(selectLayerForBudget(3_000_000).rid, 'f');
  assert.equal(selectLayerForBudget(1_000_000).rid, 'h'); // 850k usable < 1.5M
  assert.equal(selectLayerForBudget(600_000).rid, 'h'); // 510k usable >= 500k
  assert.equal(selectLayerForBudget(550_000).rid, 'q'); // 467k usable < 500k
  assert.equal(selectLayerForBudget(50_000).rid, 'q'); // floor: lowest layer
});

test('hysteresis blocks marginal upgrades but never delays downgrades', () => {
  const [q, h] = [DEFAULT_LAYERS[0], DEFAULT_LAYERS[1]];
  // Budget fits 'h' exactly-ish but not with the upgrade margin.
  assert.equal(selectLayerWithHysteresis(q, 590_000).rid, 'q');
  // Budget with clear headroom upgrades.
  assert.equal(selectLayerWithHysteresis(q, 900_000).rid, 'h');
  // Downgrade is immediate even at a budget that would block an upgrade.
  assert.equal(selectLayerWithHysteresis(h, 590_000).rid, 'h');
  assert.equal(selectLayerWithHysteresis(h, 200_000).rid, 'q');
});

function routerWithSubscriber(estimateBps: number): SfuRouter {
  const router = new SfuRouter();
  router.addPublisher('pub-1');
  router.addSubscriber('sub-1');
  router.setSubscriberEstimate('sub-1', estimateBps);
  router.refreshLayers();
  return router;
}

test('router forwards only the selected layer', () => {
  const router = routerWithSubscriber(3_000_000);
  assert.equal(router.stats('sub-1')?.activeLayers['pub-1'], 'f');
  const [onF] = router.ingestPacket({ publisherId: 'pub-1', rid: 'f', sizeBytes: 1200, sentAtMs: 0 });
  const [onQ] = router.ingestPacket({ publisherId: 'pub-1', rid: 'q', sizeBytes: 300, sentAtMs: 10 });
  assert.equal(onF.forwarded, true);
  assert.equal(onQ.forwarded, false);
  const stats = router.stats('sub-1');
  assert.equal(stats?.forwardedPackets, 1);
  assert.equal(stats?.forwardedBytes, 1200);
  assert.equal(stats?.droppedPackets, 1);
});

test('bandwidth drop switches the forwarded layer down', () => {
  const router = routerWithSubscriber(3_000_000);
  assert.equal(router.stats('sub-1')?.activeLayers['pub-1'], 'f');
  const switchesBefore = router.stats('sub-1')?.layerSwitches ?? 0;
  router.setSubscriberEstimate('sub-1', 200_000);
  router.refreshLayers();
  const stats = router.stats('sub-1');
  assert.equal(stats?.activeLayers['pub-1'], 'q');
  assert.equal(stats?.layerSwitches, switchesBefore + 1);
  const [decision] = router.ingestPacket({ publisherId: 'pub-1', rid: 'f', sizeBytes: 1200, sentAtMs: 0 });
  assert.equal(decision.forwarded, false);
});

test('bandwidth recovery switches back up only with margin', () => {
  const router = routerWithSubscriber(200_000);
  assert.equal(router.stats('sub-1')?.activeLayers['pub-1'], 'q');
  router.setSubscriberEstimate('sub-1', 590_000); // fits 'h', no margin
  router.refreshLayers();
  assert.equal(router.stats('sub-1')?.activeLayers['pub-1'], 'q');
  router.setSubscriberEstimate('sub-1', 900_000); // fits 'h' with margin
  router.refreshLayers();
  assert.equal(router.stats('sub-1')?.activeLayers['pub-1'], 'h');
});

test('active speaker gets budget priority over other publishers', () => {
  const router = new SfuRouter();
  router.addPublisher('speaker');
  router.addPublisher('quiet');
  router.addSubscriber('sub-1');
  router.setSubscriberEstimate('sub-1', 2_600_000);

  router.refreshLayers();
  let stats = router.stats('sub-1');
  assert.equal(stats?.activeLayers['speaker'], 'h'); // 1.3M each -> 'h'
  assert.equal(stats?.activeLayers['quiet'], 'h');

  router.setActiveSpeaker('speaker');
  router.refreshLayers();
  stats = router.stats('sub-1');
  assert.equal(stats?.activeLayers['speaker'], 'f'); // served first
  assert.equal(stats?.activeLayers['quiet'], 'q'); // remainder only
});

test('estimator-driven subscriber reacts to a synthetic congestion trace', () => {
  const router = new SfuRouter();
  router.addPublisher('pub-1');
  router.addSubscriber('sub-1');
  // Healthy downlink feedback for ~5 s: estimate climbs.
  for (let i = 0; i < 500; i++) {
    router.feedDownlinkPacket('sub-1', {
      sentAtMs: i * 10,
      receivedAtMs: i * 10 + 40,
      sizeBytes: 1200,
    });
  }
  router.refreshLayers();
  const healthy = router.stats('sub-1');
  assert.ok((healthy?.estimateBps ?? 0) > 900_000);

  // Congestion: arrival spacing stretches, estimate falls, layer drops.
  let recv = 500 * 10 + 40;
  for (let i = 500; i < 1100; i++) {
    recv += 10 + (i - 500) * 0.05;
    router.feedDownlinkPacket('sub-1', {
      sentAtMs: i * 10,
      receivedAtMs: recv,
      sizeBytes: 1200,
    });
  }
  router.refreshLayers();
  const congested = router.stats('sub-1');
  assert.ok((congested?.estimateBps ?? Infinity) < (healthy?.estimateBps ?? 0));
  assert.equal(congested?.activeLayers['pub-1'], 'q');
});

test('removing a publisher clears it from subscriber layers', () => {
  const router = routerWithSubscriber(3_000_000);
  router.removePublisher('pub-1');
  assert.deepEqual(router.stats('sub-1')?.activeLayers, {});
  const [decision] = router.ingestPacket({ publisherId: 'pub-1', rid: 'f', sizeBytes: 100, sentAtMs: 0 });
  assert.equal(decision.forwarded, false);
});
