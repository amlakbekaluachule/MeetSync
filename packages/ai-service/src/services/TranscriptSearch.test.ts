import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptSearchIndex } from './TranscriptSearch';
import type { TranscriptSegment } from './TranscriptionService';

let seq = 0;
function seg(speakerName: string, text: string, startMs = 0): TranscriptSegment {
  return {
    id: `seg-${++seq}`,
    participantId: speakerName.toLowerCase(),
    speakerName,
    startMs,
    endMs: startMs + 2000,
    text,
    meanLatencyMs: 200,
  };
}

const CORPUS: TranscriptSegment[] = [
  seg('Alice', 'the budget review moved to next week', 0),
  seg('Bob', 'we should check the budget budget numbers before the budget freeze', 2000),
  seg('Priya', 'the deployment pipeline is green', 4000),
  seg(
    'Alice',
    'we talked about many things today including the picnic schedule the office move the hiring plan and briefly the budget came up near the end',
    6000
  ),
  seg('Bob', 'quarterly planning and roadmap discussion', 8000),
];

test('BM25 ranks the dense, substantive mention above the passing one', () => {
  const index = new TranscriptSearchIndex(CORPUS);
  const hits = index.search('budget');
  assert.equal(hits.length, 3);
  // Bob's segment mentions budget three times in a real sentence;
  // the long segment that mentions it once in passing ranks last
  // (term frequency + length normalisation).
  assert.equal(hits[0].segment.speakerName, 'Bob');
  assert.ok(hits[0].score > hits[1].score);
  assert.ok(hits[1].score > hits[2].score);
  assert.match(hits[2].segment.text, /picnic/);
});

test('multi-term queries reward segments matching more terms', () => {
  const index = new TranscriptSearchIndex(CORPUS);
  const hits = index.search('budget review');
  assert.equal(hits[0].segment.text, 'the budget review moved to next week');
  // Bob matches only "budget"; the two-term segment must outrank him.
  const bob = hits.find((h) => h.segment.speakerName === 'Bob');
  assert.ok(bob);
  assert.ok(hits[0].score > bob.score);
});

test('speaker filter restricts the corpus', () => {
  const index = new TranscriptSearchIndex(CORPUS);
  const hits = index.search('budget', { speakerName: 'Alice' });
  assert.equal(hits.length, 2);
  assert.ok(hits.every((h) => h.segment.speakerName === 'Alice'));
  assert.deepEqual(index.search('budget', { speakerName: 'Nobody' }), []);
});

test('rare terms outweigh common ones', () => {
  const index = new TranscriptSearchIndex(CORPUS);
  const deployment = index.search('deployment');
  assert.equal(deployment.length, 1);
  assert.equal(deployment[0].segment.speakerName, 'Priya');
  const budget = index.search('budget');
  // "deployment" appears in 1 of 5 segments, "budget" in 3: a single
  // rare-term hit scores above a single common-term passing mention.
  assert.ok(deployment[0].score > budget[budget.length - 1].score);
});

test('empty and no-match queries return nothing; limit is honoured', () => {
  const index = new TranscriptSearchIndex(CORPUS);
  assert.deepEqual(index.search(''), []);
  assert.deepEqual(index.search('nonexistent'), []);
  assert.equal(index.search('budget', { limit: 1 }).length, 1);
  assert.deepEqual(new TranscriptSearchIndex().search('budget'), []);
});

test('scores are deterministic across identical indexes', () => {
  const a = new TranscriptSearchIndex(CORPUS).search('budget review');
  const b = new TranscriptSearchIndex(CORPUS).search('budget review');
  assert.deepEqual(
    a.map((h) => [h.segment.id, h.score]),
    b.map((h) => [h.segment.id, h.score])
  );
});
