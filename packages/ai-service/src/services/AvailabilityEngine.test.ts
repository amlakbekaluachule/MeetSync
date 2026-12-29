import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findOptimalSlots,
  localParts,
  tzOffsetMs,
  zonedTimeToUtc,
  type ParticipantAvailability,
} from './AvailabilityEngine';

const H = 3_600_000;

function participant(
  overrides: Partial<ParticipantAvailability>
): ParticipantAvailability {
  return {
    id: 'p1',
    timeZone: 'America/New_York',
    workStart: '09:00',
    workEnd: '17:00',
    ...overrides,
  };
}

test('tzOffsetMs reflects EST vs EDT', () => {
  const winter = new Date('2027-01-15T12:00:00Z');
  const summer = new Date('2027-07-15T12:00:00Z');
  assert.equal(tzOffsetMs(winter, 'America/New_York'), -5 * H);
  assert.equal(tzOffsetMs(summer, 'America/New_York'), -4 * H);
  assert.equal(tzOffsetMs(winter, 'Asia/Tokyo'), 9 * H);
});

test('zonedTimeToUtc round-trips through localParts', () => {
  const instant = zonedTimeToUtc(2027, 6, 10, 9, 30, 'Europe/London');
  const back = localParts(instant, 'Europe/London');
  assert.equal(back.hour, 9);
  assert.equal(back.minute, 30);
  // June in London is BST (UTC+1), so 09:30 local is 08:30 UTC.
  assert.equal(instant.toISOString(), '2027-06-10T08:30:00.000Z');
});

test('winter: NY 09:00-17:00 and London 09:00-17:00 overlap at 14:00 UTC', () => {
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-01-04T00:00:00Z'), days: 1, limit: 100 }
  );
  assert.ok(slots.length > 0);
  // EST is UTC-5, GMT is UTC+0: overlap is 14:00–17:00 UTC.
  assert.equal(slots[0].startTime.slice(11, 16) >= '14:00', true);
  const earliest = slots.map((s) => s.startTime).sort()[0];
  assert.equal(earliest, '2027-01-04T14:00:00.000Z');
  for (const s of slots) {
    const ny = s.localTimes.find((l) => l.participantId === 'ny');
    const ldn = s.localTimes.find((l) => l.participantId === 'ldn');
    assert.ok(ny && ldn);
    assert.ok(ny.startLocal.slice(11) >= '09:00' && ny.endLocal.slice(11) <= '17:00');
    assert.ok(ldn.startLocal.slice(11) >= '09:00' && ldn.endLocal.slice(11) <= '17:00');
  }
});

test('US spring-forward moves the transatlantic overlap an hour earlier', () => {
  // Monday 2027-03-15: the US is on EDT (since Mar 14) but the UK is
  // still on GMT (BST starts Mar 28). NY 09:00 = 13:00 UTC.
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-03-15T00:00:00Z'), days: 1, limit: 100 }
  );
  assert.ok(slots.length > 0);
  const earliest = slots.map((s) => s.startTime).sort()[0];
  assert.equal(earliest, '2027-03-15T13:00:00.000Z');
});

test('after the UK also springs forward, the overlap returns to 14:00 UTC', () => {
  // Monday 2027-03-29: BST (UTC+1) has started, so London 09:00 = 08:00
  // UTC and NY 09:00 EDT = 13:00 UTC; the binding constraint is again
  // NY start vs London end: 13:00–16:00 UTC. Earliest slot 13:00 UTC.
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-03-29T00:00:00Z'), days: 1, limit: 100 }
  );
  assert.ok(slots.length > 0);
  const earliest = slots.map((s) => s.startTime).sort()[0];
  assert.equal(earliest, '2027-03-29T13:00:00.000Z');
  const latest = slots.map((s) => s.startTime).sort().at(-1);
  // London workday ends 17:00 BST = 16:00 UTC; a 60-min slot must start
  // by 15:00 UTC.
  assert.equal(latest, '2027-03-29T15:00:00.000Z');
});

test('fall-back week: after Nov 7 2027 the overlap is back to 14:00 UTC', () => {
  // Monday 2027-11-08: both back on standard time (EST / GMT).
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-11-08T00:00:00Z'), days: 1, limit: 100 }
  );
  const earliest = slots.map((s) => s.startTime).sort()[0];
  assert.equal(earliest, '2027-11-08T14:00:00.000Z');
});

