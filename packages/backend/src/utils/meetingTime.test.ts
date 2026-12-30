import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidMeetingTimeError,
  assertValidMeetingRange,
  parseMeetingRange,
} from './meetingTime';

const START = new Date('2027-03-01T15:00:00Z');
const END = new Date('2027-03-01T16:00:00Z');

test('a normal one-hour range passes and parses', () => {
  assert.doesNotThrow(() => assertValidMeetingRange(START, END));
  const { start, end } = parseMeetingRange(START.toISOString(), END.toISOString());
  assert.equal(start.getTime(), START.getTime());
  assert.equal(end.getTime(), END.getTime());
});

test('end at or before start is rejected', () => {
  assert.throws(() => assertValidMeetingRange(START, START), InvalidMeetingTimeError);
  assert.throws(
    () => assertValidMeetingRange(END, START),
    /endTime must be after startTime/
  );
});

test('unparseable dates are rejected, not stored as NaN', () => {
  assert.throws(() => parseMeetingRange('not-a-date', END.toISOString()), /startTime/);
  assert.throws(() => parseMeetingRange(START.toISOString(), ''), /endTime/);
  assert.throws(
    () => assertValidMeetingRange(new Date(Number.NaN), END),
    InvalidMeetingTimeError
  );
});

test('exactly 24 hours passes; 24 hours plus a minute is rejected', () => {
  const day = new Date(START.getTime() + 24 * 60 * 60 * 1000);
  assert.doesNotThrow(() => assertValidMeetingRange(START, day));
  assert.throws(
    () => assertValidMeetingRange(START, new Date(day.getTime() + 60_000)),
    /24 hours/
  );
});
