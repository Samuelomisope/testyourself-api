/**
 * The server-controlled schedule for a Premium study plan. Pure and deterministic: given today, the exam date, the daily hours, the
 * days the student studies and the confirmed topics, it decides which day is a learning day, a practice day, a weekly recap, a final
 * preparation day or a rest day, which topics each study day covers, and how long each activity on it lasts. The AI only writes the
 * words inside these slots (see study-plan-validate.ts); it can never change this structure.
 */
export type SlotKind =
  | 'LEARN'
  | 'UNDERSTAND'
  | 'RECALL'
  | 'PRACTICE'
  | 'REVIEW_MISTAKES'
  | 'CONCEPT_QUESTIONS'
  | 'WEEK_REVIEW'
  | 'WEAK_AREAS'
  | 'PAST_PAPERS'
  | 'MOCK_EXAM'
  | 'FINAL_REVISION';
export type DayType =
  | 'LEARN'
  | 'PRACTICE'
  | 'RECAP'
  | 'FINAL'
  | 'REST'
  | 'EXAM';

export type ScheduleTopic = {
  id: string;
  title: string;
  subtopics: number;
  chars: number;
  complexity: 1 | 2 | 3;
  calculations: boolean;
};
export type ScheduleInput = {
  today: string; // YYYY-MM-DD, the student's calendar date
  examDate: string; // YYYY-MM-DD
  hoursPerDay: number;
  studyWeekdays: number[]; // 0 = Sunday .. 6 = Saturday
  topics: ScheduleTopic[];
};
export type Slot = { kind: SlotKind; minutes: number };
export type PlanDay = {
  day: number; // 1 = today
  date: string;
  type: DayType;
  topicIds: string[];
  minutes: number;
  slots: Slot[];
};
export type Schedule = {
  days: PlanDay[];
  groups: Array<{ topicIds: string[]; units: number }>;
  uncovered: string[];
  warnings: string[];
  summary: {
    calendarDays: number;
    studyDays: number;
    learnDays: number;
    practiceDays: number;
    recapDays: number;
    finalDays: number;
    restDays: number;
    totalHours: number;
    hoursPerDay: number;
  };
};

export class ScheduleError extends Error {}

const DAY_MS = 86_400_000;
const MAX_PER_GROUP = 5;
const parse = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new ScheduleError('Dates must look like 2026-12-31.');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== iso)
    throw new ScheduleError('That date does not exist.');
  return d;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);
/** Monday-based week number, so a week is Monday to Sunday. */
const weekKey = (d: Date) => Math.floor((d.getTime() / DAY_MS + 3) / 7);

const SHARES: Record<
  'LEARN' | 'PRACTICE' | 'RECAP',
  Array<[SlotKind, number]>
> = {
  LEARN: [
    ['LEARN', 0.4],
    ['UNDERSTAND', 0.3],
    ['RECALL', 0.1],
    ['PRACTICE', 0.2],
  ],
  PRACTICE: [
    ['PRACTICE', 0.5],
    ['CONCEPT_QUESTIONS', 0.15],
    ['REVIEW_MISTAKES', 0.25],
    ['RECALL', 0.1],
  ],
  RECAP: [
    ['WEEK_REVIEW', 0.35],
    ['RECALL', 0.25],
    ['CONCEPT_QUESTIONS', 0.2],
    ['WEAK_AREAS', 0.2],
  ],
};
/** Final preparation days, in order, by how many there are. The last day is always light revision, never new content. */
const FINAL_PATTERNS: Record<number, Array<Array<[SlotKind, number]>>> = {
  1: [
    [
      ['MOCK_EXAM', 0.5],
      ['REVIEW_MISTAKES', 0.25],
      ['FINAL_REVISION', 0.25],
    ],
  ],
  2: [
    [
      ['PAST_PAPERS', 0.5],
      ['MOCK_EXAM', 0.3],
      ['REVIEW_MISTAKES', 0.2],
    ],
    [
      ['WEAK_AREAS', 0.4],
      ['REVIEW_MISTAKES', 0.2],
      ['FINAL_REVISION', 0.4],
    ],
  ],
  3: [
    [
      ['PAST_PAPERS', 0.7],
      ['REVIEW_MISTAKES', 0.3],
    ],
    [
      ['MOCK_EXAM', 0.55],
      ['REVIEW_MISTAKES', 0.45],
    ],
    [
      ['WEAK_AREAS', 0.4],
      ['REVIEW_MISTAKES', 0.2],
      ['FINAL_REVISION', 0.4],
    ],
  ],
  5: [
    [
      ['PAST_PAPERS', 0.7],
      ['REVIEW_MISTAKES', 0.3],
    ],
    [
      ['PAST_PAPERS', 0.45],
      ['MOCK_EXAM', 0.35],
      ['REVIEW_MISTAKES', 0.2],
    ],
    [
      ['MOCK_EXAM', 0.55],
      ['REVIEW_MISTAKES', 0.45],
    ],
    [
      ['WEAK_AREAS', 0.6],
      ['REVIEW_MISTAKES', 0.4],
    ],
    [
      ['FINAL_REVISION', 0.7],
      ['RECALL', 0.3],
    ],
  ],
};