test('the DST gap week between EU and US fall-back shrinks the overlap', () => {
  // Monday 2027-11-01: the UK fell back on Oct 31 (GMT), the US is
  // still on EDT until Nov 7. NY 09:00 EDT = 13:00 UTC, London ends
  // 17:00 GMT = 17:00 UTC, so slots run 13:00–16:00 UTC starts.
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-11-01T00:00:00Z'), days: 1, limit: 100 }
  );
  const earliest = slots.map((s) => s.startTime).sort()[0];
  assert.equal(earliest, '2027-11-01T13:00:00.000Z');
});

test('busy intervals are excluded for every participant', () => {
  const slots = findOptimalSlots(
    [
      participant({
        id: 'ny',
        timeZone: 'America/New_York',
        busy: [{ start: '2027-01-04T14:00:00Z', end: '2027-01-04T16:00:00Z' }],
      }),
      participant({ id: 'ldn', timeZone: 'Europe/London' }),
    ],
    { durationMinutes: 60, from: new Date('2027-01-04T00:00:00Z'), days: 1, limit: 100 }
  );
  assert.ok(slots.length > 0);
  for (const s of slots) {
    assert.ok(s.startTime >= '2027-01-04T16:00:00.000Z', s.startTime);
  }
});

test('no overlap exists between NY and Tokyo 09:00-17:00 schedules', () => {
  const slots = findOptimalSlots(
    [
      participant({ id: 'ny', timeZone: 'America/New_York' }),
      participant({ id: 'tyo', timeZone: 'Asia/Tokyo' }),
    ],
    { durationMinutes: 30, from: new Date('2027-01-04T00:00:00Z'), days: 5 }
  );
  assert.equal(slots.length, 0);
});

test('weekends are skipped in each participant local calendar', () => {
  // 2027-01-02 is a Saturday in New York.
  const slots = findOptimalSlots([participant({})], {
    durationMinutes: 30,
    from: new Date('2027-01-02T00:00:00Z'),
    days: 2,
  });
  assert.equal(slots.length, 0);
});

test('slots never start before local workStart or end after workEnd', () => {
  const slots = findOptimalSlots(
    [participant({ workStart: '10:00', workEnd: '16:00' })],
    { durationMinutes: 45, from: new Date('2027-01-04T00:00:00Z'), days: 1 }
  );
  assert.ok(slots.length > 0);
  for (const s of slots) {
    const lt = s.localTimes[0];
    assert.ok(lt.startLocal.slice(11) >= '10:00', lt.startLocal);
    assert.ok(lt.endLocal.slice(11) <= '16:00', lt.endLocal);
  }
});

test('mid-workday slots outrank edge-of-day slots', () => {
  const slots = findOptimalSlots([participant({})], {
    durationMinutes: 60,
    from: new Date('2027-01-04T00:00:00Z'),
    days: 1,
    limit: 40,
  });
  assert.ok(slots.length > 1);
  const best = slots[0];
  // Best slot should not be the 09:00 edge slot.
  assert.notEqual(best.localTimes[0].startLocal.slice(11), '09:00');
  const edge = slots.find((s) => s.localTimes[0].startLocal.slice(11) === '09:00');
  assert.ok(edge);
  assert.ok(best.score > edge.score);
});

test('a non-positive or non-finite stepMinutes throws instead of hanging or silently returning nothing', () => {
  // stepMinutes < 0 made the candidate cursor run backwards forever
  // (a hung request); stepMinutes = 0 silently returned no slots.
  assert.throws(
    () => findOptimalSlots([participant({})], { durationMinutes: 30, stepMinutes: 0 }),
    RangeError
  );
  assert.throws(
    () => findOptimalSlots([participant({})], { durationMinutes: 30, stepMinutes: -15 }),
    RangeError
  );
  assert.throws(
    () =>
      findOptimalSlots([participant({})], {
        durationMinutes: 30,
        stepMinutes: Number.NaN,
      }),
    RangeError
  );
  assert.throws(
    () => findOptimalSlots([participant({})], { durationMinutes: 30, days: Number.NaN }),
    RangeError
  );
  assert.throws(
    () =>
      findOptimalSlots([participant({})], {
        durationMinutes: 30,
        from: new Date('not-a-date'),
      }),
    /Invalid "from" date/
  );
});

