import {
  mergeEntries,
  remainingTopics,
  RescheduleError,
  weakTopics,
} from './study-plan-reschedule';
import type { PlanProgress } from './study-plan-progress';

const progress = (statuses: Record<string, string>) =>
  ({
    topics: Object.entries(statuses).map(([id, status]) => ({
      id,
      title: id,
      status,
    })),
  }) as unknown as PlanProgress;

describe('remainingTopics', () => {
  const meta = [
    {
      id: 'a',
      title: 'A',
      subtopics: ['x', 'y'],
      chars: 9000,
      complexity: 3 as const,
      calculations: true,
    },
    { id: 'b', title: 'B' },
    { id: 'c', title: 'C' },
  ];
  it('keeps only unfinished topics and fills defaults for older plans', () => {
    const r = remainingTopics(
      meta,
      progress({ a: 'DONE', b: 'NOT_STARTED', c: 'IN_PROGRESS' }),
    );
    expect(r.kept.map((t) => t.id)).toEqual(['b', 'c']);
    expect(r.topics[0]).toMatchObject({
      id: 'b',
      subtopics: 0,
      chars: 4000,
      complexity: 2,
      calculations: false,
    });
  });
  it('uses the saved sizes', () => {
    const r = remainingTopics(
      meta,
      progress({ a: 'NOT_STARTED', b: 'DONE', c: 'DONE' }),
    );
    expect(r.topics[0]).toMatchObject({
      subtopics: 2,
      chars: 9000,
      complexity: 3,
      calculations: true,
    });
  });
  it('refuses when everything is done', () => {
    expect(() =>
      remainingTopics(meta, progress({ a: 'DONE', b: 'DONE', c: 'DONE' })),
    ).toThrow(RescheduleError);
  });
});

describe('mergeEntries', () => {
  const old = [
    { day: 1, tasks: ['t1', 't2'] },
    { day: 2, tasks: ['t1'] },
    { day: 3, tasks: ['t1'] },
    { day: 4, tasks: ['t1'] },
  ];
  it('keeps past days, marks unfinished ones superseded, replaces today onwards', () => {
    const r = mergeEntries(old, [{ day: 1 }, { day: 2 }], 3, {
      '1': [0, 1],
      '2': [],
      '3': [0],
    });
    expect(
      r.entries.map((e) => [
        e.day,
        (e as { superseded?: boolean }).superseded ?? false,
      ]),
    ).toEqual([
      [1, false],
      [2, true],
      [3, false],
      [4, false],
    ]);
    expect(r.dropped.map((e) => e.day)).toEqual([3, 4]);
    expect(r.completedTasks).toEqual({ '1': [0, 1], '2': [] });
  });
});

describe('weakTopics', () => {
  const topics = [
    { id: 'a', title: 'Rock Mechanics' },
    { id: 'b', title: 'Ventilation' },
  ];
  it('flags topics under 60% by exact lesson title only', () => {
    const r = weakTopics(
      [
        { title: ' rock  mechanics ', score: 1, total: 5 },
        { title: 'Rock Mechanics', score: 2, total: 5 },
        { title: 'Ventilation', score: 9, total: 10 },
        { title: 'Other', score: 0, total: 5 },
      ],
      topics,
    );
    expect(r).toEqual([
      { id: 'a', title: 'Rock Mechanics', percent: 30, attempts: 2 },
    ]);
  });
  it('ignores bad rows', () => {
    expect(
      weakTopics([{ title: 'Ventilation', score: 1, total: 0 }], topics),
    ).toEqual([]);
  });
});
