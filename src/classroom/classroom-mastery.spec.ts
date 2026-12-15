import { ClassroomService } from './classroom.service';
import { adaptiveEnabled, classify, guidanceFor, nextScore, percent, recordsFor, topicKey, topicLabel } from './classroom-mastery';

jest.mock('../classification/services/text-extraction.service', () => ({ TextExtractionService: class TextExtractionService {} }));

describe('classroom mastery rules', () => {
  it('turns a check-in into a percentage and ignores empty ones', () => {
    expect(percent(2, 3)).toBe(67);
    expect(percent(0, 3)).toBe(0);
    expect(percent(1, 0)).toBeNull();
  });
  it('first result sets the score, then 60% new and 40% old', () => {
    expect(nextScore(null, 50)).toBe(50);
    expect(nextScore(50, 100)).toBe(80);
    expect(nextScore(80, 20)).toBe(44);
  });
  it('one bad result fades after a recovery', () => {
    let s = nextScore(null, 20);
    expect(classify(s, 1)).toBe('DIFFICULTY');
    s = nextScore(s, 100);
    s = nextScore(s, 100);
    expect(['NEUTRAL', 'STRONG']).toContain(classify(s, 3));
  });
  it('applies the approved thresholds', () => {
    expect(classify(39, 1)).toBe('DIFFICULTY');
    expect(classify(40, 1)).toBe('NEUTRAL');
    expect(classify(55, 1)).toBe('NEUTRAL');
    expect(classify(59, 2)).toBe('STRUGGLING');
    expect(classify(60, 2)).toBe('NEUTRAL');
    expect(classify(85, 1)).toBe('NEUTRAL');
    expect(classify(85, 2)).toBe('STRONG');
    expect(classify(84, 5)).toBe('NEUTRAL');
  });
  it('keeps topics from different courses apart and ignores case and punctuation', () => {
    const a = topicKey({ courseId: 'c1', topic: 'Rock Mechanics', stepTitle: 'Stress' });
    expect(topicKey({ courseId: 'c2', topic: 'Rock Mechanics', stepTitle: 'Stress' })).not.toBe(a);
    expect(topicKey({ courseId: 'c1', topic: '  rock   mechanics! ', stepTitle: 'STRESS.' })).toBe(a);
    expect(topicKey({ courseId: null, topic: 'Rock Mechanics', stepTitle: 'Stress' })).not.toBe(a);
    expect(topicKey({ courseId: null, topic: 'Rock Mechanics', stepTitle: 'Stress' })).toBe(topicKey({ courseId: undefined, topic: 'Rock Mechanics', stepTitle: 'Stress' }));
    expect(a).toHaveLength(64);
  });
  it('labels a row for the student', () => {
    expect(topicLabel(' Rock  Mechanics ', 'Stress')).toBe('Rock Mechanics — Stress');
  });
  it('records for Premium only unless the all-students switch is on', () => {
    expect(recordsFor(true, {})).toBe(true);
    expect(recordsFor(false, {})).toBe(false);
    expect(recordsFor(false, { CLASSROOM_MASTERY_RECORD_ALL: 'true' })).toBe(true);
  });
  it('adapts only with the flag AND Premium', () => {
    expect(adaptiveEnabled(true, {})).toBe(false);
    expect(adaptiveEnabled(false, { CLASSROOM_ADAPTIVE_V21: 'true' })).toBe(false);
    expect(adaptiveEnabled(true, { CLASSROOM_ADAPTIVE_V21: 'true' })).toBe(true);
  });
  it('changes the teaching approach, stays encouraging and never labels', () => {
    const hard = guidanceFor('STRUGGLING');
    expect(hard).toMatch(/smaller steps/);
    expect(hard).toMatch(/worked example/);
    expect(hard).toMatch(/checking understanding/);
    expect(hard).toMatch(/off day/);
    const strong = guidanceFor('STRONG');
    expect(strong).toMatch(/first answer the question the student actually asked/);
    expect(strong).toMatch(/do not re-teach the basics/);
    expect(strong).toMatch(/more challenging application or extension/);
    expect(strong).toMatch(/Never repeat the same explanation/);
    expect(strong).toMatch(/apply or extend/);
    for (const g of [hard, strong, guidanceFor('DIFFICULTY')]) {
      expect(g).toMatch(/encouraging/);
      expect(g).toMatch(/Never mention scores/);
      expect(g).toMatch(/never label/);
    }
    expect(guidanceFor('DIFFICULTY')).toBe(hard);
    expect(guidanceFor('NEUTRAL')).toBe('');
  });
});

