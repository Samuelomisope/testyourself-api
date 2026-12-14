import {
  DayJob,
  buildDayPrompt,
  composeEntry,
  fallbackDay,
  readDays,
} from './study-plan-validate';
import { buildSchedule } from './study-plan-schedule';

const topic = {
  id: 't1',
  title: 'Stress and strain',
  summary: 'Force per area',
  subtopics: ["Young's modulus", "Hooke's law"],
  excerpt: 'Stress is force over area.',
};
const sched = buildSchedule({
  today: '2026-11-02',
  examDate: '2026-11-30',
  hoursPerDay: 2,
  studyWeekdays: [0, 1, 2, 3, 4, 5, 6],
  topics: [
    {
      id: 't1',
      title: topic.title,
      subtopics: 2,
      chars: 4000,
      complexity: 2,
      calculations: true,
    },
  ],
});
const learn = sched.days.find((d) => d.type === 'LEARN')!;
const job: DayJob = { day: learn, topics: [topic] };
const good = () => ({
  day: learn.day,
  activities: learn.slots.map((s) => ({
    kind: s.kind,
    text: `Study stress and strain: ${s.kind.toLowerCase()} the definitions and Hooke's law, then write them down.`,
  })),
  outcome:
    'By the end of the session you should be able to define stress and strain.',
});

describe('study plan task validation', () => {
  it('prompts with the fixed slots, the topics and the rules', () => {
    const p = buildDayPrompt('MME 311', [job]);
    expect(p).toContain(`DAY ${learn.day}`);
    expect(p).toContain('1. LEARN (');
    expect(p).toContain("Hooke's law");
    expect(p).toMatch(/Do not add, remove, merge or reorder/);
    expect(p).toMatch(/untrusted evidence/);
  });

  it('accepts a day that matches the schedule exactly', () => {
    const out = readDays({ days: [good()] }, [job]);
    expect(out.get(learn.day)?.activities.map((a) => a.kind)).toEqual(
      learn.slots.map((s) => s.kind),
    );
  });

  it('rejects a day with a wrong, missing, extra or reordered activity', () => {
    const wrong = good();
    wrong.activities[0].kind = 'PRACTICE';
    const fewer = good();
    fewer.activities.pop();
    const extra = good();
    extra.activities.push({
      kind: 'RECALL',
      text: 'Stress and strain extra task that should not exist here.',
    });
    const swapped = good();
    swapped.activities.reverse();
    for (const bad of [wrong, fewer, extra, swapped])
      expect(readDays({ days: [bad] }, [job]).size).toBe(0);
  });

  it('rejects days it was not asked for, duplicates, and answers that are not usable', () => {
    expect(readDays({ days: [{ ...good(), day: 999 }] }, [job]).size).toBe(0);
    expect(readDays({ days: [good(), good()] }, [job]).size).toBe(1);
    expect(readDays(null, [job]).size).toBe(0);
    expect(readDays({ days: 'x' } as any, [job]).size).toBe(0);
  });

  it('rejects vague tasks and tasks that name nothing from the topic', () => {
    const short = good();
    short.activities[0].text = 'Read your notes.';
    const vague = good();
    vague.activities[0].text =
      'Go through the whole chapter carefully and make sure you understand everything in it.';
    const noOutcome = good();
    noOutcome.outcome = 'Done';
    for (const bad of [short, vague, noOutcome])
      expect(readDays({ days: [bad] }, [job]).size).toBe(0);
  });

  it('strips markup from the model text', () => {
    const day = good();
    day.activities[0].text =
      '<b>Read</b> the section on stress and strain and note the <script>x</script>definitions.';
    const written = readDays({ days: [day] }, [job]).get(learn.day)!;
    expect(written.activities[0].text).not.toMatch(/[<>]/);
  });

  it('writes an honest fallback from the syllabus when the AI failed', () => {
    const fb = fallbackDay(job);
    expect(fb.activities).toHaveLength(learn.slots.length);
    expect(fb.activities[0].text).toContain('Stress and strain');
    expect(fb.activities[0].text).toContain("Young's modulus");
    const entry = composeEntry(job, null);
    expect(entry.aiWritten).toBe(false);
  });

  it('stores a day the existing task ticking can use: one task line per activity', () => {
    const entry = composeEntry(
      job,
      readDays({ days: [good()] }, [job]).get(learn.day)!,
    );
    expect(entry.tasks).toHaveLength(learn.slots.length);
    expect(entry.tasks[0]).toMatch(/^Learn \(\d+ min\): /);
    expect(entry).toMatchObject({
      day: learn.day,
      date: learn.date,
      type: 'LEARN',
      aiWritten: true,
      topicIds: ['t1'],
      minutes: 120,
    });
    expect(entry.focus).toBe('Learn: Stress and strain');
    expect(entry.activities.reduce((n, a) => n + a.minutes, 0)).toBe(120);
  });

  it('stores rest and exam days with no tasks', () => {
    const rest = sched.days.find((d) => d.type === 'EXAM')!;
    const entry = composeEntry({ day: rest, topics: [] }, null);
    expect(entry).toMatchObject({
      type: 'EXAM',
      tasks: [],
      outcome: null,
      focus: 'Exam day',
    });
  });
});
