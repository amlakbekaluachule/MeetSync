import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agingReport,
  calendarDaysBetween,
  daysUntilDue,
  localTodayISO,
  openItemsByPerson,
  trackActionItems,
} from './ActionItemTracker';
import type { ActionItem } from './MeetingIntelligence';
import type { TrackedActionItem } from './ActionItemTracker';

function item(partial: Partial<ActionItem>): ActionItem {
  return {
    task: 'do the thing',
    owner: 'Alice',
    dueDate: null,
    duePhrase: null,
    speakerName: 'Alice',
    segmentStartMs: 0,
    pattern: 'self-commitment',
    ...partial,
  };
}

function tracked(partial: Partial<TrackedActionItem>): TrackedActionItem {
  return {
    ...item(partial),
    id: partial.id ?? 'ai-x',
    status: partial.status ?? 'open',
    createdDate: partial.createdDate ?? '2027-01-06',
  };
}

test('calendar day differences are exact across the US spring-forward', () => {
  // US DST 2026: clocks jump ahead on Sunday 2026-03-08.
  assert.equal(calendarDaysBetween('2026-03-07', '2026-03-09'), 2);
  assert.equal(calendarDaysBetween('2026-03-06', '2026-03-09'), 3);
  assert.equal(calendarDaysBetween('2026-03-09', '2026-03-09'), 0);
});

test('calendar day differences are exact across the US fall-back', () => {
  // US DST 2026: clocks fall back on Sunday 2026-11-01.
  assert.equal(calendarDaysBetween('2026-10-31', '2026-11-02'), 2);
  assert.equal(calendarDaysBetween('2026-10-30', '2026-11-02'), 3);
  assert.equal(calendarDaysBetween('2026-11-02', '2026-10-31'), -2);
});

test("localTodayISO resolves an instant to the viewer's calendar date around DST", () => {
  // 04:30 UTC on spring-forward day is still 23:30 EST the night before.
  assert.equal(
    localTodayISO(new Date('2026-03-08T04:30:00Z'), 'America/New_York'),
    '2026-03-07'
  );
  // 08:30 UTC is 04:30 EDT — the skipped hour is already behind us.
  assert.equal(
    localTodayISO(new Date('2026-03-08T08:30:00Z'), 'America/New_York'),
    '2026-03-08'
  );
  // 03:30 UTC on fall-back day is 23:30 EDT on Oct 31.
  assert.equal(
    localTodayISO(new Date('2026-11-01T03:30:00Z'), 'America/New_York'),
    '2026-10-31'
  );
  // 06:30 UTC is 01:30 EST on Nov 1 (the repeated hour, second pass).
  assert.equal(
    localTodayISO(new Date('2026-11-01T06:30:00Z'), 'America/New_York'),
    '2026-11-01'
  );
});

test('daysUntilDue counts calendar days, not 24-hour spans, across spring-forward', () => {
  // Saturday 2026-03-07, noon in New York. Due Monday 2026-03-09.
  // The instant gap to Monday midnight local is only ~35 hours, so a
  // millisecond-floor computation would say 1 day; the calendar says 2.
  const now = new Date('2026-03-07T17:00:00Z');
  assert.equal(daysUntilDue('2026-03-09', now, 'America/New_York'), 2);
  assert.equal(daysUntilDue('2026-03-07', now, 'America/New_York'), 0);
  assert.equal(daysUntilDue('2026-03-06', now, 'America/New_York'), -1);
  assert.equal(daysUntilDue(null, now, 'America/New_York'), null);
});

test('trackActionItems registers extracted items as open with the meeting date', () => {
  const trackedItems = trackActionItems(
    [item({ task: 'send the budget' }), item({ task: 'book the room' })],
    '2027-01-06'
  );
  assert.equal(trackedItems.length, 2);
  assert.equal(trackedItems[0].id, 'ai-1');
  assert.equal(trackedItems[1].id, 'ai-2');
  assert.ok(trackedItems.every((i) => i.status === 'open'));
  assert.ok(trackedItems.every((i) => i.createdDate === '2027-01-06'));
});

