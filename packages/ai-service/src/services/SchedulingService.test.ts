import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCommonSlots } from './SchedulingService';

// Monday 2026-12-28 08:00 UTC
const mondayMorning = new Date('2026-12-28T08:00:00.000Z');

test('finds business-hour slots when everyone is free', () => {
  const slots = findCommonSlots([{ busy: [], free: [] }], 30, mondayMorning);
  assert.ok(slots.length > 0);
  for (const slot of slots) {
    const start = new Date(slot.startTime);
    assert.ok(start.getUTCHours() >= 9 && start.getUTCHours() < 17);
    assert.equal(new Date(slot.endTime).getTime() - start.getTime(), 30 * 60_000);
  }
});

test('throws on malformed busy intervals instead of silently treating them as free time', () => {
  assert.throws(
    () =>
      findCommonSlots(
        [{ busy: [{ start: 'junk', end: '2026-12-28T10:00:00.000Z' }], free: [] }],
        30,
        mondayMorning
      ),
    /Invalid busy interval for availabilities\[0\]/
  );
});

test('higher-scored slots later in the week are not cut off by the result cap', () => {
  const slots = findCommonSlots([{ busy: [], free: [] }], 30, mondayMorning);
  assert.equal(slots.length, 20);
  // Tuesday 2026-12-29 11:00 UTC scores 90 (mid-morning). With the
  // old scan-order cap the result filled up on Monday plus Tuesday
  // 09:00-10:30 before this slot was ever generated, and a 70-scored
  // Monday 16:30 slot took its place in the top 20.
  assert.ok(slots.some((s) => s.startTime === '2026-12-29T11:00:00.000Z'));
  assert.ok(slots.every((s) => s.score === 90));
});

test('excludes slots overlapping busy intervals', () => {
  const busy = [{ start: '2026-12-28T09:00:00.000Z', end: '2026-12-28T17:00:00.000Z' }];
  const slots = findCommonSlots([{ busy, free: [] }], 30, mondayMorning);
  assert.ok(slots.every((s) => !s.startTime.startsWith('2026-12-28')));
});
