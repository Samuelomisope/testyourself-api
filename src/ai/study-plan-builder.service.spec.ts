import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  StudyPlanBuilderService,
  lagosToday,
} from './study-plan-builder.service';

jest.mock('../classification/services/text-extraction.service', () => ({
  TextExtractionService: class TextExtractionService {},
}));
jest.mock('../provider/services/ai.service', () => ({
  AIService: class AIService {},
}));
jest.mock('../upload/upload.service', () => ({
  UploadService: class UploadService {},
}));

const bodyText = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `CHAPTER ${i + 1} TOPIC ${i + 1}\n${`Topic ${i + 1} explains an idea in detail with definitions and examples. `.repeat(40)}`,
  ).join('\n');
const premium = {
  isPremium: true,
  premiumUntil: new Date(Date.now() + 86_400_000),
  role: 'STUDENT',
  email: 'a@b.c',
};
const NOW = new Date('2026-11-02T09:00:00Z'); // Monday 2 Nov 2026 in Lagos

describe('StudyPlanBuilderService', () => {
  let prisma: any;
  let store: Map<string, any>;
  let cache: any;
  let ai: any;
  let uploads: any;
  let extractor: any;
  let service: StudyPlanBuilderService;

  // A model that answers the syllabus prompt (one topic per chunk numbered 1) and the task prompt (exactly what was asked).
  const smart = (prompt: string) => {
    if (prompt.includes('"topics"')) {
      const chunks = [...prompt.matchAll(/^\[(\d+)\] \(([^)]*)\)/gm)];
      return JSON.stringify({
        topics: chunks.map((m) => ({
          chunk: Number(m[1]),
          title: m[2],
          summary: 's',
          subtopics: [`${m[2]} basics`],
          complexity: 2,
          calculations: false,
        })),
      });
    }
    const days = [
      ...prompt.matchAll(
        /^DAY (\d+) \([^)]*\)\nTopics:\n((?:  - .*\n(?:    .*\n)?)+)Activities, in this order:\n((?:  \d+\. [A-Z_]+ .*\n?)+)/gm,
      ),
    ];
    return JSON.stringify({
      days: days.map((d) => {
        const title =
          /  - ([^\[\n]+?)(?: \[|\n| Summary)/.exec(d[2])?.[1] ?? 'the course';
        return {
          day: Number(d[1]),
          activities: [...d[3].matchAll(/\d+\. ([A-Z_]+) /g)].map((k) => ({
            kind: k[1],
            text: `Work on ${title}: read it, write the key definitions and check yourself on them.`,
          })),
          outcome: `By the end of the session you should be able to explain ${title}.`,
        };
      }),
    });
  };

  beforeEach(() => {
    store = new Map();
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(premium) },
      studyMaterial: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn(),
      },
      flashcardDeck: { findMany: jest.fn() },
      studyPlan: {
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(async ({ data }: any) => ({ id: 'plan1', ...data })),
        update: jest.fn(async ({ data }: any) => ({ id: 'p', ...data })),
      },
      classroomAttempt: { findMany: jest.fn().mockResolvedValue([]) },
      practiceResult: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((fn: any) => fn(prisma)),
    };
    cache = {
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      set: jest.fn(async (k: string, v: any) => {
        store.set(k, JSON.parse(JSON.stringify(v)));
      }),
    };
    ai = {
      generate: jest.fn(async (p: string) => ({
        providerUsed: 'x',
        modelUsed: 'm',
        isUncertain: false,
        text: smart(p),
      })),
    };
    uploads = {
      downloadFile: jest.fn().mockResolvedValue(Buffer.from('file')),
    };
    extractor = {
      extractText: jest.fn().mockResolvedValue({
        text: bodyText(6),
        method: 'PDF_TEXT_LAYER',
        charCount: 1,
        likelyScanned: false,
        pagesRead: 30,
        totalPages: 30,
      }),
    };
    service = new StudyPlanBuilderService(
      prisma,
      cache,
      ai,
      uploads,
      extractor,
    );
  });

  const syllabus = (text = bodyText(6)) =>
    service.extractSyllabus('u', { course: 'MME 311 Materials', text });
  const build = (s: any, over: any = {}) =>
    service.buildPlan(
      'u',
      {
        syllabusId: s.syllabusId,
        course: 'x',
        courseCode: 'MME 311',
        examDate: '2026-12-14',
        hoursPerDay: 2,
        studyWeekdays: [0, 1, 2, 3, 4, 5, 6],
        topics: s.topics.map((t: any) => ({
          id: t.id,
          title: t.title,
          subtopics: t.subtopics,
        })),
        ...over,
      },
      NOW,
    );

  it('is Premium only, for both steps', async () => {
    prisma.user.findUnique.mockResolvedValue({
      isPremium: false,
      premiumUntil: null,
      role: 'STUDENT',
      email: 'a@b.c',
    });
    await expect(syllabus()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.buildPlan('u', {} as any, NOW)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(ai.generate).not.toHaveBeenCalled();
  });

  it('turns a pasted outline into reviewable topics with subtopics, keeping the extracted text server-side', async () => {
    const s = await syllabus();
    expect(s.source).toMatchObject({ kind: 'PASTE', pagesRead: null });
    expect(s.topics.length).toBeGreaterThanOrEqual(5);
    expect(s.topics[0]).toMatchObject({
      id: 't1',
      subtopics: expect.any(Array),
    });
    expect(JSON.stringify(s.topics)).not.toContain('excerpt');
    expect([...store.keys()][0]).toBe(`studyplan:syllabus:u:${s.syllabusId}`);
    expect(
      store.get([...store.keys()][0]).topics[0].excerpt.length,
    ).toBeGreaterThan(50);
  });

  it('falls back to the headings for a part the AI could not read, and says so', async () => {
    let n = 0;
    ai.generate.mockImplementation(async (p: string) => {
      n += 1;
      if (n === 1 && p.includes('"topics"')) throw new Error('down');
      return { providerUsed: 'x', text: smart(p) };
    });
    const s = await syllabus(bodyText(30));
    expect(s.warnings.join(' ')).toMatch(/could not be analysed by the AI/);
    expect(s.topics.length).toBeGreaterThan(10);
  });

  it('fails clearly, using nothing, when the AI is down for every part', async () => {
    ai.generate.mockResolvedValue({ providerUsed: 'none', text: '' });
    await expect(syllabus()).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('rejects material with too little readable text', async () => {
    await expect(syllabus('short')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('re-reads a library PDF in full, and warns when pages were left out', async () => {
    prisma.studyMaterial.findUnique.mockResolvedValue({
      id: 'm',
      title: 'Notes',
      fileUrl: 'u',
      fileType: 'application/pdf',
      isPublic: true,
      userId: 'o',
      isDeleted: false,
      extractedText: 'old',
    });
    extractor.extractText.mockResolvedValue({
      text: bodyText(6),
      method: 'PDF_TEXT_LAYER',
      charCount: 1,
      likelyScanned: false,
      pagesRead: 400,
      totalPages: 520,
    });
    const s = await service.extractSyllabus('u', {
      course: 'C',
      materialId: 'm',
    });
    expect(extractor.extractText).toHaveBeenCalledWith(
      expect.anything(),
      'application/pdf',
      { pdfPageLimit: 400 },
    );
    expect(s.warnings.join(' ')).toMatch(/first 400 of 520 pages/);
    expect(s.source).toMatchObject({ kind: 'LIBRARY', totalPages: 520 });
  });

  it("uses the saved text, with a warning, when the library file cannot be read again; and hides other users' private materials", async () => {
    prisma.studyMaterial.findUnique.mockResolvedValue({
      id: 'm',
      title: 'Notes',
      fileUrl: 'u',
      fileType: 'pdf',
      isPublic: true,
      userId: 'o',
      isDeleted: false,
      extractedText: bodyText(6),
    });
    uploads.downloadFile.mockRejectedValue(new Error('r2'));
    const s = await service.extractSyllabus('u', {
      course: 'C',
      materialId: 'm',
    });
    expect(s.warnings.join(' ')).toMatch(/may not cover the whole document/);
    prisma.studyMaterial.findUnique.mockResolvedValue({
      id: 'm',
      isPublic: false,
      userId: 'other',
      isDeleted: false,
    });
    await expect(
      service.extractSyllabus('u', { course: 'C', materialId: 'm' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('builds a plan: server schedule, AI tasks, saved as the active plan with the existing shape', async () => {
    const s = await syllabus();
    const out = await build(s);
    const data = prisma.studyPlan.create.mock.calls[0][0].data;
    expect(prisma.studyPlan.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u', active: true },
      data: { active: false },
    });
    expect(data.sourceMaterialId).toBeNull();
    expect(data).toMatchObject({
      userId: 'u',
      subject: 'MME 311 – MME 311 Materials',
      daysAvailable: 43,
      hoursPerDay: 2,
      active: true,
    });
    expect(data.startDate.toISOString()).toBe('2026-11-01T23:00:00.000Z'); // Lagos midnight
    expect(data.examDate.toISOString()).toBe('2026-12-14T00:00:00.000Z');
    const entries = data.entries;
    expect(entries).toHaveLength(43);
    expect(entries[42]).toMatchObject({ type: 'EXAM', tasks: [] });
    expect(
      entries.filter((e: any) => e.type === 'RECAP').length,
    ).toBeGreaterThan(3);
    expect(entries.filter((e: any) => e.type === 'FINAL')).toHaveLength(5);
    const study = entries.filter((e: any) => e.activities.length);
    expect(
      study.every(
        (e: any) =>
          e.aiWritten && e.tasks.length === e.activities.length && e.outcome,
      ),
    ).toBe(true);
    expect(data.meta).toMatchObject({
      version: 1,
      courseCode: 'MME 311',
      fallbackDays: 0,
      summary: { finalDays: 5 },
    });
    expect(out.fallbackDays).toBe(0);
  });

  it('the AI cannot change the schedule: a day with wrong activities is written from the syllabus instead', async () => {
    const s = await syllabus();
    ai.generate.mockImplementation(async (p: string) => {
      if (p.includes('"topics"')) return { providerUsed: 'x', text: smart(p) };
      const good = JSON.parse(smart(p));
      good.days.forEach((d: any, i: number) => {
        if (i % 2 === 0) d.activities.reverse();
      }); // every other day reordered
      return { providerUsed: 'x', text: JSON.stringify(good) };
    });
    const out = await build(s);
    const entries = prisma.studyPlan.create.mock.calls[0][0].data.entries;
    expect(out.fallbackDays).toBeGreaterThan(0);
    const kinds: Record<string, string[]> = {
      LEARN: ['LEARN', 'UNDERSTAND', 'RECALL', 'PRACTICE'],
      PRACTICE: ['PRACTICE', 'CONCEPT_QUESTIONS', 'REVIEW_MISTAKES', 'RECALL'],
      RECAP: ['WEEK_REVIEW', 'RECALL', 'CONCEPT_QUESTIONS', 'WEAK_AREAS'],
    };
    for (const e of entries.filter(
      (x: any) => x.activities.length && !x.aiWritten && kinds[x.type],
    ))
      expect(e.activities.map((a: any) => a.kind)).toEqual(kinds[e.type]);
    expect(out.warnings.join(' ')).toMatch(/plainer instructions/);
    expect(entries.length).toBe(43);
  });

  it('retries days that came back wrong once before using the fallback', async () => {
    const s = await syllabus();
    let first = true;
    ai.generate.mockImplementation(async (p: string) => {
      if (p.includes('"topics"')) return { providerUsed: 'x', text: smart(p) };
      if (first) {
        first = false;
        return { providerUsed: 'x', text: '{"days":[]}' };
      }
      return { providerUsed: 'x', text: smart(p) };
    });
    const out = await build(s);
    expect(out.fallbackDays).toBeLessThan(5);
  });

  it('saves nothing when the AI is mostly down', async () => {
    const s = await syllabus();
    ai.generate.mockResolvedValue({ providerUsed: 'none', text: '' });
    await expect(build(s)).rejects.toBeInstanceOf(BadGatewayException);
    expect(prisma.studyPlan.create).not.toHaveBeenCalled();
    expect(prisma.studyPlan.updateMany).not.toHaveBeenCalled();
  });

  it('still saves the plan when a long plan runs out of time, and says so', async () => {
    const s = await syllabus();
    const real = Date.now.bind(Date);
    let offset = 0;
    const spy = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => real() + offset);
    const original = ai.generate.getMockImplementation();
    let calls = 0;
    ai.generate.mockImplementation(async (p: string) => {
      calls += 1;
      if (calls > 3) offset = 60_000; // time passes once the first calls are out
      return original!(p);
    });
    try {
      const out = await build(s);
      expect(prisma.studyPlan.create).toHaveBeenCalled();
      expect(out.warnings.join(' ')).toMatch(/ran out of time/);
    } finally {
      spy.mockRestore();
    }
  });

  it('records topics the student removed, and applies renames', async () => {
    const s = await syllabus();
    const keep = s.topics.slice(1).map((t: any, i: number) => ({
      id: t.id,
      title: i === 0 ? '  Renamed <b>topic</b> ' : t.title,
      subtopics: t.subtopics,
    }));
    const out = await build(s, { topics: keep });
    const info = prisma.studyPlan.create.mock.calls[0][0].data.meta;
    expect(info.excluded).toEqual([
      { id: s.topics[0].id, title: s.topics[0].title },
    ]);
    expect(info.topics[0].title).toBe('Renamed topic');
    expect(out.warnings.join(' ')).toMatch(/You removed 1 topic/);
  });

  it('rejects an expired syllabus, an empty one, and impossible dates, without spending the AI', async () => {
    const s = await syllabus();
    const calls = ai.generate.mock.calls.length;
    await expect(build({ ...s, syllabusId: 'nope' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      build(s, { topics: [{ id: 'zzz', title: 'x', subtopics: [] }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(build(s, { examDate: '2026-11-02' })).rejects.toThrow(
      /after today/,
    );
    await expect(build(s, { examDate: '2026-11-03' })).rejects.toThrow(
      /fewer than 2 study days/,
    );
    expect(ai.generate.mock.calls.length).toBe(calls);
  });

  it('saves the syllabus and warnings on the plan, and the library material it came from', async () => {
    prisma.studyMaterial.findUnique.mockResolvedValue({
      id: 'mat1',
      title: 'Notes',
      fileUrl: 'u',
      fileType: 'application/pdf',
      isPublic: true,
      userId: 'o',
      isDeleted: false,
      extractedText: '',
    });
    const s = await service.extractSyllabus('u', {
      course: 'C',
      materialId: 'mat1',
    });
    await build(s);
    const data = prisma.studyPlan.create.mock.calls[0][0].data;
    expect(data.sourceMaterialId).toBe('mat1');
    expect(data.meta).toMatchObject({
      version: 1,
      courseCode: 'MME 311',
      topics: expect.any(Array),
      source: { kind: 'LIBRARY', materialId: 'mat1' },
    });
    expect(data.entries[0].planInfo).toBeUndefined();
  });

  describe('catch-up and weak topics', () => {
    const topics = [
      { id: 'a', title: 'Alpha', subtopics: ['x'] },
      { id: 'b', title: 'Beta' },
      { id: 'c', title: 'Gamma' },
    ];
    const plan = {
      id: 'p',
      userId: 'u',
      subject: 'MME 311 – Materials',
      hoursPerDay: 2,
      startDate: new Date('2026-12-01T00:00:00+01:00'),
      examDate: new Date('2026-12-30T00:00:00Z'),
      entries: [
        { day: 1, type: 'LEARN', tasks: ['a'], topicIds: ['a'] },
        { day: 2, type: 'LEARN', tasks: ['b'], topicIds: ['b'] },
        { day: 3, type: 'LEARN', tasks: ['c'], topicIds: ['c'] },
      ],
      completedTasks: { '1': [0] },
      meta: {
        version: 1,
        topics,
        studyWeekdays: [0, 1, 2, 3, 4, 5, 6],
        summary: { hoursPerDay: 2 },
        warnings: [],
      },
    };
    const now = new Date('2026-12-04T10:00:00Z'); // plan day 4

    it('flags weak topics from lesson check-ins', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      prisma.classroomAttempt.findMany.mockResolvedValue([
        { score: 1, total: 5, assessment: { session: { title: 'Beta' } } },
        { score: 5, total: 5, assessment: { session: { title: 'Alpha' } } },
      ]);
      const p = await service.getProgress('u', 'p', now);
      expect(p.weakTopics).toEqual([
        { id: 'b', title: 'Beta', percent: 20, attempts: 1 },
      ]);
    });

    it('adds weak topics from saved practice results', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      prisma.practiceResult.findMany.mockResolvedValue([
        { topics: [{ topicId: 'c', correct: 1, asked: 6 }] },
      ]);
      const p = await service.getProgress('u', 'p', now);
      expect(p.weakTopics).toEqual([
        { id: 'c', title: 'Gamma', percent: 17, attempts: 6 },
      ]);
    });

    it('tags quiz questions with plan topics and drops invalid tags', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      ai.generate.mockResolvedValueOnce({
        providerUsed: 'x',
        modelUsed: 'm',
        isUncertain: false,
        text: '{"tags":[{"q":1,"topic":"T2"},{"q":2,"topic":"T9"},{"q":7,"topic":"T1"}]}',
      });
      const qs = [{ question: 'one' }, { question: 'two' }];
      const out = await service.tagQuestions('u', 'p', qs);
      expect(out).toEqual([
        { question: 'one', topicId: 'b' },
        { question: 'two' },
      ]);
      expect(qs[0]).toEqual({ question: 'one' });
      ai.generate.mockRejectedValueOnce(new Error('down'));
      expect(await service.tagQuestions('u', 'p', qs)).toEqual(qs);
    });

    it('previews without saving', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      const r: any = await service.reschedule('u', 'p', false, now);
      expect(r.applied).toBe(false);
      expect(r.topics).toEqual(['Beta', 'Gamma']);
      expect(r.days[0].day).toBe(4);
      expect(r.days[r.days.length - 1].type).toBe('EXAM');
      expect(prisma.studyPlan.update).not.toHaveBeenCalled();
      expect(ai.generate).not.toHaveBeenCalled();
    });

    it('confirm keeps past days, supersedes unfinished ones and saves history', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      await service.reschedule('u', 'p', true, now);
      const data = prisma.studyPlan.update.mock.calls[0][0].data;
      const byDay = new Map<number, any>(
        data.entries.map((e: any) => [e.day, e]),
      );
      expect(byDay.get(1).superseded).toBeUndefined();
      expect(byDay.get(2).superseded).toBe(true);
      expect(byDay.get(3).superseded).toBe(true);
      expect(byDay.get(4).aiWritten).toBe(true);
      expect(data.completedTasks).toEqual({ '1': [0] });
      expect(data.meta.history).toHaveLength(1);
      expect(data.meta.reschedules[0]).toMatchObject({ fromDay: 4, topics: 2 });
    });

    it('refuses a simple plan and a finished one', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue({ ...plan, meta: null });
      await expect(
        service.reschedule('u', 'p', false, now),
      ).rejects.toBeInstanceOf(BadRequestException);
      prisma.studyPlan.findFirst.mockResolvedValue({
        ...plan,
        completedTasks: { '1': [0], '2': [0], '3': [0] },
      });
      await expect(
        service.reschedule('u', 'p', false, now),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('progress and resources', () => {
    const plan = {
      id: 'p',
      userId: 'u',
      startDate: new Date('2026-11-01T23:00:00Z'),
      examDate: new Date('2026-12-14T00:00:00Z'),
      entries: [{ day: 1, type: 'LEARN', tasks: ['a'], topicIds: ['t1'] }],
      completedTasks: { '1': [0] },
      meta: { courseCode: 'MME 311', topics: [{ id: 't1', title: 'One' }] },
      sourceMaterialId: 'mat1',
    };

    it("reports progress for the student's own plan only", async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      const p = await service.getProgress(
        'u',
        'p',
        new Date('2026-11-02T10:00:00Z'),
      );
      expect(prisma.studyPlan.findFirst).toHaveBeenCalledWith({
        where: { id: 'p', userId: 'u' },
      });
      expect(p.overall.percent).toBe(100);
      expect(p.topics[0]).toMatchObject({ id: 't1', status: 'DONE' });
      prisma.studyPlan.findFirst.mockResolvedValue(null);
      await expect(service.getProgress('u', 'other')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.getResources('u', 'other')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('shows only resources that exist, with counts', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      prisma.studyMaterial.findFirst.mockResolvedValue({
        id: 'mat1',
        title: 'Notes',
      });
      prisma.studyMaterial.count.mockResolvedValue(3);
      prisma.flashcardDeck.findMany.mockResolvedValue([
        { id: 'd1', title: 'Deck' },
      ]);
      const r = await service.getResources('u', 'p');
      expect(r).toEqual({
        courseCode: 'MME 311',
        material: { id: 'mat1', title: 'Notes' },
        pastQuestions: { available: true, count: 3, course: 'MME 311' },
        flashcards: {
          available: true,
          count: 1,
          decks: [{ id: 'd1', title: 'Deck' }],
        },
      });
      const where = prisma.studyMaterial.count.mock.calls[0][0].where;
      expect(where.isPastQuestion).toBe(true);
      expect(JSON.stringify(where)).toContain('MME311');
    });

    it('says plainly when there is nothing, instead of inventing links', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue({
        ...plan,
        meta: {},
        sourceMaterialId: null,
      });
      const r = await service.getResources('u', 'p');
      expect(r).toEqual({
        courseCode: null,
        material: null,
        pastQuestions: { available: false, count: 0, course: null },
        flashcards: { available: false, count: 0, decks: [] },
      });
      expect(prisma.studyMaterial.count).not.toHaveBeenCalled();
      expect(prisma.flashcardDeck.findMany).not.toHaveBeenCalled();
    });

    it('does not offer a material that was deleted', async () => {
      prisma.studyPlan.findFirst.mockResolvedValue(plan);
      prisma.studyMaterial.findFirst.mockResolvedValue(null);
      prisma.studyMaterial.count.mockResolvedValue(0);
      prisma.flashcardDeck.findMany.mockResolvedValue([]);
      expect((await service.getResources('u', 'p')).material).toBeNull();
    });
  });

  it('uses the Lagos calendar date, not the server date', () => {
    expect(lagosToday(new Date('2026-11-01T23:30:00Z'))).toBe('2026-11-02');
    expect(lagosToday(new Date('2026-11-02T22:59:00Z'))).toBe('2026-11-02');
  });
});
