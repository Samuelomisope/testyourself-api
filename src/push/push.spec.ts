jest.mock('@prisma/client', () => ({ PrismaClient: class {}, Prisma: {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('web-push', () => ({ setVapidDetails: jest.fn(), sendNotification: jest.fn() }));

import * as webpush from 'web-push';
import { BadRequestException } from '@nestjs/common';
import { cleanPayload, isQuietHours, PushService } from './push.service';
import { classroomMessage, PushReminderService, studyMessage } from './push-reminder.service';
import { parseSubscription } from './push.controller';

const send = webpush.sendNotification as unknown as jest.Mock;

function makePrisma(over: any = {}): any {
  return {
    pushSubscription: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn(), update: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    user: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    classroomSession: { groupBy: jest.fn().mockResolvedValue([]) },
    ...over,
  };
}
function enabledService(prisma: any) {
  process.env.VAPID_PUBLIC_KEY = 'pub';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  const s = new PushService(prisma);
  s.onModuleInit();
  return s;
}

describe('payload and quiet hours', () => {
  it('shortens text and only allows in-app paths', () => {
    const p = cleanPayload({ title: 'x'.repeat(200), body: 'y'.repeat(500), url: 'https://evil.example/x' });
    expect(p.title.length).toBe(60);
    expect(p.body.length).toBe(160);
    expect(p.url).toBe('/home');
    expect(cleanPayload({ title: 't', body: 'b', url: '//evil.example' }).url).toBe('/home');
    expect(cleanPayload({ title: 't', body: 'b', url: '/flashcards' }).url).toBe('/flashcards');
  });
  it('is quiet from 22:00 to 07:00 Lagos time', () => {
    expect(isQuietHours(new Date('2026-12-03T21:00:00Z'))).toBe(true); // 22:00 Lagos
    expect(isQuietHours(new Date('2026-12-03T05:59:00Z'))).toBe(true); // 06:59 Lagos
    expect(isQuietHours(new Date('2026-12-03T06:00:00Z'))).toBe(false); // 07:00 Lagos
    expect(isQuietHours(new Date('2026-12-03T17:15:00Z'))).toBe(false); // 18:15 Lagos
  });
});

describe('subscription validation', () => {
  it('accepts a normal subscription', () => {
    expect(parseSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'a', auth: 'b' } })).toEqual({ endpoint: 'https://fcm.googleapis.com/x', p256dh: 'a', auth: 'b' });
  });
  it.each([
    [{ endpoint: 'http://insecure', keys: { p256dh: 'a', auth: 'b' } }],
    [{ endpoint: 'https://ok', keys: { p256dh: '', auth: 'b' } }],
    [{ endpoint: 'https://ok' }],
    [{ endpoint: 'https://' + 'a'.repeat(3000), keys: { p256dh: 'a', auth: 'b' } }],
  ])('rejects %j', (body) => {
    expect(() => parseSubscription(body as any)).toThrow(BadRequestException);
  });
});

describe('PushService', () => {
  beforeEach(() => send.mockReset());

  it('is off without VAPID keys', async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    const s = new PushService(makePrisma());
    s.onModuleInit();
    expect(s.isEnabled()).toBe(false);
    expect(await s.sendToUser('u1', { title: 't', body: 'b' })).toBe(0);
  });

  it('keeps only the newest devices per student', async () => {
    const prisma = makePrisma();
    prisma.pushSubscription.findMany.mockResolvedValue(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id })));
    await enabledService(prisma).subscribe('u1', { endpoint: 'https://x', p256dh: 'p', auth: 'a' });
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['f', 'g'] } } });
  });

  it('removes a subscription the phone has dropped (410) and keeps others', async () => {
    const prisma = makePrisma();
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://gone', p256dh: 'p', auth: 'a' },
      { id: 's2', endpoint: 'https://ok', p256dh: 'p', auth: 'a' },
    ]);
    send.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 })).mockResolvedValueOnce({});
    const delivered = await enabledService(prisma).sendToUser('u1', { title: 't', body: 'b' });
    expect(delivered).toBe(1);
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  it('keeps a subscription after a temporary failure', async () => {
    const prisma = makePrisma();
    prisma.pushSubscription.findMany.mockResolvedValue([{ id: 's1', endpoint: 'https://x', p256dh: 'p', auth: 'a' }]);
    send.mockRejectedValueOnce(Object.assign(new Error('timeout'), { statusCode: 500 }));
    expect(await enabledService(prisma).sendToUser('u1', { title: 't', body: 'b' })).toBe(0);
    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('only updates the switches that were sent', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ pushStudyReminders: false, pushClassroomReminders: true, pushAnnouncements: true });
    const out = await enabledService(prisma).setPrefs('u1', { studyReminders: false, announcements: 'yes' as any });
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { pushStudyReminders: false } });
    expect(out.studyReminders).toBe(false);
  });
});

