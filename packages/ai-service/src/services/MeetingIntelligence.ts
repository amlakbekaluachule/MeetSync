/**
 * MeetingIntelligence — action-item / decision extraction, summaries,
 * and follow-up drafts from structured transcript segments.
 *
 * Method, stated plainly: this is deterministic rule-based parsing,
 * not an LLM and not machine learning. A curated set of explicit
 * speech patterns ("I will …", "… will … by Friday", "we decided …")
 * is matched against each transcript segment. That makes the output
 * fully reproducible and testable against fixtures — at the cost of
 * recall: commitments phrased outside the pattern set are missed, and
 * the summary says so. When an OpenAI key is configured the service
 * layer may offer an LLM pass as well, but this module's results never
 * depend on it.
 */

import type { TranscriptSegment } from './TranscriptionService';

export interface ActionItem {
  task: string;
  /** Participant name, or "Team" when the commitment is collective. */
  owner: string;
  /** Resolved ISO date (YYYY-MM-DD) when a due phrase was found. */
  dueDate: string | null;
  /** The raw due phrase as spoken, e.g. "by Friday". */
  duePhrase: string | null;
  speakerName: string;
  segmentStartMs: number;
  /** Which pattern fired — kept for auditability of the extraction. */
  pattern: string;
}

export interface Decision {
  text: string;
  speakerName: string;
  segmentStartMs: number;
}

export interface MeetingSummary {
  title: string;
  durationMs: number;
  participants: string[];
  speakingShare: Array<{ speakerName: string; ms: number; pct: number }>;
  topTopics: Array<{ term: string; count: number }>;
  decisions: Decision[];
  actionItems: ActionItem[];
  segmentCount: number;
}

const STOPWORDS = new Set(
  (
    'the a an and or but if then else for to of in on at by with from as is are was were be been ' +
    'it its this that these those i you he she we they them his her our your their my me him us ' +
    'will would can could should shall may might do does did have has had not no yes so just ' +
    'about into over under again further once here there when where who whom what which how all ' +
    'any both each few more most other some such only own same than too very s t don shouldve ' +
    'now ll re ve d m o ain aren couldn didn doesn hadn hasn haven isn wasn weren won wouldn'
  ).split(' ')
);

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? full;
}

function cleanTask(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[\s,;]+$/, '')
    .trim();
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface DueDate {
  dueDate: string;
  duePhrase: string;
}

/**
 * Resolve a spoken due phrase against the meeting date. Supports
 * "by Friday" (the upcoming Friday; the meeting day itself counts),
 * "by tomorrow", "by EOD" / "end of day" (the meeting date), and
 * explicit ISO dates.
 */
export function resolveDueDate(text: string, meetingDate: Date): DueDate | null {
  const lower = text.toLowerCase();
  const iso = /\bby\s+(\d{4}-\d{2}-\d{2})\b/.exec(lower);
  if (iso) return { dueDate: iso[1], duePhrase: iso[0] };

  const base = new Date(
    Date.UTC(meetingDate.getUTCFullYear(), meetingDate.getUTCMonth(), meetingDate.getUTCDate())
  );
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  if (/\bby\s+(eod|end of day|tonight)\b/.test(lower)) {
    return { dueDate: fmt(base), duePhrase: 'by EOD' };
  }
  if (/\bby\s+tomorrow\b/.test(lower)) {
    const d = new Date(base.getTime() + 86_400_000);
    return { dueDate: fmt(d), duePhrase: 'by tomorrow' };
  }
  // "by next Friday" means the Friday of next week, not the one
  // three days away — the plain-weekday rule below would be a week
  // early, so this form is checked first.
  const nextWeekdayMatch =
    /\bby\s+next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(lower);
  if (nextWeekdayMatch) {
    const target = WEEKDAYS[nextWeekdayMatch[1]];
    const delta = ((target - base.getUTCDay() + 7) % 7) + 7;
    const d = new Date(base.getTime() + delta * 86_400_000);
    return { dueDate: fmt(d), duePhrase: nextWeekdayMatch[0] };
  }
  const weekdayMatch = /\bby\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(
    lower
  );
  if (weekdayMatch) {
    const target = WEEKDAYS[weekdayMatch[1]];
    const delta = (target - base.getUTCDay() + 7) % 7;
    const d = new Date(base.getTime() + delta * 86_400_000);
    return { dueDate: fmt(d), duePhrase: weekdayMatch[0] };
  }
  const dueWeekdayMatch =
    /\bdue\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(lower);
  if (dueWeekdayMatch) {
    const target = WEEKDAYS[dueWeekdayMatch[1]];
    const delta = (target - base.getUTCDay() + 7) % 7;
    const d = new Date(base.getTime() + delta * 86_400_000);
    return { dueDate: fmt(d), duePhrase: dueWeekdayMatch[0] };
  }
  const endOfWeekMatch = /\bby\s+end of (the\s+)?week\b/.exec(lower);
  if (endOfWeekMatch) {
    // Friday of the meeting's week (the coming Friday, if the
    // meeting itself is at the weekend).
    const delta = (5 - base.getUTCDay() + 7) % 7;
    const d = new Date(base.getTime() + delta * 86_400_000);
    return { dueDate: fmt(d), duePhrase: endOfWeekMatch[0] };
  }
  const inDaysMatch = /\bin\s+(\d{1,3})\s+days?\b/.exec(lower);
  if (inDaysMatch) {
    const d = new Date(base.getTime() + Number(inDaysMatch[1]) * 86_400_000);
    return { dueDate: fmt(d), duePhrase: inDaysMatch[0] };
  }
  return null;
}

