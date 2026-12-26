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

test('excludes slots overlapping busy intervals', () => {
  const busy = [{ start: '2026-12-28T09:00:00.000Z', end: '2026-12-28T17:00:00.000Z' }];
  const slots = findCommonSlots([{ busy, free: [] }], 30, mondayMorning);
  assert.ok(slots.every((s) => !s.startTime.startsWith('2026-12-28')));
});