describe('daily push reminders', () => {
  const noon = new Date('2026-12-03T17:15:00Z'); // 18:15 Lagos
  function setup(work: Array<[string, any]>, opts: { push?: any } = {}) {
    const prisma = makePrisma();
    const study: any = { collectWork: jest.fn().mockResolvedValue(new Map(work)) };
    const push: any = { isEnabled: () => true, sendToUser: jest.fn().mockResolvedValue(1), ...opts.push };
    return { prisma, study, push, service: new PushReminderService(prisma, study, push) };
  }

  it('writes short generic messages', () => {
    expect(studyMessage({ planRemaining: 3, dueCards: 12 })).toMatchObject({ body: "3 tasks left in today's study plan and 12 flashcards due for review", url: '/study-plan' });
    expect(studyMessage({ planRemaining: 0, dueCards: 1 })).toMatchObject({ body: '1 flashcard due for review', url: '/flashcards' });
    expect(classroomMessage.body).not.toMatch(/lecture|topic/i);
  });

  it('does nothing in quiet hours', async () => {
    const { service, study } = setup([]);
    expect(await service.run(new Date('2026-12-03T22:30:00Z'))).toEqual({ study: 0, classroom: 0 });
    expect(study.collectWork).not.toHaveBeenCalled();
  });

  it('filters opt-outs, banned, active, already-notified and no-device users in the query', async () => {
    const { service, prisma } = setup([['u1', { userId: 'u1', planRemaining: 2, dueCards: 0 }]]);
    await service.run(noon);
    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(where.pushStudyReminders).toBe(true);
    expect(where.isBanned).toBe(false);
    expect(where.pushSubscriptions).toEqual({ some: {} });
    expect(where.lastActiveAt.lt).toBeInstanceOf(Date);
    expect(where.OR).toHaveLength(2);
  });

  it('sends one study push, records the time first, and skips the classroom nudge for that student', async () => {
    const { service, prisma, push } = setup([['u1', { userId: 'u1', planRemaining: 2, dueCards: 5 }]]);
    const order: string[] = [];
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'u1' }]);
    prisma.user.update.mockImplementation(async () => { order.push('record'); });
    push.sendToUser.mockImplementation(async () => { order.push('send'); return 1; });
    prisma.classroomSession.groupBy.mockResolvedValue([{ userId: 'u1' }]);
    const out = await service.run(noon);
    expect(out).toEqual({ study: 1, classroom: 0 });
    expect(order).toEqual(['record', 'send']);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });

  it('nudges students with an unfinished lesson who have no study work', async () => {
    const { service, prisma, push } = setup([]);
    prisma.classroomSession.groupBy.mockResolvedValue([{ userId: 'u9' }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'u9' }]);
    const out = await service.run(noon);
    expect(out).toEqual({ study: 0, classroom: 1 });
    expect(push.sendToUser).toHaveBeenCalledWith('u9', expect.objectContaining({ url: '/classroom' }));
    expect(prisma.user.findMany.mock.calls[0][0].where.pushClassroomReminders).toBe(true);
  });

  it('a failure for one student is contained', async () => {
    const { service, prisma, push } = setup([['u1', { userId: 'u1', planRemaining: 1, dueCards: 0 }]]);
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'u1' }]);
    push.sendToUser.mockRejectedValue(new Error('boom'));
    await expect(service.run(noon)).resolves.toEqual({ study: 0, classroom: 0 });
  });
});