interface PatternRule {
  name: string;
  regex: RegExp;
  /** Build (task, owner) from the match; owner null means "speaker". */
  extract: (
    m: RegExpExecArray,
    speakerName: string,
    participants: string[]
  ) => { task: string; owner: string } | null;
}

const ACTION_PATTERNS: PatternRule[] = [
  {
    name: 'explicit-marker',
    regex: /\b(?:todo|action item)\s*[:\-]\s*(.+)$/i,
    extract: (m) => ({ task: cleanTask(m[1]), owner: 'Team' }),
  },
  {
    name: 'self-commitment',
    regex: /\bI(?:'ll| will)\s+(.+)$/i,
    extract: (m, speaker) => ({ task: cleanTask(m[1]), owner: speaker }),
  },
  {
    name: 'named-commitment',
    // "Priya will circulate the notes …" — only fires when the name is
    // a known participant, so stray capitalised words don't invent owners.
    regex: /\b([A-Z][a-z]+)\s+will\s+(.+)$/,
    extract: (m, _speaker, participants) => {
      const owner = participants.find((p) => firstName(p) === m[1]);
      if (!owner) return null;
      return { task: cleanTask(m[2]), owner };
    },
  },
  {
    name: 'directed-request',
    regex: /\b([A-Z][a-z]+),?\s+(?:can|could) you\s+(.+?)[?.]?$/,
    extract: (m, _speaker, participants) => {
      const owner = participants.find((p) => firstName(p) === m[1]);
      if (!owner) return null;
      return { task: cleanTask(m[2]), owner };
    },
  },
  {
    name: 'collective-commitment',
    regex: /\bwe\s+(?:need to|should|have to|must)\s+(.+)$/i,
    extract: (m) => ({ task: cleanTask(m[1]), owner: 'Team' }),
  },
];

const DECISION_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'we-decided', regex: /\bwe decided\s+(?:to\s+|that\s+)?(.+)$/i },
  { name: 'decision-marker', regex: /\bdecision\s*[:\-]\s*(.+)$/i },
  { name: 'agreed', regex: /\bwe agreed\s+(?:to\s+|that\s+)?(.+)$/i },
  { name: 'going-with', regex: /\bwe(?:'ll| will) go with\s+(.+)$/i },
];

function stripDuePhrase(task: string, due: DueDate | null): string {
  if (!due) return task;
  return cleanTask(task.replace(new RegExp(`\\s*${due.duePhrase}\\b`, 'i'), ''));
}

export function extractActionItems(
  segments: TranscriptSegment[],
  participants: string[],
  meetingDate: Date
): ActionItem[] {
  const items: ActionItem[] = [];
  for (const seg of segments) {
    for (const rule of ACTION_PATTERNS) {
      const m = rule.regex.exec(seg.text);
      if (!m) continue;
      const built = rule.extract(m, seg.speakerName, participants);
      if (!built || built.task.length < 3) continue;
      const due = resolveDueDate(seg.text, meetingDate);
      items.push({
        task: stripDuePhrase(built.task, due),
        owner: built.owner,
        dueDate: due?.dueDate ?? null,
        duePhrase: due?.duePhrase ?? null,
        speakerName: seg.speakerName,
        segmentStartMs: seg.startMs,
        pattern: rule.name,
      });
      break; // one action item per segment keeps fixtures auditable
    }
  }
  return items;
}

export function extractDecisions(segments: TranscriptSegment[]): Decision[] {
  const decisions: Decision[] = [];
  for (const seg of segments) {
    for (const rule of DECISION_PATTERNS) {
      const m = rule.regex.exec(seg.text);
      if (m) {
        decisions.push({
          text: cleanTask(m[1]),
          speakerName: seg.speakerName,
          segmentStartMs: seg.startMs,
        });
        break;
      }
    }
  }
  return decisions;
}

export function topTopics(
  segments: TranscriptSegment[],
  limit = 5
): Array<{ term: string; count: number }> {
  const counts = new Map<string, number>();
  for (const seg of segments) {
    for (const token of seg.text.toLowerCase().split(/[^a-z0-9']+/)) {
      if (token.length < 4 || STOPWORDS.has(token)) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, limit);
}

export function summarizeMeeting(
  title: string,
  segments: TranscriptSegment[],
  meetingDate: Date
): MeetingSummary {
  const participants = [...new Set(segments.map((s) => s.speakerName))];
  const durationMs =
    segments.length === 0
      ? 0
      : Math.max(...segments.map((s) => s.endMs)) -
        Math.min(...segments.map((s) => s.startMs));
  const speaking = new Map<string, number>();
  for (const seg of segments) {
    speaking.set(
      seg.speakerName,
      (speaking.get(seg.speakerName) ?? 0) + (seg.endMs - seg.startMs)
    );
  }
  const totalSpeech = [...speaking.values()].reduce((a, b) => a + b, 0) || 1;
  return {
    title,
    durationMs,
    participants,
    speakingShare: [...speaking.entries()]
      .map(([speakerName, ms]) => ({
        speakerName,
        ms,
        pct: Math.round((ms / totalSpeech) * 1000) / 10,
      }))
      .sort((a, b) => b.ms - a.ms),
    topTopics: topTopics(segments),
    decisions: extractDecisions(segments),
    actionItems: extractActionItems(segments, participants, meetingDate),
    segmentCount: segments.length,
  };
}

function mmss(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Render the structured summary as a plain markdown document. */
export function renderSummaryMarkdown(summary: MeetingSummary): string {
  const lines: string[] = [`# ${summary.title}`, ''];
  lines.push(
    `Duration: ${mmss(summary.durationMs)} · Participants: ${summary.participants.join(', ')}`
  );
  lines.push('');
  lines.push('## Speaking share');
  for (const s of summary.speakingShare) {
    lines.push(`- ${s.speakerName}: ${s.pct}%`);
  }
  lines.push('');
  lines.push('## Decisions');
  if (summary.decisions.length === 0) lines.push('- None captured');
  for (const d of summary.decisions) lines.push(`- ${d.text} (${d.speakerName})`);
  lines.push('');
  lines.push('## Action items');
  if (summary.actionItems.length === 0) lines.push('- None captured');
  for (const a of summary.actionItems) {
    lines.push(
      `- [ ] ${a.task} — ${a.owner}${a.dueDate ? ` (due ${a.dueDate})` : ''}`
    );
  }
  lines.push('');
  lines.push('## Topics');
  lines.push(
    summary.topTopics.length
      ? summary.topTopics.map((t) => `${t.term} (${t.count})`).join(', ')
      : 'None captured'
  );
  lines.push('');
  lines.push(
    '_Extracted by deterministic pattern matching over the transcript; ' +
      'commitments phrased outside the known patterns may be missing._'
  );
  return lines.join('\n');
}

export interface FollowUpEmail {
  subject: string;
  body: string;
}

/** Draft the follow-up email from a structured summary. */
export function draftFollowUpEmail(
  summary: MeetingSummary,
  meetingDate: Date
): FollowUpEmail {
  const dateStr = meetingDate.toISOString().slice(0, 10);
  const subject = `Follow-up: ${summary.title} — decisions and action items (${dateStr})`;
  const lines: string[] = [
    `Hi everyone,`,
    '',
    `Thanks for joining "${summary.title}" on ${dateStr}. Here is what we covered.`,
    '',
  ];
  if (summary.decisions.length > 0) {
    lines.push('Decisions:');
    for (const d of summary.decisions) lines.push(`  - ${d.text}`);
    lines.push('');
  }
  if (summary.actionItems.length > 0) {
    lines.push('Action items:');
    const byOwner = new Map<string, ActionItem[]>();
    for (const a of summary.actionItems) {
      const list = byOwner.get(a.owner) ?? [];
      list.push(a);
      byOwner.set(a.owner, list);
    }
    for (const [owner, items] of byOwner) {
      lines.push(`  ${owner}:`);
      for (const a of items) {
        lines.push(`    - ${a.task}${a.dueDate ? ` (due ${a.dueDate})` : ''}`);
      }
    }
    lines.push('');
  }
  if (summary.decisions.length === 0 && summary.actionItems.length === 0) {
    lines.push('No decisions or action items were captured from the transcript.');
    lines.push('');
  }
  lines.push('The full transcript is attached to the meeting record in MeetSync.');
  lines.push('');
  lines.push('— MeetSync (draft generated from the meeting transcript; please review before sending)');
  return { subject, body: lines.join('\n') };
}
