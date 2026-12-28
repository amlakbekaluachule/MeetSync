import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  draftFollowUpEmail,
  extractActionItems,
  extractDecisions,
  renderSummaryMarkdown,
  resolveDueDate,
  summarizeMeeting,
} from './MeetingIntelligence';
import type { TranscriptSegment } from './TranscriptionService';

// Wednesday 2027-01-06.
const MEETING_DATE = new Date('2027-01-06T15:00:00Z');
const PARTICIPANTS = ['Alice', 'Bob', 'Priya'];

let seq = 0;
function seg(speakerName: string, text: string, startMs = 0, endMs = 2000): TranscriptSegment {
  return {
    id: `seg-${++seq}`,
    participantId: speakerName.toLowerCase(),
    speakerName,
    startMs,
    endMs,
    text,
    meanLatencyMs: 200,
  };
}

const FIXTURE: TranscriptSegment[] = [
  seg('Alice', 'Welcome everyone, let us review the launch checklist', 0, 3000),
  seg('Alice', 'I will send the revised budget to finance by Friday', 3000, 6000),
  seg('Bob', 'We decided to launch the beta on March 3', 6000, 9000),
  seg('Priya', 'Priya will circulate the launch notes tomorrow morning', 9000, 12000),
  seg('Bob', 'Alice, can you verify the staging deployment?', 12000, 15000),
  seg('Alice', 'We need to update the onboarding docs before the launch', 15000, 19000),
  seg('Bob', 'The staging server was restarted twice this week', 19000, 22000),
  seg('Priya', 'Decision: the launch rehearsal moves to Monday', 22000, 25000),
];

test('extracts every action item in the fixture with owner and pattern', () => {
  const items = extractActionItems(FIXTURE, PARTICIPANTS, MEETING_DATE);
  assert.equal(items.length, 4);

  const budget = items.find((i) => i.task.includes('revised budget'));
  assert.ok(budget);
  assert.equal(budget.owner, 'Alice');
  assert.equal(budget.pattern, 'self-commitment');
  assert.equal(budget.dueDate, '2027-01-08'); // Friday after Wed Jan 6
  assert.ok(!budget.task.toLowerCase().includes('by friday'));

  const notes = items.find((i) => i.task.includes('circulate the launch notes'));
  assert.ok(notes);
  assert.equal(notes.owner, 'Priya');
  assert.equal(notes.pattern, 'named-commitment');

  const staging = items.find((i) => i.task.includes('verify the staging deployment'));
  assert.ok(staging);
  assert.equal(staging.owner, 'Alice');
  assert.equal(staging.pattern, 'directed-request');

  const docs = items.find((i) => i.task.includes('update the onboarding docs'));
  assert.ok(docs);
  assert.equal(docs.owner, 'Team');
  assert.equal(docs.pattern, 'collective-commitment');
});

test('plain status updates are not action items', () => {
  const items = extractActionItems(
    [seg('Bob', 'The staging server was restarted twice this week')],
    PARTICIPANTS,
    MEETING_DATE
  );
  assert.equal(items.length, 0);
});

test('named-commitment only fires for known participants', () => {
  const items = extractActionItems(
    [seg('Alice', 'Marketing will announce the product next week')],
    PARTICIPANTS,
    MEETING_DATE
  );
  assert.equal(items.length, 0);
});

test('extracts decisions from the fixture', () => {
  const decisions = extractDecisions(FIXTURE);
  assert.equal(decisions.length, 2);
  assert.match(decisions[0].text, /launch the beta on March 3/);
  assert.match(decisions[1].text, /launch rehearsal moves to Monday/);
});

test('resolveDueDate handles weekday, tomorrow, EOD and ISO forms', () => {
  assert.equal(resolveDueDate('send it by Friday', MEETING_DATE)?.dueDate, '2027-01-08');
  assert.equal(resolveDueDate('send it by Monday', MEETING_DATE)?.dueDate, '2027-01-11');
  assert.equal(resolveDueDate('send it by tomorrow', MEETING_DATE)?.dueDate, '2027-01-07');
  assert.equal(resolveDueDate('send it by EOD', MEETING_DATE)?.dueDate, '2027-01-06');
  assert.equal(resolveDueDate('send it by 2027-02-01', MEETING_DATE)?.dueDate, '2027-02-01');
  // A weekday that is today resolves to today.
  assert.equal(resolveDueDate('due by Wednesday', MEETING_DATE)?.dueDate, '2027-01-06');
  assert.equal(resolveDueDate('no date here', MEETING_DATE), null);
});

