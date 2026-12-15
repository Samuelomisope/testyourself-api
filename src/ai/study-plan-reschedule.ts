/**
 * Catching up after missed days, and spotting weak topics. Pure: the service reads the plan and calls these.
 * The server schedules again over the days that are left, for the topics that are not finished. The AI only rewrites the words.
 * Nothing the student has already done is touched, and the old days are kept in meta.history.
 */
import type { ScheduleTopic } from './study-plan-schedule';
import type { PlanProgress } from './study-plan-progress';

export class RescheduleError extends Error {}

export type MetaTopic = {
  id: string;
  title: string;
  subtopics?: string[];
  chars?: number;
  complexity?: 1 | 2 | 3;
  calculations?: boolean;
};
type Entry = {
  day: number;
  tasks?: string[];
  superseded?: boolean;
  [k: string]: unknown;
};

export const WEAK_BELOW_PERCENT = 60;

const num = (v: unknown, d: number) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d;

/** What to schedule again: every topic that is not done, with the sizes saved at build time (plain defaults for older plans). */
export function remainingTopics(
  metaTopics: MetaTopic[],
  progress: PlanProgress,
): { topics: ScheduleTopic[]; kept: MetaTopic[] } {
  const open = new Set(
    progress.topics.filter((t) => t.status !== 'DONE').map((t) => t.id),
  );
  const kept = metaTopics.filter((t) => open.has(t.id));
  if (!kept.length)
    throw new RescheduleError(
      'Every topic is finished. There is nothing left to catch up on.',
    );
  return {
    kept,
    topics: kept.map((t) => ({
      id: t.id,
      title: t.title,
      subtopics: Array.isArray(t.subtopics) ? t.subtopics.length : 0,
      chars: num(t.chars, 4000),
      complexity: t.complexity === 1 || t.complexity === 3 ? t.complexity : 2,
      calculations: t.calculations === true,
    })),
  };
}

/**
 * Past days stay; unfinished ones are marked superseded so they stop counting as missed. From today on, the new days replace the old.
 * The ticks of days from today on are dropped, because those days hold different tasks now.
 */
export function mergeEntries(
  old: Entry[],
  fresh: Entry[],
  todayDay: number,
  ticked: Record<string, number[]>,
) {
  const past = old
    .filter((e) => e.day < todayDay)
    .map((e) => {
      const total = e.tasks?.length ?? 0;
      const done = new Set(
        (Array.isArray(ticked[String(e.day)])
          ? ticked[String(e.day)]
          : []
        ).filter((i) => Number.isInteger(i) && i >= 0 && i < total),
      ).size;
      return total > 0 && done < total ? { ...e, superseded: true } : e;
    });
  const dropped = old.filter((e) => e.day >= todayDay);
  const shifted = fresh.map((e) => ({ ...e, day: e.day + todayDay - 1 }));
  const completedTasks: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(ticked))
    if (Number(k) < todayDay) completedTasks[k] = v;
  return { entries: [...past, ...shifted], dropped, completedTasks };
}

/** Topics whose lesson check-ins went badly. Matches a Classroom lesson to a topic by its exact title, so nothing is guessed. */
export function weakTopics(
  attempts: Array<{ title: string; score: number; total: number }>,
  topics: Array<{ id: string; title: string }>,
) {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const sums = new Map<string, { score: number; total: number; n: number }>();
  for (const a of attempts) {
    if (!(a.total > 0) || !(a.score >= 0)) continue;
    const row = sums.get(norm(a.title)) ?? { score: 0, total: 0, n: 0 };
    row.score += Math.min(a.score, a.total);
    row.total += a.total;
    row.n += 1;
    sums.set(norm(a.title), row);
  }
  const out: Array<{
    id: string;
    title: string;
    percent: number;
    attempts: number;
  }> = [];
  for (const t of topics) {
    const row = sums.get(norm(t.title));
    if (!row) continue;
    const percent = Math.round((row.score / row.total) * 100);
    if (percent < WEAK_BELOW_PERCENT)
      out.push({ id: t.id, title: t.title, percent, attempts: row.n });
  }
  return out.sort((a, b) => a.percent - b.percent);
}

export const WEAK_MIN_QUESTIONS = 5;

type PracticeRow = { topics?: unknown };
/** Weak topics from saved practice results: under 60% over at least 5 questions of that topic. Fewer questions say too little. */
export function practiceWeakTopics(
  rows: PracticeRow[],
  topics: Array<{ id: string; title: string }>,
) {
  const known = new Map(topics.map((t) => [t.id, t.title]));
  const sums = new Map<string, { correct: number; asked: number }>();
  for (const r of rows) {
    if (!Array.isArray(r.topics)) continue;
    for (const t of r.topics as Array<{
      topicId?: unknown;
      correct?: unknown;
      asked?: unknown;
    }>) {
      if (typeof t.topicId !== 'string' || !known.has(t.topicId)) continue;
      const asked = Number(t.asked);
      const correct = Number(t.correct);
      if (
        !Number.isInteger(asked) ||
        !Number.isInteger(correct) ||
        asked <= 0 ||
        correct < 0 ||
        correct > asked
      )
        continue;
      const row = sums.get(t.topicId) ?? { correct: 0, asked: 0 };
      row.correct += correct;
      row.asked += asked;
      sums.set(t.topicId, row);
    }
  }
  const out: Array<{
    id: string;
    title: string;
    percent: number;
    attempts: number;
  }> = [];
  for (const [id, row] of sums) {
    if (row.asked < WEAK_MIN_QUESTIONS) continue;
    const percent = Math.round((row.correct / row.asked) * 100);
    if (percent < WEAK_BELOW_PERCENT)
      out.push({ id, title: known.get(id)!, percent, attempts: row.asked });
  }
  return out;
}

/** One list from both sources; a topic weak in both keeps its lower score. */
export function mergeWeak<T extends { id: string; percent: number }>(
  ...lists: T[][]
): T[] {
  const best = new Map<string, T>();
  for (const item of lists.flat()) {
    const cur = best.get(item.id);
    if (!cur || item.percent < cur.percent) best.set(item.id, item);
  }
  return [...best.values()].sort((a, b) => a.percent - b.percent);
}
