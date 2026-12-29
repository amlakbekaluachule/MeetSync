import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTalkTime } from './TalkTimeAnalytics';
import type { TranscriptSegment } from './TranscriptionService';

let seq = 0;
function seg(
  speakerName: string,
  startMs: number,
  endMs: number,
  text = 'speech'
): TranscriptSegment {
  return {
    id: `seg-${++seq}`,
    participantId: speakerName.toLowerCase(),
    speakerName,
    startMs,
    endMs,
    text,
    meanLatencyMs: 100,
  };
}

test('equal alternating turns give equal shares and a perfect balance score', () => {
  const segments: TranscriptSegment[] = [];
  const speakers = ['Alice', 'Bob', 'Priya'];
  let t = 0;
  for (let round = 0; round < 3; round++) {
    for (const name of speakers) {
      segments.push(seg(name, t, t + 10_000));
      t += 10_000;
    }
  }
  const report = analyzeTalkTime(segments);
  assert.equal(report.health.speakerCount, 3);
  assert.equal(report.health.totalTalkMs, 90_000);
  assert.equal(report.health.balanceScore, 100);
  assert.equal(report.health.verdict, 'balanced');
  assert.equal(report.health.totalInterruptions, 0);
  for (const s of report.speakers) {
    assert.equal(s.talkMs, 30_000);
    assert.equal(s.talkSharePct, 33.3);
    assert.equal(s.turns, 3);
  }
});

test('a turn starting mid-way through another speaker counts as an interruption', () => {
  const report = analyzeTalkTime([
    seg('Alice', 0, 10_000),
    seg('Bob', 8_000, 12_000), // cuts in 2s before Alice finishes
    seg('Carol', 13_000, 16_000), // clean turn, floor is free
  ]);
  assert.equal(report.health.totalInterruptions, 1);
  const bob = report.speakers.find((s) => s.speakerName === 'Bob')!;
  const alice = report.speakers.find((s) => s.speakerName === 'Alice')!;
  const carol = report.speakers.find((s) => s.speakerName === 'Carol')!;
  assert.equal(bob.interruptionsMade, 1);
  assert.equal(alice.interruptionsSuffered, 1);
  assert.equal(carol.interruptionsMade, 0);
  assert.equal(carol.interruptionsSuffered, 0);
});

test('overlap inside the grace window is cross-talk, not an interruption', () => {
  const report = analyzeTalkTime([
    seg('Alice', 0, 10_000),
    seg('Bob', 9_800, 14_000), // starts 200ms before Alice ends; grace is 250ms
  ]);
  assert.equal(report.health.totalInterruptions, 0);
});

test('an interruption chain charges each cut-in to the current floor-holder', () => {
  const report = analyzeTalkTime([
    seg('Alice', 0, 10_000),
    seg('Bob', 8_000, 12_000), // interrupts Alice
    seg('Carol', 11_000, 15_000), // interrupts Bob, who now holds the floor
  ]);
  assert.equal(report.health.totalInterruptions, 2);
  const byName = new Map(report.speakers.map((s) => [s.speakerName, s]));
  assert.equal(byName.get('Bob')!.interruptionsMade, 1);
  assert.equal(byName.get('Bob')!.interruptionsSuffered, 1);
  assert.equal(byName.get('Carol')!.interruptionsMade, 1);
  assert.equal(byName.get('Alice')!.interruptionsSuffered, 1);
});

test('overlapping turns from the same speaker never count as interruptions', () => {
  const report = analyzeTalkTime([
    seg('Alice', 0, 10_000),
    seg('Alice', 5_000, 7_000),
    seg('Bob', 10_500, 12_000),
  ]);
  assert.equal(report.health.totalInterruptions, 0);
});

test('a single long turn is flagged as a monologue and dominates the meeting', () => {
  const report = analyzeTalkTime([
    seg('Dave', 0, 150_000), // 2.5-minute single turn, default threshold 2 min
    seg('Erin', 150_000, 160_000),
    seg('Frank', 160_000, 170_000),
  ]);
  assert.deepEqual(report.health.monologueSpeakers, ['Dave']);
  const dave = report.speakers[0];
  assert.equal(dave.speakerName, 'Dave');
  assert.equal(dave.monologueTurns, 1);
  assert.equal(dave.longestTurnMs, 150_000);
  assert.equal(report.health.dominantSpeaker, 'Dave');
  assert.equal(report.health.dominantSharePct, 88.2);
  assert.equal(report.health.verdict, 'dominated');
});

test('the monologue threshold is configurable', () => {
  const segments = [seg('Dave', 0, 45_000), seg('Erin', 45_000, 60_000)];
  assert.deepEqual(analyzeTalkTime(segments).health.monologueSpeakers, []);
  assert.deepEqual(
    analyzeTalkTime(segments, { monologueMs: 30_000 }).health.monologueSpeakers,
    ['Dave']
  );
});

test('a 95/5 two-speaker split reads as dominated; 80/20 as uneven', () => {
  const dominated = analyzeTalkTime([
    seg('Alice', 0, 95_000),
    seg('Bob', 95_000, 100_000),
  ]);
  assert.equal(dominated.health.balanceScore, 28.6);
  assert.equal(dominated.health.verdict, 'dominated');

  const uneven = analyzeTalkTime([
    seg('Alice', 0, 80_000),
    seg('Bob', 80_000, 100_000),
  ]);
  assert.equal(uneven.health.balanceScore, 72.2);
  assert.equal(uneven.health.verdict, 'uneven');
});

test('shares are computed against total speaking time', () => {
  const report = analyzeTalkTime([
    seg('Alice', 0, 30_000),
    seg('Bob', 30_000, 40_000),
  ]);
  assert.equal(report.speakers[0].talkSharePct, 75);
  assert.equal(report.speakers[1].talkSharePct, 25);
});

test('an empty transcript is a no-speech report, not a crash', () => {
  const report = analyzeTalkTime([]);
  assert.equal(report.health.verdict, 'no-speech');
  assert.equal(report.health.balanceScore, 0);
  assert.equal(report.health.dominantSpeaker, null);
  assert.deepEqual(report.speakers, []);
});