/** Minutes per slot: multiples of 5 that add up to exactly the day's minutes. */
export function splitMinutes(
  total: number,
  shares: Array<[SlotKind, number]>,
): Slot[] {
  const raw = shares.map(([kind, share]) => ({
    kind,
    minutes: Math.max(5, Math.round((total * share) / 5) * 5),
  }));
  let diff = total - raw.reduce((s, r) => s + r.minutes, 0);
  for (let i = 0; diff !== 0 && i < 100; i++) {
    const slot = raw[i % raw.length];
    const step = diff > 0 ? 5 : -5;
    if (slot.minutes + step >= 5) {
      slot.minutes += step;
      diff -= step;
    }
  }
  return raw;
}

/** How demanding a topic is: its size, its subtopics, its difficulty and any calculations. Always at least 1. */
export function topicWeight(t: ScheduleTopic): number {
  const size = Math.min(6, Math.max(0.5, t.chars / 2_000));
  return Math.max(
    1,
    size * 0.5 + t.subtopics * 0.3 + t.complexity + (t.calculations ? 1 : 0),
  );
}

/** Shares `total` units across the weights, at least `min` each, largest remainder first. Always adds up to `total`. */
export function allocate(
  weights: number[],
  total: number,
  min: number,
): number[] {
  const out = weights.map(() => min);
  const extra = total - min * weights.length;
  if (extra <= 0) return out;
  const sum = weights.reduce((a, b) => a + b, 0);
  const quotas = weights.map((w) => (w / sum) * extra);
  quotas.forEach((q, i) => (out[i] += Math.floor(q)));
  let left = extra - quotas.reduce((s, q) => s + Math.floor(q), 0);
  [...quotas.keys()]
    .sort((a, b) => (quotas[b] % 1) - (quotas[a] % 1) || a - b)
    .slice(0, left)
    .forEach((i) => (out[i] += 1));
  return out;
}

function finalCount(n: number): number {
  return n >= 28 ? 5 : n >= 14 ? 3 : n >= 7 ? 2 : 1;
}

