import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RATE_CARD_CENTS,
  estimateMeetingCost,
  estimateSeriesCost,
  formatUSD,
} from './MeetingCost';

test('a one-hour meeting costs exactly the sum of the hourly rates', () => {
  const est = estimateMeetingCost(
    [
      { name: 'Erin', role: 'Engineer' }, // $125/h
      { name: 'Marta', role: 'Manager' }, // $150/h
    ],
    60
  );
  assert.equal(est.totalCents, 27_500);
  assert.equal(formatUSD(est.totalCents), '$275.00');
  assert.deepEqual(
    est.lines.map((l) => l.costCents),
    [12_500, 15_000]
  );
});

test('a half-hour meeting halves each line exactly', () => {
  const est = estimateMeetingCost(
    [
      { name: 'Erin', role: 'Engineer' },
      { name: 'Marta', role: 'Manager' },
    ],
    30
  );
  assert.deepEqual(
    est.lines.map((l) => l.costCents),
    [6_250, 7_500]
  );
  assert.equal(est.totalCents, 13_750);
});

test('per-person costs round to the nearest cent and the total is their sum', () => {
  // Intern at $40/h for 7 minutes: 4000 * 7 / 60 = 466.66... -> 467.
  const intern = estimateMeetingCost([{ name: 'Ivy', role: 'Intern' }], 7);
  assert.equal(intern.lines[0].costCents, 467);
  // Engineer at $125/h for 10 minutes: 12500 * 10 / 60 = 2083.33 -> 2083.
  const engineer = estimateMeetingCost([{ name: 'Erin', role: 'Engineer' }], 10);
  assert.equal(engineer.lines[0].costCents, 2_083);
  // Combined: the total is the sum of rounded lines, so the
  // breakdown always reconciles with the headline number.
  const both = estimateMeetingCost(
    [
      { name: 'Ivy', role: 'Intern' },
      { name: 'Erin', role: 'Engineer' },
    ],
    10
  );
  assert.equal(both.totalCents, both.lines[0].costCents + both.lines[1].costCents);
});

test('a recurring series multiplies the per-meeting cost by occurrences', () => {
  const series = estimateSeriesCost(
    [
      { name: 'Erin', role: 'Engineer' },
      { name: 'Marta', role: 'Manager' },
    ],
    30,
    12 // weekly for a quarter
  );
  assert.equal(series.totalCents, 13_750);
  assert.equal(series.seriesTotalCents, 165_000);
  assert.equal(formatUSD(series.seriesTotalCents), '$1,650.00');
  assert.deepEqual(
    series.seriesLines.map((l) => l.costCents),
    [75_000, 90_000]
  );
});

test('a caller-supplied rate card replaces the defaults', () => {
  const est = estimateMeetingCost(
    [{ name: 'Sam', role: 'Fellow' }],
    60,
    { Fellow: 6_000 }
  );
  assert.equal(est.totalCents, 6_000);
});

test('an unknown role is an error, never a silent zero', () => {
  assert.throws(
    () => estimateMeetingCost([{ name: 'Pat', role: 'Wizard' }], 30),
    /No rate configured for role "Wizard"/
  );
});

test('invalid durations and occurrence counts are rejected', () => {
  assert.throws(() => estimateMeetingCost([], 0), /durationMin must be positive/);
  assert.throws(() => estimateSeriesCost([], 30, 0), /positive integer/);
  assert.throws(() => estimateSeriesCost([], 30, 2.5), /positive integer/);
});

test('an empty meeting costs exactly zero', () => {
  const est = estimateMeetingCost([], 45);
  assert.equal(est.totalCents, 0);
  assert.deepEqual(est.lines, []);
});

test('formatUSD renders cents with grouping and two decimals', () => {
  assert.equal(formatUSD(0), '$0.00');
  assert.equal(formatUSD(5), '$0.05');
  assert.equal(formatUSD(467), '$4.67');
  assert.equal(formatUSD(123_456), '$1,234.56');
  assert.equal(formatUSD(1_000_000), '$10,000.00');
  assert.equal(DEFAULT_RATE_CARD_CENTS.Executive, 30_000);
});
