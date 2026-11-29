// Classroom 2.1 adaptive teaching: pure rules for the mastery score, topic key and tutor guidance.
// Nothing here touches the database or the model; the service calls these.
import { createHash } from 'node:crypto';

export type MasteryLevel = 'DIFFICULTY' | 'STRUGGLING' | 'STRONG' | 'NEUTRAL';

/** Weight of the newest result in the running score. The earlier score keeps the rest, so one bad day fades. */
export const NEW_WEIGHT = 0.6;

/** Percentage 0-100 for one check-in, or null when it had no questions. */
export function percent(score: number, total: number): number | null {
  if (!Number.isFinite(score) || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((score / total) * 100)));
}

/**
 * First result sets the score; after that 60% new and 40% old.
 * The upsert in the service computes the same formula in SQL so two simultaneous attempts cannot lose an update.
 */
export function nextScore(previous: number | null, latest: number): number {
  if (previous === null) return latest;
  return Math.round(NEW_WEIGHT * latest + (1 - NEW_WEIGHT) * previous);
}

/**
 * Below 40 is possible significant difficulty (one attempt is enough, but it is only a signal).
 * Below 60 needs two attempts. 85 or more needs two attempts to count as strong.
 */
export function classify(score: number, attempts: number): MasteryLevel {
  if (attempts >= 1 && score < 40) return 'DIFFICULTY';
  if (attempts >= 2 && score < 60) return 'STRUGGLING';
  if (attempts >= 2 && score >= 85) return 'STRONG';
  return 'NEUTRAL';
}

const normalise = (text: string, max: number) =>
  text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Stable key for one topic and step. The course is part of the key so the same wording in two courses stays separate.
 * Without a linked course the key uses the fixed word "general". A hash keeps the column short and the key opaque.
 */
export function topicKey(input: { courseId?: string | null; topic: string; stepTitle: string }): string {
  const course = input.courseId ? input.courseId : 'general';
  const raw = `${course}␟${normalise(input.topic, 120)}␟${normalise(input.stepTitle, 120)}`;
  return createHash('sha256').update(raw).digest('hex');
}

/** What the student sees in their learning data: topic, then step. */
export function topicLabel(topic: string, stepTitle: string): string {
  return `${topic.replace(/\s+/g, ' ').trim()} — ${stepTitle.replace(/\s+/g, ' ').trim()}`.slice(0, 200);
}

/**
 * Initial release: mastery is recorded for Premium students only, checked on every attempt, so recording starts when a student upgrades
 * and stops when Premium ends. CLASSROOM_MASTERY_RECORD_ALL=true is the single switch a later phase can use to include Free students;
 * it must stay unset until real Premium usage has been reviewed and the student-facing notice and clear control ship.
 */
export function recordsFor(premium: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return premium || env.CLASSROOM_MASTERY_RECORD_ALL === 'true';
}

/** Adapting needs the flag AND a Premium account, checked by the server on every turn. */
export function adaptiveEnabled(premium: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return premium && env.CLASSROOM_ADAPTIVE_V21 === 'true';
}

const TONE = ' Stay warm and encouraging. Never mention scores or tell the student how well they are doing, and never label them.';

/** Changes how the step is taught, not only the wording. Empty when there is nothing to adapt. */
export function guidanceFor(level: MasteryLevel): string {
  if (level === 'STRUGGLING' || level === 'DIFFICULTY') {
    return 'Adaptive guidance (a tentative signal from a recent check-in on this topic; the student may simply have had an off day, so stay ready to speed up): '
      + 'slow down, break the idea into smaller steps with plainer words, give a fully worked example with every step before asking the student to try one, and end by checking understanding with one small question.'
      + TONE;
  }
  if (level === 'STRONG') {
    return 'Adaptive guidance (the student has shown a solid grasp of this topic): '
      + 'first answer the question the student actually asked, completely and accurately, but briefly: do not re-teach the basics and define each key term in one sentence. '
      + 'Then go further with one more challenging application or extension that was not in your answer, for example combining two ideas, using non-round numbers, or a real engineering situation, and make it a worked example when the topic is numerical. '
      + 'Never repeat the same explanation or the same example in new words. '
      + 'End with a question that makes the student apply or extend the idea, such as changing a condition and predicting the result, or finding where the method stops working.'
      + TONE;
  }
  return '';
}
