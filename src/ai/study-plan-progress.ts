/**
 * Progress for a study plan, calculated from the plan's own days and the tasks the student has ticked. Nothing here comes from the AI.
 * Works for simple plans too (they have no topics, so only the totals and days are reported).
 */
import { getPlanDayNumber } from './study-plan.utils';

type Entry = {
  day: number;
  type?: string;
  tasks?: string[];
  topicIds?: string[];
};
type PlanLike = {
  entries: unknown;
  completedTasks: unknown;
  startDate: Date;
  examDate: Date | null;
  meta?: unknown;
};
export type TopicProgress = {
  id: string;
  title: string;
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'DONE';
  tasksDone: number;
  tasksTotal: number;
  behind: boolean;
};
export type PlanProgress = {
  overall: { percent: number; tasksDone: number; tasksTotal: number };
  days: {
    studyDays: number;
    completedDays: number;
    remainingDays: number;
    missedDays: number;
    today: number;
    daysToExam: number | null;
  };
  recap: { done: number; total: number };
  finalPrep: { done: number; total: number };
  topics: TopicProgress[];
  topicTotals: { done: number; partial: number; notStarted: number };
  /** Topics with a scheduled day already past and not finished. They need catching up first. */
  behindTopicIds: string[];
};

const pct = (done: number, total: number) =>
  total ? Math.round((done / total) * 100) : 0;

export function computeProgress(
  plan: PlanLike,
  now: Date = new Date(),
): PlanProgress {
  const entries = (
    Array.isArray(plan.entries) ? plan.entries : []
  ).filter((e) => !(e as { superseded?: boolean }).superseded) as Entry[];
  const ticked = (
    plan.completedTasks && typeof plan.completedTasks === 'object'
      ? plan.completedTasks
      : {}
  ) as Record<string, number[]>;
  const today = getPlanDayNumber(plan.startDate, now);
  const doneOf = (e: Entry) => {
    const total = e.tasks?.length ?? 0;
    const set = new Set(
      (Array.isArray(ticked[String(e.day)])
        ? ticked[String(e.day)]
        : []
      ).filter((i) => Number.isInteger(i) && i >= 0 && i < total),
    );
    return { total, done: set.size };
  };

  const study = entries.filter((e) => (e.tasks?.length ?? 0) > 0);
  let tasksDone = 0,
    tasksTotal = 0,
    completedDays = 0,
    missedDays = 0;
  const recap = { done: 0, total: 0 };
  const finalPrep = { done: 0, total: 0 };
  const behindDays = new Set<number>();
  for (const e of study) {
    const { total, done } = doneOf(e);
    tasksDone += done;
    tasksTotal += total;
    const full = done === total;
    if (full) completedDays += 1;
    else if (e.day < today) {
      missedDays += 1;
      behindDays.add(e.day);
    }
    if (e.type === 'RECAP') {
      recap.total += 1;
      if (full) recap.done += 1;
    }
    if (e.type === 'FINAL') {
      finalPrep.total += 1;
      if (full) finalPrep.done += 1;
    }
  }

  const meta = (
    plan.meta && typeof plan.meta === 'object' ? plan.meta : {}
  ) as { topics?: Array<{ id: string; title: string }> };
  const byTopic = new Map<
    string,
    { done: number; total: number; behind: boolean }
  >();
  for (const t of meta.topics ?? [])
    byTopic.set(t.id, { done: 0, total: 0, behind: false });
  for (const e of study) {
    if (e.type !== 'LEARN' && e.type !== 'PRACTICE') continue;
    const { total, done } = doneOf(e);
    for (const id of e.topicIds ?? []) {
      const row = byTopic.get(id);
      if (!row) continue;
      row.done += done;
      row.total += total;
      if (behindDays.has(e.day)) row.behind = true;
    }
  }
  const topics: TopicProgress[] = (meta.topics ?? []).map((t) => {
    const r = byTopic.get(t.id)!;
    const status =
      r.total > 0 && r.done === r.total
        ? 'DONE'
        : r.done > 0
          ? 'IN_PROGRESS'
          : 'NOT_STARTED';
    return {
      id: t.id,
      title: t.title,
      status,
      tasksDone: r.done,
      tasksTotal: r.total,
      behind: r.behind,
    };
  });

  let daysToExam: number | null = null;
  if (plan.examDate)
    daysToExam = Math.max(
      0,
      Math.round(
        (plan.examDate.getTime() -
          (plan.startDate.getTime() + (today - 1) * 86_400_000)) /
          86_400_000,
      ),
    );

  return {
    overall: { percent: pct(tasksDone, tasksTotal), tasksDone, tasksTotal },
    days: {
      studyDays: study.length,
      completedDays,
      remainingDays: Math.max(0, study.length - completedDays),
      missedDays,
      today,
      daysToExam,
    },
    recap,
    finalPrep,
    topics,
    topicTotals: {
      done: topics.filter((t) => t.status === 'DONE').length,
      partial: topics.filter((t) => t.status === 'IN_PROGRESS').length,
      notStarted: topics.filter((t) => t.status === 'NOT_STARTED').length,
    },
    behindTopicIds: topics
      .filter((t) => t.behind && t.status !== 'DONE')
      .map((t) => t.id),
  };
}
