import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFreeIntervals, mergeBusyIntervals } from './CalendarService';

const RANGE = { start: '2027-01-01T08:00:00Z', end: '2027-01-01T13:00:00Z' };

test('mixed UTC offsets are ordered by instant, not by string', () => {
  // Regression: string sorting puts "12:00+03:00" (09:00Z) after
  // "10:00Z", and the old cursor walk then reported 09:00-10:00Z as
  // free even though the +03:00 event covers it.
  const { busy, free } = computeFreeIntervals(
    [
      { start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' },
      { start: '2027-01-01T12:00:00+03:00', end: '2027-01-01T13:00:00+03:00' },
    ],
    RANGE.start,
    RANGE.end
  );
  assert.deepEqual(busy, [
    { start: '2027-01-01T09:00:00.000Z', end: '2027-01-01T11:00:00.000Z' },
  ]);
  assert.deepEqual(free, [
    { start: '2027-01-01T08:00:00.000Z', end: '2027-01-01T09:00:00.000Z' },
    { start: '2027-01-01T11:00:00.000Z', end: '2027-01-01T13:00:00.000Z' },
  ]);
});

test('overlapping and adjacent busy intervals merge before free time is computed', () => {
  const merged = mergeBusyIntervals(
    [
      { start: '2027-01-01T09:30:00Z', end: '2027-01-01T10:30:00Z' },
      { start: '2027-01-01T09:00:00Z', end: '2027-01-01T10:00:00Z' },
      { start: '2027-01-01T10:30:00Z', end: '2027-01-01T11:00:00Z' },
    ],
    new Date(RANGE.start).getTime(),
    new Date(RANGE.end).getTime()
  );
  assert.deepEqual(merged, [
    { start: new Date('2027-01-01T09:00:00Z').getTime(), end: new Date('2027-01-01T11:00:00Z').getTime() },
  ]);
});

test('busy intervals are clipped to the requested range', () => {
  const { busy, free } = computeFreeIntervals(
    [
      { start: '2027-01-01T06:00:00Z', end: '2027-01-01T09:00:00Z' },
      { start: '2027-01-01T12:00:00Z', end: '2027-01-01T18:00:00Z' },
      { start: '2027-01-02T09:00:00Z', end: '2027-01-02T10:00:00Z' },
    ],
    RANGE.start,
    RANGE.end
  );
  assert.deepEqual(busy, [
    { start: '2027-01-01T08:00:00.000Z', end: '2027-01-01T09:00:00.000Z' },
    { start: '2027-01-01T12:00:00.000Z', end: '2027-01-01T13:00:00.000Z' },
  ]);
  assert.deepEqual(free, [
    { start: '2027-01-01T09:00:00.000Z', end: '2027-01-01T12:00:00.000Z' },
  ]);
});

test('no busy time means the whole range is free', () => {
  const { busy, free } = computeFreeIntervals([], RANGE.start, RANGE.end);
  assert.deepEqual(busy, []);
  assert.deepEqual(free, [
    { start: '2027-01-01T08:00:00.000Z', end: '2027-01-01T13:00:00.000Z' },
  ]);
});

test('fully busy range yields no free time', () => {
  const { free } = computeFreeIntervals(
    [{ start: '2027-01-01T07:00:00Z', end: '2027-01-01T14:00:00Z' }],
    RANGE.start,
    RANGE.end
  );
  assert.deepEqual(free, []);
});

test('malformed busy intervals and ranges throw instead of silently freeing time', () => {
  assert.throws(
    () => computeFreeIntervals([{ start: 'not-a-date', end: '2027-01-01T10:00:00Z' }], RANGE.start, RANGE.end),
    /Invalid busy interval/
  );
  assert.throws(
    () => computeFreeIntervals([{ start: '2027-01-01T10:00:00Z', end: '2027-01-01T09:00:00Z' }], RANGE.start, RANGE.end),
    /Invalid busy interval/
  );
  assert.throws(() => computeFreeIntervals([], 'junk', RANGE.end), /Invalid availability range/);
  assert.throws(() => computeFreeIntervals([], RANGE.end, RANGE.start), /ends before it starts/);
});