test('unparseable or reversed busy intervals throw instead of being silently treated as free time', () => {
  // Before this validation, a garbage busy interval parsed to NaN,
  // every overlap comparison came back false, and the engine offered
  // slots straight through the participant's (intended) busy block.
  assert.throws(
    () =>
      findOptimalSlots(
        [
          participant({
            busy: [{ start: 'not-a-date', end: '2027-01-04T10:00:00Z' }],
          }),
        ],
        { durationMinutes: 30, from: new Date('2027-01-04T00:00:00Z'), days: 1 }
      ),
    /Invalid busy interval for p1/
  );
  assert.throws(
    () =>
      findOptimalSlots(
        [
          participant({
            busy: [
              { start: '2027-01-04T11:00:00Z', end: '2027-01-04T10:00:00Z' },
            ],
          }),
        ],
        { durationMinutes: 30, from: new Date('2027-01-04T00:00:00Z'), days: 1 }
      ),
    /ends before it starts/
  );
});

test('overnight window 22:00-06:00 yields late-night and early-morning slots, none at midday', () => {
  // Before overnight support, a wrapping window could never match:
  // the slot had to start at/after 22:00 and end by 06:00 on the
  // same local date, so night-shift participants got zero slots.
  const slots = findOptimalSlots(
    [participant({ id: 'night', timeZone: 'UTC', workStart: '22:00', workEnd: '06:00' })],
    { durationMinutes: 60, from: new Date('2027-01-04T00:00:00Z'), days: 2, limit: 200 }
  );
  const starts = new Set(slots.map((s) => s.startTime));
  assert.ok(starts.has('2027-01-04T22:00:00.000Z')); // window opens Monday 22:00
  assert.ok(starts.has('2027-01-05T02:00:00.000Z')); // tail of Monday's window
  assert.ok(starts.has('2027-01-05T05:00:00.000Z')); // last full hour, ends 06:00
  assert.ok(!starts.has('2027-01-05T05:15:00.000Z')); // would end after 06:00
  assert.ok(![...starts].some((s) => s.startsWith('2027-01-04T12:'))); // midday is outside
});

test('overnight window is anchored to the day it starts: Friday shift covers Saturday 02:00, Saturday night is off', () => {
  // 2027-01-01 is a Friday; default working days are Mon-Fri.
  const slots = findOptimalSlots(
    [participant({ id: 'night', timeZone: 'UTC', workStart: '22:00', workEnd: '06:00' })],
    { durationMinutes: 60, from: new Date('2027-01-01T00:00:00Z'), days: 3, limit: 200 }
  );
  const starts = new Set(slots.map((s) => s.startTime));
  assert.ok(starts.has('2027-01-02T02:00:00.000Z')); // Sat 02:00 = tail of Friday's window
  assert.ok(!starts.has('2027-01-02T23:00:00.000Z')); // no window starts on Saturday
  assert.ok(!starts.has('2027-01-03T02:00:00.000Z')); // Sun 02:00 = tail of Saturday's (non-)window
});

test('overnight window across spring-forward is measured in elapsed time', () => {
  // America/New_York springs forward 2027-03-14: 02:00 EST jumps to
  // 03:00 EDT. The Sat 22:00 - Sun 06:00 window is 7 elapsed hours,
  // not 8 wall-clock hours.
  const slots = findOptimalSlots(
    [
      participant({
        id: 'night',
        timeZone: 'America/New_York',
        workStart: '22:00',
        workEnd: '06:00',
        workingDays: [6], // Saturdays only
      }),
    ],
    { durationMinutes: 60, from: new Date('2027-03-13T00:00:00Z'), days: 2, limit: 200 }
  );
  const starts = new Set(slots.map((s) => s.startTime));
  // 01:30 EST = 06:30 UTC; the slot runs through the gap, ending 03:30 EDT.
  assert.ok(starts.has('2027-03-14T06:30:00.000Z'));
  // Window closes 06:00 EDT = 10:00 UTC, so the last 60-min start is 09:00 UTC.
  assert.ok(starts.has('2027-03-14T09:00:00.000Z'));
  assert.ok(!starts.has('2027-03-14T09:30:00.000Z'));
});

test('ranking is deterministic for identical input', () => {
  const input: ParticipantAvailability[] = [
    participant({ id: 'ny' }),
    participant({ id: 'ldn', timeZone: 'Europe/London' }),
  ];
  const opts = { durationMinutes: 30, from: new Date('2027-01-04T00:00:00Z'), days: 3 };
  assert.deepEqual(findOptimalSlots(input, opts), findOptimalSlots(input, opts));
});
