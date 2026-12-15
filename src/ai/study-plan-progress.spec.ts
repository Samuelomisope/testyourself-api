import { computeProgress } from './study-plan-progress';

const start = new Date('2026-11-01T23:00:00Z'); // Lagos midnight, 2 Nov 2026
const at = (day: number) =>
  new Date(start.getTime() + (day - 1) * 86_400_000 + 3_600_000); // an hour into that day
const entries = [
  { day: 1, type: 'LEARN', tasks: ['a', 'b'], topicIds: ['t1'] },
  { day: 2, type: 'PRACTICE', tasks: ['a', 'b'], topicIds: ['t1'] },
  { day: 3, type: 'REST', tasks: [], topicIds: [] },
  { day: 4, type: 'LEARN', tasks: ['a', 'b'], topicIds: ['t2', 't3'] },
  { day: 5, type: 'RECAP', tasks: ['a'], topicIds: ['t1', 't2'] },
  { day: 6, type: 'FINAL', tasks: ['a'], topicIds: [] },
  { day: 7, type: 'EXAM', tasks: [], topicIds: [] },
];
const meta = {
  topics: [
    { id: 't1', title: 'One' },
    { id: 't2', title: 'Two' },
    { id: 't3', title: 'Three' },
  ],
};
const plan = (completedTasks: any, over: any = {}) => ({
  entries,
  completedTasks,
  startDate: start,
  examDate: new Date('2026-11-08T00:00:00Z'),
  meta,
  ...over,
});

describe('study plan progress', () => {
  it('is calculated from ticked tasks, not from anything generated', () => {
    const p = computeProgress(plan({ '1': [0, 1], '2': [0] }), at(4));
    expect(p.overall).toEqual({ percent: 38, tasksDone: 3, tasksTotal: 8 });
    expect(p.days).toMatchObject({
      studyDays: 5,
      completedDays: 1,
      remainingDays: 4,
      missedDays: 1,
      today: 4,
    });
  });

  it('marks each topic not started, in progress or done, and flags the ones behind schedule', () => {
    const p = computeProgress(plan({ '1': [0, 1], '2': [0] }), at(4));
    const by = Object.fromEntries(p.topics.map((t) => [t.id, t]));
    expect(by.t1).toMatchObject({
      status: 'IN_PROGRESS',
      tasksDone: 3,
      tasksTotal: 4,
      behind: true,
    });
    expect(by.t2).toMatchObject({ status: 'NOT_STARTED' });
    expect(p.topicTotals).toEqual({ done: 0, partial: 1, notStarted: 2 });
    expect(p.behindTopicIds).toEqual(['t1']);
    expect(
      computeProgress(plan({ '1': [0, 1], '2': [0, 1] }), at(4)).topics[0],
    ).toMatchObject({ status: 'DONE', behind: false });
  });

  it('counts a day as missed only after it has passed', () => {
    expect(computeProgress(plan({}), at(1)).days.missedDays).toBe(0);
    expect(computeProgress(plan({}), at(3)).days.missedDays).toBe(2);
  });

  it('tracks weekly recaps and final preparation separately, and keeps them out of topic progress', () => {
    const p = computeProgress(plan({ '5': [0], '6': [0] }), at(6));
    expect(p.recap).toEqual({ done: 1, total: 1 });
    expect(p.finalPrep).toEqual({ done: 1, total: 1 });
    expect(p.topics.every((t) => t.tasksDone === 0)).toBe(true);
  });

  it('ignores ticks that do not belong to a task, and bad stored data', () => {
    const p = computeProgress(
      plan({ '1': [0, 0, 9, -1, 'x'], '99': [0] }),
      at(2),
    );
    expect(p.overall.tasksDone).toBe(1);
    expect(
      computeProgress(plan(null, { entries: null, meta: null }), at(1)).overall,
    ).toEqual({ percent: 0, tasksDone: 0, tasksTotal: 0 });
  });

  it('works for a simple plan with no topics', () => {
    const p = computeProgress(
      {
        entries: [{ day: 1, focus: 'x', tasks: ['a'] }],
        completedTasks: { '1': [0] },
        startDate: start,
        examDate: null,
      },
      at(1),
    );
    expect(p.overall.percent).toBe(100);
    expect(p.topics).toEqual([]);
    expect(p.days.daysToExam).toBeNull();
  });

  it('gives days to the exam, never negative', () => {
    expect(computeProgress(plan({}), at(1)).days.daysToExam).toBe(6);
    expect(computeProgress(plan({}), at(20)).days.daysToExam).toBe(0);
  });
});
