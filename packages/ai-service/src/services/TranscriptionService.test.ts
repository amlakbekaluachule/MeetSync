import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ScriptedCaptionSource,
  TranscriptAssembler,
  TranscriptStore,
  latencyStats,
  type CaptionChunk,
} from './TranscriptionService';

function chunk(overrides: Partial<CaptionChunk>): CaptionChunk {
  return {
    trackId: 'track-alice',
    startMs: 0,
    endMs: 1000,
    text: 'hello',
    isFinal: true,
    speechEndWallMs: 10_000,
    receivedAtMs: 10_300, // 300 ms caption latency
    ...overrides,
  };
}

function assembler(): TranscriptAssembler {
  const a = new TranscriptAssembler();
  a.bindTrack({ trackId: 'track-alice', participantId: 'alice', displayName: 'Alice' });
  a.bindTrack({ trackId: 'track-bob', participantId: 'bob', displayName: 'Bob' });
  return a;
}

test('interim chunks replace the pending hypothesis and never commit', () => {
  const a = assembler();
  a.push(chunk({ isFinal: false, text: 'the budget is' }));
  a.push(chunk({ isFinal: false, text: 'the budget is approved' }));
  assert.equal(a.interimText('track-alice'), 'the budget is approved');
  assert.equal(a.segments().length, 0);
  a.push(chunk({ isFinal: true, text: 'the budget is approved' }));
  assert.equal(a.interimText('track-alice'), '');
  assert.equal(a.segments().length, 1);
});

test('speaker labels come from track bindings, not the chunk', () => {
  const a = assembler();
  a.push(chunk({ trackId: 'track-bob', text: 'thanks Alice' }));
  const [seg] = a.segments();
  assert.equal(seg.participantId, 'bob');
  assert.equal(seg.speakerName, 'Bob');
});

test('unbound tracks fall back to an honest unknown-speaker label', () => {
  const a = new TranscriptAssembler();
  a.push(chunk({ trackId: 'mystery-track' }));
  assert.equal(a.segments()[0].speakerName, 'Unknown speaker');
});

test('out-of-order finals are sorted by meeting-timeline position', () => {
  const a = assembler();
  a.push(chunk({ startMs: 5000, endMs: 6000, text: 'second' }));
  a.push(chunk({ startMs: 0, endMs: 1000, text: 'first', trackId: 'track-bob' }));
  const segs = a.segments();
  assert.equal(segs.length, 2);
  assert.equal(segs[0].text, 'first');
  assert.equal(segs[1].text, 'second');
});

test('consecutive finals from one speaker within the merge gap combine', () => {
  const a = assembler();
  a.push(chunk({ startMs: 0, endMs: 1000, text: 'we need to' }));
  a.push(chunk({ startMs: 1800, endMs: 2600, text: 'ship it Friday' }));
  const segs = a.segments();
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'we need to ship it Friday');
  assert.equal(segs[0].endMs, 2600);
});

test('finals separated by a long pause stay separate utterances', () => {
  const a = assembler();
  a.push(chunk({ startMs: 0, endMs: 1000, text: 'one topic' }));
  a.push(chunk({ startMs: 9000, endMs: 10_000, text: 'another topic' }));
  assert.equal(a.segments().length, 2);
});

test('a different speaker breaks a merge even inside the gap', () => {
  const a = assembler();
  a.push(chunk({ startMs: 0, endMs: 1000, text: 'question?' }));
  a.push(chunk({ startMs: 1200, endMs: 2000, text: 'answer', trackId: 'track-bob' }));
  assert.equal(a.segments().length, 2);
});

test('caption latency stats track mean, p95 and max per stream', () => {
  const a = assembler();
  for (let i = 0; i < 20; i++) {
    a.push(
      chunk({
        startMs: i * 5000,
        endMs: i * 5000 + 1000,
        speechEndWallMs: 0,
        receivedAtMs: 100 + i * 10, // 100..290 ms
      })
    );
  }
  const stats = a.latency();
  assert.equal(stats.samples, 20);
  assert.equal(stats.maxMs, 290);
  assert.equal(stats.meanMs, 195);
  assert.ok(stats.p95Ms >= 280 && stats.p95Ms <= 290);
  assert.equal(a.latencyFor('bob').samples, 0);
});

test('latencyStats handles the empty stream', () => {
  assert.deepEqual(latencyStats([]), {
    samples: 0,
    meanMs: 0,
    p50Ms: 0,
    p95Ms: 0,
    maxMs: 0,
  });
});

function storeWithTranscript(): TranscriptStore {
  const a = assembler();
  const source = new ScriptedCaptionSource([
    chunk({ startMs: 0, endMs: 2000, text: 'the quarterly budget is approved' }),
    chunk({
      trackId: 'track-bob',
      startMs: 3000,
      endMs: 5000,
      text: 'I will draft the budget rollout plan',
    }),
    chunk({ startMs: 6000, endMs: 8000, text: 'budget sign-off happens Friday' }),
  ]);
  const store = new TranscriptStore();
  store.addMeeting('m-1', source.replay(a));
  return store;
}

test('store search finds segments containing all query terms', () => {
  const store = storeWithTranscript();
  const hits = store.search('budget');
  assert.equal(hits.length, 3);
  assert.match(hits[0].snippet, /\[budget\]/i);
  const both = store.search('budget rollout');
  assert.equal(both.length, 1);
  assert.equal(both[0].speakerName, 'Bob');
  assert.deepEqual(store.search('nonexistentterm'), []);
});

test('store search can be scoped to one meeting', () => {
  const store = storeWithTranscript();
  assert.equal(store.search('budget', 'm-1').length, 3);
  assert.equal(store.search('budget', 'other-meeting').length, 0);
});

test('speaking time is totalled per speaker', () => {
  const store = storeWithTranscript();
  const totals = store.speakingTime('m-1');
  assert.equal(totals.get('Alice'), 4000);
  assert.equal(totals.get('Bob'), 2000);
});

test('scripted source replays fixtures deterministically', () => {
  const run = () => {
    const a = assembler();
    return new ScriptedCaptionSource([
      chunk({ text: 'deterministic' }),
    ]).replay(a);
  };
  assert.deepEqual(run(), run());
});