export function buildSchedule(input: ScheduleInput): Schedule {
  const today = parse(input.today);
  const exam = parse(input.examDate);
  if (exam.getTime() <= today.getTime())
    throw new ScheduleError('The exam date must be after today.');
  if (!(input.hoursPerDay >= 0.5 && input.hoursPerDay <= 12))
    throw new ScheduleError('Study hours per day must be between 0.5 and 12.');
  if (!input.topics.length)
    throw new ScheduleError('Confirm at least one topic.');
  const weekdays = new Set(
    input.studyWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
  );
  if (!weekdays.size)
    throw new ScheduleError('Choose at least one study day of the week.');

  const calendarDays =
    Math.round((exam.getTime() - today.getTime()) / DAY_MS) + 1; // today .. exam day
  if (calendarDays > 240)
    throw new ScheduleError(
      'The exam is too far away for one plan. Plan the final 8 months.',
    );
  const dates = Array.from({ length: calendarDays }, (_, i) =>
    addDays(today, i),
  );
  const candidates = dates
    .slice(0, -1)
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => weekdays.has(d.getUTCDay()));
  const N = candidates.length;
  if (N < 2)
    throw new ScheduleError(
      'There are fewer than 2 study days before the exam. Choose more study days or a later exam date.',
    );

  const warnings: string[] = [];
  const F = finalCount(N);
  const region = candidates.slice(0, N - F);
  const finals = candidates.slice(N - F);

  // Weekly recap: the last study day of each Monday-Sunday week, when the week has at least 3 study days. Not used on a very short plan.
  const recapDay = new Set<number>();
  if (region.length >= 7) {
    const weeks = new Map<number, typeof region>();
    for (const c of region)
      weeks.set(weekKey(c.d), [...(weeks.get(weekKey(c.d)) ?? []), c]);
    for (const list of weeks.values())
      if (list.length >= 3) recapDay.add(list[list.length - 1].i);
  }
  const learnRegion = region.filter((c) => !recapDay.has(c.i));
  const L = learnRegion.length;

  // Topics into groups, then units (one unit = one study day) per group.
  const weights = input.topics.map(topicWeight);
  type Group = { ids: string[]; weight: number };
  let groups: Group[] = input.topics.map((t, i) => ({
    ids: [t.id],
    weight: weights[i],
  }));
  const uncovered: string[] = [];
  if (L < 2) {
    // Too little time to learn and practise even one topic: keep the heaviest and say plainly that the rest is not covered.
    const keep =
      L === 1
        ? input.topics
            .map((t, i) => ({ t, w: weights[i] }))
            .sort((a, b) => b.w - a.w)[0].t.id
        : null;
    groups = keep ? [{ ids: [keep], weight: 1 }] : [];
    input.topics.forEach((t) => {
      if (t.id !== keep) uncovered.push(t.id);
    });
  } else {
    // At most MAX_PER_GROUP topics share one learn-and-practise pair. Beyond that capacity the lightest topics are left out, and listed.
    const capacity = Math.floor(L / 2) * MAX_PER_GROUP;
    if (input.topics.length > capacity) {
      const keep = new Set(
        input.topics
          .map((t, i) => ({ id: t.id, w: weights[i], i }))
          .sort((a, b) => b.w - a.w || a.i - b.i)
          .slice(0, capacity)
          .map((x) => x.id),
      );
      groups = groups.filter((g) => keep.has(g.ids[0]));
      input.topics.forEach((t) => {
        if (!keep.has(t.id)) uncovered.push(t.id);
      });
    }
    while (groups.length > 1 && groups.length * 2 > L) {
      let best = 0;
      for (let i = 1; i < groups.length - 1; i++)
        if (
          groups[i].weight + groups[i + 1].weight <
          groups[best].weight + groups[best + 1].weight
        )
          best = i;
      groups.splice(best, 2, {
        ids: [...groups[best].ids, ...groups[best + 1].ids],
        weight: groups[best].weight + groups[best + 1].weight,
      });
    }
  }
  const unitCounts = groups.length
    ? L < 2
      ? [L]
      : allocate(
          groups.map((g) => g.weight),
          L,
          2,
        )
    : [];
  const units: Array<{ group: number; kind: 'LEARN' | 'PRACTICE' }> = [];
  groups.forEach((g, gi) => {
    const u = unitCounts[gi];
    const learn = L < 2 ? u : Math.max(1, Math.min(u - 1, Math.round(u * 0.6)));
    for (let k = 0; k < u; k++)
      units.push({ group: gi, kind: k < learn ? 'LEARN' : 'PRACTICE' });
  });

  const minutes = Math.round((input.hoursPerDay * 60) / 5) * 5;
  const byIndex = new Map<number, PlanDay>();
  let unit = 0;
  let sinceRecap = new Set<string>();
  const dayOf = (
    c: { d: Date; i: number },
    type: DayType,
    topicIds: string[],
    slots: Slot[],
  ): PlanDay => ({
    day: c.i + 1,
    date: iso(c.d),
    type,
    topicIds,
    minutes: slots.reduce((s, x) => s + x.minutes, 0),
    slots,
  });
  for (const c of region) {
    if (recapDay.has(c.i)) {
      byIndex.set(
        c.i,
        dayOf(c, 'RECAP', [...sinceRecap], splitMinutes(minutes, SHARES.RECAP)),
      );
      sinceRecap = new Set();
    } else if (unit < units.length) {
      const u = units[unit++];
      const ids = groups[u.group].ids;
      ids.forEach((id) => sinceRecap.add(id));
      byIndex.set(
        c.i,
        dayOf(c, u.kind, ids, splitMinutes(minutes, SHARES[u.kind])),
      );
    }
  }
  const covered = groups.flatMap((g) => g.ids);
  const pattern = FINAL_PATTERNS[F];
  finals.forEach((c, k) =>
    byIndex.set(
      c.i,
      dayOf(c, 'FINAL', covered, splitMinutes(minutes, pattern[k])),
    ),
  );

  const days: PlanDay[] = dates.map((d, i) => {
    const made = byIndex.get(i);
    if (made) return made;
    return {
      day: i + 1,
      date: iso(d),
      type: i === calendarDays - 1 ? 'EXAM' : 'REST',
      topicIds: [],
      minutes: 0,
      slots: [],
    };
  });

  const count = (t: DayType) => days.filter((d) => d.type === t).length;
  const combined = groups.filter((g) => g.ids.length > 1);
  if (combined.length)
    warnings.push(
      `There is not enough time to give every topic its own learning and practice days, so ${combined.length} group${combined.length === 1 ? '' : 's'} of neighbouring topics ${combined.length === 1 ? 'is' : 'are'} studied together. Every topic is still on the plan.`,
    );
  if (uncovered.length)
    warnings.push(
      `There is too little time before the exam to cover ${uncovered.length} topic${uncovered.length === 1 ? '' : 's'}. ${uncovered.length === 1 ? 'It is' : 'They are'} listed as not covered. Consider a later study start or more study days.`,
    );
  if (N < 14)
    warnings.push(
      `Only ${N} study days are available before the exam. The plan keeps the final preparation days and focuses on the heaviest topics first.`,
    );
  if (input.hoursPerDay < 1)
    warnings.push(
      'Less than one hour a day is very little for a university exam. Add time if you can.',
    );
  if (region.length < 7 && N >= 7)
    warnings.push(
      'There is no weekly recap day because the learning period is shorter than a week.',
    );

  return {
    days,
    groups: groups.map((g, i) => ({
      topicIds: g.ids,
      units: unitCounts[i] ?? 0,
    })),
    uncovered,
    warnings,
    summary: {
      calendarDays,
      studyDays: N,
      learnDays: count('LEARN'),
      practiceDays: count('PRACTICE'),
      recapDays: count('RECAP'),
      finalDays: count('FINAL'),
      restDays: count('REST'),
      totalHours: Math.round((N * minutes) / 6) / 10,
      hoursPerDay: minutes / 60,
    },
  };
}