test('resolveDueDate handles next-weekday, end-of-week, in-N-days and bare due-weekday', () => {
  // Meeting is Wednesday 2027-01-06.
  // "by next Friday" is the Friday of next week, not 2027-01-08.
  assert.equal(resolveDueDate('send it by next Friday', MEETING_DATE)?.dueDate, '2027-01-15');
  assert.equal(resolveDueDate('send it by next Wednesday', MEETING_DATE)?.dueDate, '2027-01-13');
  // End of week = this week's Friday.
  assert.equal(resolveDueDate('send it by end of week', MEETING_DATE)?.dueDate, '2027-01-08');
  assert.equal(resolveDueDate('send it by end of the week', MEETING_DATE)?.dueDate, '2027-01-08');
  // Relative day counts.
  assert.equal(resolveDueDate('send it in 3 days', MEETING_DATE)?.dueDate, '2027-01-09');
  assert.equal(resolveDueDate('send it in 1 day', MEETING_DATE)?.dueDate, '2027-01-07');
  // "due Friday" without "by".
  assert.equal(resolveDueDate('the draft is due Friday', MEETING_DATE)?.dueDate, '2027-01-08');
});

test('new due phrases are stripped from the extracted task text', () => {
  const segments = [
    seg('Alice', 'I will send the compliance summary by next Friday', 0, 2000),
    seg('Bob', 'I will finish the migration in 3 days', 2000, 4000),
    seg('Priya', 'I will circulate the notes by end of week', 4000, 6000),
  ];
  const items = extractActionItems(segments, PARTICIPANTS, MEETING_DATE);
  assert.equal(items.length, 3);
  const byOwner = new Map(items.map((i) => [i.owner, i]));
  assert.equal(byOwner.get('Alice')?.dueDate, '2027-01-15');
  assert.match(byOwner.get('Alice')?.task ?? '', /compliance summary/);
  assert.ok(!(byOwner.get('Alice')?.task ?? '').toLowerCase().includes('next friday'));
  assert.equal(byOwner.get('Bob')?.dueDate, '2027-01-09');
  assert.ok(!(byOwner.get('Bob')?.task ?? '').toLowerCase().includes('in 3 days'));
  assert.equal(byOwner.get('Priya')?.dueDate, '2027-01-08');
  assert.ok(!(byOwner.get('Priya')?.task ?? '').toLowerCase().includes('end of week'));
});

test('summary aggregates participants, speaking share, topics', () => {
  const summary = summarizeMeeting('Launch sync', FIXTURE, MEETING_DATE);
  assert.deepEqual(summary.participants.sort(), ['Alice', 'Bob', 'Priya']);
  assert.equal(summary.durationMs, 25000);
  const shares = Object.fromEntries(summary.speakingShare.map((s) => [s.speakerName, s.pct]));
  assert.ok(Math.abs(shares['Alice'] - 40) < 0.2); // 10s of 25s
  const total = summary.speakingShare.reduce((a, s) => a + s.pct, 0);
  assert.ok(Math.abs(total - 100) < 0.5);
  assert.equal(summary.topTopics[0].term, 'launch');
  assert.equal(summary.decisions.length, 2);
  assert.equal(summary.actionItems.length, 4);
});

test('markdown summary lists decisions and action items with due dates', () => {
  const md = renderSummaryMarkdown(summarizeMeeting('Launch sync', FIXTURE, MEETING_DATE));
  assert.match(md, /# Launch sync/);
  assert.match(md, /launch the beta on March 3/);
  assert.match(md, /revised budget to finance — Alice \(due 2027-01-08\)/);
  assert.match(md, /deterministic pattern matching/);
});

test('follow-up email groups action items by owner', () => {
  const email = draftFollowUpEmail(
    summarizeMeeting('Launch sync', FIXTURE, MEETING_DATE),
    MEETING_DATE
  );
  assert.match(email.subject, /Follow-up: Launch sync/);
  assert.match(email.body, /Decisions:/);
  assert.match(email.body, /Action items:/);
  assert.match(email.body, /Alice:[\s\S]*revised budget to finance \(due 2027-01-08\)/);
  assert.match(email.body, /Priya:[\s\S]*circulate the launch notes/);
  assert.match(email.body, /please review before sending/);
});

test('empty transcript produces an honest empty summary and email', () => {
  const summary = summarizeMeeting('Empty meeting', [], MEETING_DATE);
  assert.equal(summary.segmentCount, 0);
  const email = draftFollowUpEmail(summary, MEETING_DATE);
  assert.match(email.body, /No decisions or action items were captured/);
});
