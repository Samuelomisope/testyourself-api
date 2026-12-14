import {
  ScheduleError,
  ScheduleTopic,
  allocate,
  buildSchedule,
  splitMinutes,
  topicWeight,
} from './study-plan-schedule';

const topics = (
  n: number,
  over: Partial<ScheduleTopic> = {},
): ScheduleTopic[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i + 1}`,
    title: `Topic ${i + 1}`,
    subtopics: 3,
    chars: 4000,
    complexity: 2,
    calculations: false,
    ...over,
  }));
const base = {
  today: '2026-11-02',
  hoursPerDay: 2,
  studyWeekdays: [0, 1, 2, 3, 4, 5, 6],
}; // 2 Nov 2026 is a Monday

describe('study plan schedule', () => {
  it('splits minutes into multiples of 5 that add up exactly', () => {
    for (const total of [30, 60, 90, 120, 135, 240]) {
      const slots = splitMinutes(total, [
        ['LEARN', 0.4],
        ['UNDERSTAND', 0.3],
        ['RECALL', 0.1],
        ['PRACTICE', 0.2],
      ]);
      expect(slots.reduce((s, x) => s + x.minutes, 0)).toBe(total);
      expect(slots.every((s) => s.minutes % 5 === 0 && s.minutes >= 5)).toBe(
        true,
      );
    }
  });

  it('allocates exactly the total, with the minimum for everyone and more for heavier topics', () => {
    const out = allocate([1, 1, 4], 12, 2);
    expect(out.reduce((a, b) => a + b, 0)).toBe(12);
    expect(out.every((n) => n >= 2)).toBe(true);
    expect(out[2]).toBeGreaterThan(out[0]);
    expect(allocate([1, 1], 4, 2)).toEqual([2, 2]);
  });

  it('weighs bigger, harder, calculation-heavy topics more', () => {
    const plain = topicWeight(topics(1)[0]);
    expect(topicWeight(topics(1, { chars: 12000 })[0])).toBeGreaterThan(plain);
    expect(topicWeight(topics(1, { complexity: 3 })[0])).toBeGreaterThan(plain);
    expect(topicWeight(topics(1, { calculations: true })[0])).toBeGreaterThan(
      plain,
    );
  });

  it('plans a normal period: learn then practise each topic, weekly recaps, final days, exam day last', () => {
    const s = buildSchedule({
      ...base,
      examDate: '2026-12-14',
      topics: topics(6),
    }); // 43 days, 42 study days
    expect(s.days).toHaveLength(43);
    expect(s.days[0]).toMatchObject({ day: 1, date: '2026-11-02' });
    expect(s.days[42]).toMatchObject({ type: 'EXAM', slots: [] });
    expect(s.summary).toMatchObject({ studyDays: 42, finalDays: 5 });
    expect(s.summary.recapDays).toBeGreaterThanOrEqual(4);
    expect(s.uncovered).toEqual([]);
    expect(s.warnings).toEqual([]);
    // every topic has at least one learn day and one practice day, learn before practice
    for (const t of topics(6)) {
      const learn = s.days
        .filter((d) => d.type === 'LEARN' && d.topicIds.includes(t.id))
        .map((d) => d.day);
      const practice = s.days
        .filter((d) => d.type === 'PRACTICE' && d.topicIds.includes(t.id))
        .map((d) => d.day);
      expect(learn.length).toBeGreaterThan(0);
      expect(practice.length).toBeGreaterThan(0);
      expect(Math.max(...learn)).toBeLessThan(Math.min(...practice));
    }
  });

  it('uses every study day for something and never adds new content in the last final day', () => {
    const s = buildSchedule({
      ...base,
      examDate: '2026-12-14',
      topics: topics(6),
    });
    const study = s.days.filter((d) => !['REST', 'EXAM'].includes(d.type));
    expect(study.every((d) => d.slots.length > 0 && d.minutes === 120)).toBe(
      true,
    );
    const finals = s.days.filter((d) => d.type === 'FINAL');
    expect(finals[finals.length - 1].slots.map((x) => x.kind)).toEqual([
      'FINAL_REVISION',
      'RECALL',
    ]);
    expect(finals[0].slots.map((x) => x.kind)).toContain('PAST_PAPERS');
    expect(
      finals.some((d) => d.slots.some((x) => x.kind === 'MOCK_EXAM')),
    ).toBe(true);
  });

  it('puts the recap on the last study day of each week', () => {
    const s = buildSchedule({
      ...base,
      examDate: '2026-12-14',
      topics: topics(6),
    });
    const recaps = s.days.filter((d) => d.type === 'RECAP');
    expect(
      recaps.every((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === 0),
    ).toBe(true);
    expect(recaps[0].topicIds.length).toBeGreaterThan(0);
  });

  it('respects the days the student studies and marks the others as rest', () => {
    const s = buildSchedule({
      ...base,
      studyWeekdays: [1, 2, 3, 4, 5],
      examDate: '2026-12-14',
      topics: topics(5),
    });
    expect(
      s.days
        .filter((d) => d.type === 'REST')
        .every((d) =>
          [0, 6].includes(new Date(`${d.date}T00:00:00Z`).getUTCDay()),
        ),
    ).toBe(true);
    expect(s.summary.restDays).toBeGreaterThan(8);
    expect(s.summary.studyDays).toBe(
      s.days.filter((d) => d.slots.length).length,
    );
  });

  it('combines neighbouring topics when there is not enough time, and keeps every topic', () => {
    const s = buildSchedule({
      ...base,
      examDate: '2026-11-22',
      topics: topics(30),
    }); // 20 study days
    const all = s.days.flatMap((d) => (d.type === 'LEARN' ? d.topicIds : []));
    expect(new Set(all).size).toBe(30);
    expect(s.groups.some((g) => g.topicIds.length > 1)).toBe(true);
    expect(s.uncovered).toEqual([]);
    expect(s.warnings.join(' ')).toMatch(/studied together/);
    // neighbours only, in order
    const flat = s.groups.flatMap((g) => g.topicIds);
    expect(flat).toEqual(topics(30).map((t) => t.id));
  });

  it('discloses what it cannot cover when the period is very short', () => {
    const s = buildSchedule({
      ...base,
      examDate: '2026-11-05',
      topics: topics(8),
    }); // study 2,3,4 Nov (3 days)
    expect(s.summary.studyDays).toBe(3);
    expect(s.uncovered.length).toBeGreaterThan(0);
    expect(
      s.uncovered.length + new Set(s.days.flatMap((d) => d.topicIds)).size,
    ).toBe(8);
    expect(s.warnings.join(' ')).toMatch(/not covered|too little time/i);
    expect(s.days.filter((d) => d.type === 'FINAL')).toHaveLength(1);
  });

  it('plans a heavier topic across more days than a light one', () => {
    const ts = [
      ...topics(2),
      {
        ...topics(1)[0],
        id: 't3',
        chars: 14000,
        complexity: 3 as const,
        calculations: true,
      },
    ];
    const s = buildSchedule({ ...base, examDate: '2026-12-01', topics: ts });
    const days = (id: string) =>
      s.days.filter(
        (d) =>
          ['LEARN', 'PRACTICE'].includes(d.type) && d.topicIds.includes(id),
      ).length;
    expect(days('t3')).toBeGreaterThan(days('t1'));
  });

  it('rejects impossible input with a clear message', () => {
    expect(() =>
      buildSchedule({ ...base, examDate: '2026-11-02', topics: topics(3) }),
    ).toThrow(/after today/);
    expect(() =>
      buildSchedule({ ...base, examDate: '2026-11-03', topics: topics(3) }),
    ).toThrow(/fewer than 2 study days/);
    expect(() =>
      buildSchedule({ ...base, examDate: '2026-12-01', topics: [] }),
    ).toThrow(/at least one topic/);
    expect(() =>
      buildSchedule({
        ...base,
        examDate: '2026-12-01',
        hoursPerDay: 0,
        topics: topics(2),
      }),
    ).toThrow(ScheduleError);
    expect(() =>
      buildSchedule({
        ...base,
        examDate: '2026-12-01',
        studyWeekdays: [],
        topics: topics(2),
      }),
    ).toThrow(/study day of the week/);
    expect(() =>
      buildSchedule({ ...base, examDate: '2026-02-31', topics: topics(2) }),
    ).toThrow(/does not exist/);
    expect(() =>
      buildSchedule({ ...base, examDate: '2027-12-01', topics: topics(2) }),
    ).toThrow(/too far/);
  });

  it('is deterministic', () => {
    const a = buildSchedule({
      ...base,
      examDate: '2026-12-14',
      topics: topics(9),
    });
    expect(
      buildSchedule({ ...base, examDate: '2026-12-14', topics: topics(9) }),
    ).toEqual(a);
  });
});