describe('ClassroomService mastery', () => {
  let service: ClassroomService;
  let db: any;
  const env = { ...process.env };
  const session = { id: 's', userId: 'u', status: 'ACTIVE', mode: 'CLASSROOM', topic: 'Rock Mechanics', courseId: 'c1', outline: [{ id: 'a', title: 'Stress', summary: 'x' }, { id: 'b', title: 'Strain', summary: 'y' }] };
  const free = { isPremium: false, premiumUntil: null, role: 'USER', email: 'a@b.c' };
  const premium = { ...free, isPremium: true, premiumUntil: new Date(Date.now() + 86_400_000) };
  const plan: any = { objectives: [], outline: session.outline, stepIndex: 0, phase: 'ASK' };

  beforeEach(() => {
    db = {
      user: { findUnique: jest.fn() },
      classroomMastery: { findUnique: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
      practiceResult: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    service = new ClassroomService(db, {} as any, {} as any, {} as any);
    delete process.env.CLASSROOM_ADAPTIVE_V21;
    delete process.env.CLASSROOM_MASTERY_RECORD_ALL;
  });
  afterEach(() => { process.env = { ...env }; });

  const record = (score = 1, total = 3, step = 0) => (service as any).recordMastery('u', session, step, score, total);
  const sql = () => String(db.$executeRaw.mock.calls[0][0].join('?'));

  it('records one atomic upsert for a Premium student', async () => {
    db.user.findUnique.mockResolvedValue(premium);
    await record(2, 3);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(sql()).toContain('ON CONFLICT ("userId", "topicKey") DO UPDATE');
    expect(sql()).toContain('"attempts" = "ClassroomMastery"."attempts" + 1');
    const values = db.$executeRaw.mock.calls[0].slice(1);
    expect(values).toContain('u');
    expect(values).toContain(67);
    expect(values).toContain('c1');
    expect(values).toContain(topicKey({ courseId: 'c1', topic: 'Rock Mechanics', stepTitle: 'Stress' }));
  });
  it('does not record for a Free student by default', async () => {
    db.user.findUnique.mockResolvedValue(free);
    await record();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('records for a Free student only when the all-students switch is on', async () => {
    process.env.CLASSROOM_MASTERY_RECORD_ALL = 'true';
    db.user.findUnique.mockResolvedValue(free);
    await record();
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });
  it('starts recording from the moment a Free student upgrades, and stops when Premium ends', async () => {
    db.user.findUnique.mockResolvedValueOnce(free).mockResolvedValueOnce(premium).mockResolvedValueOnce({ ...premium, premiumUntil: new Date(Date.now() - 1000) });
    await record();
    expect(db.$executeRaw).toHaveBeenCalledTimes(0);
    await record();
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    await record();
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });
  it('skips empty check-ins and steps without a title', async () => {
    db.user.findUnique.mockResolvedValue(premium);
    await record(0, 0);
    await record(1, 3, 9);
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });
  it('never fails the attempt when recording fails', async () => {
    db.user.findUnique.mockResolvedValue(premium);
    db.$executeRaw.mockRejectedValue(new Error('db down'));
    await expect(record()).resolves.toBeUndefined();
  });
  it('lists only the student’s own rows and deletes them for real', async () => {
    db.classroomMastery.findMany.mockResolvedValue([{ topicLabel: 't', score: 50, attempts: 2, updatedAt: new Date() }]);
    await service.listMastery('u');
    expect(db.classroomMastery.findMany.mock.calls[0][0].where).toEqual({ userId: 'u' });
    expect(JSON.stringify(db.classroomMastery.findMany.mock.calls[0][0].select)).not.toContain('topicKey');
    db.classroomMastery.deleteMany.mockResolvedValue({ count: 4 });
    await expect(service.clearMastery('u')).resolves.toEqual({ deleted: 6 });
    expect(db.practiceResult.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u' } });
    expect(db.classroomMastery.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u' } });
  });

  describe('adaptive guidance', () => {
    const guidance = () => (service as any).adaptiveGuidance('u', 'c1', 'Rock Mechanics', plan);
    it('is empty and reads nothing while the flag is off, even for Premium with a struggling score', async () => {
      db.user.findUnique.mockResolvedValue(premium);
      db.classroomMastery.findUnique.mockResolvedValue({ score: 30, attempts: 3 });
      expect(await guidance()).toBe('');
      expect(db.user.findUnique).not.toHaveBeenCalled();
      expect(db.classroomMastery.findUnique).not.toHaveBeenCalled();
    });
    it('is empty for a Free student even with the flag on and a struggling score', async () => {
      process.env.CLASSROOM_ADAPTIVE_V21 = 'true';
      db.user.findUnique.mockResolvedValue(free);
      db.classroomMastery.findUnique.mockResolvedValue({ score: 30, attempts: 3 });
      expect(await guidance()).toBe('');
      expect(db.classroomMastery.findUnique).not.toHaveBeenCalled();
    });
    it('is empty for an expired Premium plan', async () => {
      process.env.CLASSROOM_ADAPTIVE_V21 = 'true';
      db.user.findUnique.mockResolvedValue({ ...premium, premiumUntil: new Date(Date.now() - 1000) });
      expect(await guidance()).toBe('');
    });
    it('simplifies for a struggling Premium student and looks up the course-scoped key', async () => {
      process.env.CLASSROOM_ADAPTIVE_V21 = 'true';
      db.user.findUnique.mockResolvedValue(premium);
      db.classroomMastery.findUnique.mockResolvedValue({ score: 50, attempts: 2 });
      expect(await guidance()).toBe(guidanceFor('STRUGGLING'));
      expect(db.classroomMastery.findUnique.mock.calls[0][0].where).toEqual({ userId_topicKey: { userId: 'u', topicKey: topicKey({ courseId: 'c1', topic: 'Rock Mechanics', stepTitle: 'Stress' }) } });
    });
    it('challenges a strong Premium student and stays empty when nothing is known', async () => {
      process.env.CLASSROOM_ADAPTIVE_V21 = 'true';
      db.user.findUnique.mockResolvedValue(premium);
      db.classroomMastery.findUnique.mockResolvedValueOnce({ score: 90, attempts: 2 }).mockResolvedValueOnce(null);
      expect(await guidance()).toBe(guidanceFor('STRONG'));
      expect(await guidance()).toBe('');
    });
    it('does nothing after the final step or without a plan, and fails safe', async () => {
      process.env.CLASSROOM_ADAPTIVE_V21 = 'true';
      db.user.findUnique.mockResolvedValue(premium);
      expect(await (service as any).adaptiveGuidance('u', 'c1', 't', { ...plan, phase: 'FINISH' })).toBe('');
      expect(await (service as any).adaptiveGuidance('u', 'c1', 't', null)).toBe('');
      db.classroomMastery.findUnique.mockRejectedValue(new Error('down'));
      expect(await guidance()).toBe('');
    });
  });

  it('puts the guidance in the tutor prompt only when given', () => {
    const build = (a?: string) => (service as any).buildTutorPrompt('q', [], [], [], null, false, null, a);
    expect(build()).not.toContain('Adaptive guidance');
    expect(build(guidanceFor('STRONG'))).toContain('Adaptive guidance');
  });
});