const TODAY = '2027-01-13'; // Wednesday
const FIXTURE: TrackedActionItem[] = [
  tracked({ id: 'a', task: 'late report', owner: 'Alice', dueDate: '2027-01-10', createdDate: '2027-01-06' }), // 3 days overdue, age 7
  tracked({ id: 'b', task: 'later report', owner: 'Bob', dueDate: '2027-01-08', createdDate: '2027-01-06' }), // 5 days overdue
  tracked({ id: 'c', task: 'today task', owner: 'Alice', dueDate: '2027-01-13', createdDate: '2027-01-11' }),
  tracked({ id: 'd', task: 'friday task', owner: 'Priya', dueDate: '2027-01-16', createdDate: '2027-01-12' }), // in 3 days
  tracked({ id: 'e', task: 'february task', owner: 'Priya', dueDate: '2027-02-02', createdDate: '2027-01-12' }), // in 20 days
  tracked({ id: 'f', task: 'someday task', owner: 'Bob', dueDate: null, createdDate: '2027-01-02' }), // age 11
  tracked({ id: 'g', task: 'finished late', owner: 'Alice', dueDate: '2027-01-09', status: 'done', createdDate: '2027-01-06' }),
];

test('agingReport buckets open items and ranks overdue by lateness', () => {
  const report = agingReport(FIXTURE, TODAY);
  assert.equal(report.openCount, 6);
  assert.equal(report.doneCount, 1);
  assert.deepEqual(report.overdue.map((i) => i.id), ['b', 'a']); // 5 days late before 3
  assert.equal(report.overdue[1].daysUntilDue, -3);
  assert.equal(report.overdue[1].ageDays, 7);
  assert.deepEqual(report.dueToday.map((i) => i.id), ['c']);
  assert.deepEqual(report.dueThisWeek.map((i) => i.id), ['d']);
  assert.deepEqual(report.later.map((i) => i.id), ['e']);
  assert.deepEqual(report.unscheduled.map((i) => i.id), ['f']);
  assert.equal(report.oldestOpenAgeDays, 11);
});

test('a completed item is never reported overdue, however late it finished', () => {
  const report = agingReport(FIXTURE, TODAY);
  assert.ok(!report.overdue.some((i) => i.id === 'g'));
});

test('an item due exactly on a DST-boundary Monday ages by calendar days', () => {
  // Created Friday 2026-03-06, due Monday 2026-03-09 (spring-forward
  // weekend), checked on the Monday: due today, age exactly 3 days.
  const report = agingReport(
    [tracked({ id: 'dst', dueDate: '2026-03-09', createdDate: '2026-03-06' })],
    '2026-03-09'
  );
  assert.deepEqual(report.dueToday.map((i) => i.id), ['dst']);
  assert.equal(report.dueToday[0].ageDays, 3);
  // Checked on Tuesday instead: exactly 1 day overdue, not 0 or 2.
  const tuesday = agingReport(
    [tracked({ id: 'dst', dueDate: '2026-03-09', createdDate: '2026-03-06' })],
    '2026-03-10'
  );
  assert.equal(tuesday.overdue[0].daysUntilDue, -1);
});

test('openItemsByPerson groups open items, worst offender first', () => {
  const people = openItemsByPerson(FIXTURE, TODAY);
  assert.deepEqual(people.map((p) => p.owner), ['Bob', 'Alice', 'Priya']);
  const bob = people[0];
  assert.equal(bob.openCount, 2);
  assert.equal(bob.overdueCount, 1);
  assert.equal(bob.items[0].id, 'b'); // his overdue item leads his list
  const alice = people[1];
  assert.equal(alice.openCount, 2); // the done item is excluded
  assert.ok(alice.items.every((i) => i.status === 'open'));
  const priya = people[2];
  assert.deepEqual(priya.items.map((i) => i.id), ['d', 'e']); // due-date order
});

test('nonexistent calendar dates are rejected instead of rolled over', () => {
  // Date.UTC(2027, 1, 31) is 2027-03-03: without round-trip validation
  // a "Feb 31" due date silently moved the deadline by days.
  assert.throws(() => calendarDaysBetween('2027-02-31', '2027-03-01'), /real YYYY-MM-DD/);
  assert.throws(() => calendarDaysBetween('2027-01-01', '2027-13-01'), /real YYYY-MM-DD/);
  assert.throws(() => calendarDaysBetween('2027-01-00', '2027-01-02'), /real YYYY-MM-DD/);
  assert.throws(() => calendarDaysBetween('2027-04-31', '2027-05-01'), /real YYYY-MM-DD/);
  // Leap day exists in 2028 but not in 2027.
  assert.equal(calendarDaysBetween('2028-02-29', '2028-03-01'), 1);
  assert.throws(() => calendarDaysBetween('2027-02-29', '2027-03-01'), /real YYYY-MM-DD/);
  // And the rejection propagates to the report builders.
  assert.throws(
    () => agingReport([tracked({ id: 'bad', dueDate: '2027-02-31' })], TODAY),
    /real YYYY-MM-DD/
  );
});
