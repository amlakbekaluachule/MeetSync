import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConflicts } from './ConflictResolver';
import type { ParticipantAvailability } from './AvailabilityEngine';

const NY: ParticipantAvailability = {
  id: 'ny',
  timeZone: 'America/New_York',
  workStart: '09:00',
  workEnd: '17:00',
};
const LONDON: ParticipantAvailability = {
  id: 'london',
  timeZone: 'Europe/London',
  workStart: '09:00',
  workEnd: '17:00',
};

test('a viable proposal comes back with no conflicts and no alternatives', () => {
  // Monday 2027-03-08 15:00 UTC = 10:00 New York (EST), 15:00 London.
  const res = resolveConflicts([NY, LONDON], '2027-03-08T15:00:00Z', 60);
  assert.equal(res.viable, true);
  assert.deepEqual(res.conflicts, []);
  assert.deepEqual(res.alternatives, []);
});

test('an early proposal names the blocked participant and offers the nearest repair', () => {
  // Monday 2027-03-08 13:30 UTC = 08:30 New York — before work.
  const res = resolveConflicts([NY, LONDON], '2027-03-08T13:30:00Z', 60);
  assert.equal(res.viable, false);
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].participantId, 'ny');
  assert.equal(res.conflicts[0].kind, 'outside-hours');
  assert.ok(res.alternatives.length > 0);
  // Winter overlap starts 14:00 UTC (09:00 EST): a +30 minute shift.
  assert.equal(res.alternatives[0].startTime, '2027-03-08T14:00:00.000Z');
  assert.equal(res.alternatives[0].shiftMinutes, 30);
});

test('US/EU DST mismatch week: the same UTC proposal flips from conflict to viable', () => {
  // 2027: the US springs forward on Mar 14, the EU not until Mar 28.
  // Week of Mar 8 (both on standard time): 13:30 UTC is 08:30 in NY.
  const before = resolveConflicts([NY, LONDON], '2027-03-08T13:30:00Z', 60);
  assert.equal(before.viable, false);
  // Week of Mar 15 (NY on EDT, London still GMT): 13:30 UTC is 09:30
  // in New York and 13:30 in London — viable, an hour of overlap
  // that does not exist in the weeks on either side.
  const during = resolveConflicts([NY, LONDON], '2027-03-15T13:30:00Z', 60);
  assert.equal(during.viable, true);
  // Week of Mar 29 (both on summer time): viable again but the
  // London local time for the same UTC instant has moved an hour.
  const after = resolveConflicts([NY, LONDON], '2027-03-29T12:30:00Z', 60);
  assert.equal(after.viable, false); // 08:30 EDT in New York
  assert.equal(after.alternatives[0].startTime, '2027-03-29T13:00:00.000Z');
  const londonLocal = after.alternatives[0].localTimes.find(
    (l) => l.participantId === 'london'
  );
  assert.match(londonLocal?.startLocal ?? '', /14:00/); // BST: UTC+1
});

test('autumn mismatch: London local time shifts while New York stays put', () => {
  // Week of Oct 25 2027: NY on EDT, London on BST. Week of Nov 1:
  // London back on GMT, NY still on EDT (US falls back Nov 7).
  const oct = resolveConflicts([NY, LONDON], '2027-10-25T12:30:00Z', 60);
  const nov = resolveConflicts([NY, LONDON], '2027-11-01T12:30:00Z', 60);
  assert.equal(oct.alternatives[0].startTime, '2027-10-25T13:00:00.000Z');
  assert.equal(nov.alternatives[0].startTime, '2027-11-01T13:00:00.000Z');
  const octLondon = oct.alternatives[0].localTimes.find((l) => l.participantId === 'london');
  const novLondon = nov.alternatives[0].localTimes.find((l) => l.participantId === 'london');
  assert.match(octLondon?.startLocal ?? '', /14:00/); // BST
  assert.match(novLondon?.startLocal ?? '', /13:00/); // GMT
});

test('a busy interval is diagnosed as busy and alternatives route around it', () => {
  const busyLondon: ParticipantAvailability = {
    ...LONDON,
    busy: [{ start: '2027-03-08T13:00:00Z', end: '2027-03-08T14:30:00Z' }],
  };
  const res = resolveConflicts([NY, busyLondon], '2027-03-08T14:00:00Z', 60);
  assert.equal(res.viable, false);
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].participantId, 'london');
  assert.equal(res.conflicts[0].kind, 'busy');
  assert.ok(res.alternatives.length > 0);
  // First slot that clears the busy block: 14:30 UTC.
  assert.equal(res.alternatives[0].startTime, '2027-03-08T14:30:00.000Z');
});

test('malformed working hours, malformed busy data and non-positive durations throw instead of silently passing', () => {
  // The resolver's old hand-copied "HH:MM" parser turned "banana"
  // into NaN, every comparison came back false, and a 03:00 proposal
  // was reported viable. The shared strict parser now throws.
  assert.throws(
    () => resolveConflicts([{ ...NY, workStart: 'banana' }], '2027-03-08T03:00:00Z', 60),
    /Invalid "HH:MM" time/
  );
  assert.throws(
    () =>
      resolveConflicts(
        [{ ...NY, busy: [{ start: 'junk', end: '2027-03-08T16:00:00Z' }] }],
        '2027-03-08T15:00:00Z',
        60
      ),
    /Invalid busy interval for ny/
  );
  // durationMinutes = 0 used to report any proposal viable.
  assert.throws(() => resolveConflicts([NY], '2027-03-08T15:00:00Z', 0), /Invalid durationMinutes/);
  assert.throws(() => resolveConflicts([NY], '2027-03-08T15:00:00Z', -30), /Invalid durationMinutes/);
});

const NIGHT: ParticipantAvailability = {
  id: 'night',
  timeZone: 'UTC',
  workStart: '22:00',
  workEnd: '06:00',
};

test('overnight participant: Saturday 02:00 is viable as the tail of Friday\u2019s window', () => {
  // 2027-03-13 is a Saturday; Friday Mar 12 is a working day, so the
  // window that opened Friday 22:00 is still running at Sat 02:00.
  const res = resolveConflicts([NIGHT], '2027-03-13T02:00:00Z', 60);
  assert.equal(res.viable, true);
  assert.deepEqual(res.conflicts, []);
});

test('overnight participant: a midday proposal is outside-hours, a Saturday-night proposal is a non-working day', () => {
  const midday = resolveConflicts([NIGHT], '2027-03-08T12:00:00Z', 60); // Monday noon UTC
  assert.equal(midday.viable, false);
  assert.equal(midday.conflicts[0].kind, 'outside-hours');
  // Saturday 23:00: no window starts on a Saturday.
  const satNight = resolveConflicts([NIGHT], '2027-03-13T23:00:00Z', 60);
  assert.equal(satNight.viable, false);
  assert.equal(satNight.conflicts[0].kind, 'non-working-day');
});

test('a Saturday proposal is a non-working-day conflict for everyone', () => {
  const res = resolveConflicts([NY, LONDON], '2027-03-13T15:00:00Z', 60);
  assert.equal(res.viable, false);
  assert.equal(res.conflicts.length, 2);
  assert.ok(res.conflicts.every((c) => c.kind === 'non-working-day'));
  assert.ok(res.alternatives.length > 0);
  // Alternatives land on a weekday.
  const day = new Date(res.alternatives[0].startTime).getUTCDay();
  assert.ok(day >= 1 && day <= 5);
});
