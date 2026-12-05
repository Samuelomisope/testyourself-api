import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { StudyReminderService, type ReminderCandidate } from '../email/study-reminder.service';
import { PushService, isQuietHours } from './push.service';

const MIN_GAP_MS = 20 * 60 * 60 * 1000; // at most one reminder push a day
const RECENTLY_ACTIVE_MS = 6 * 60 * 60 * 1000; // someone who studied this afternoon does not need a nudge
const LESSON_IDLE_MIN_MS = 24 * 60 * 60 * 1000;
const LESSON_IDLE_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export function pushCap(): number {
  const value = Number(process.env.PUSH_REMINDER_DAILY_CAP);
  return Number.isInteger(value) && value > 0 ? value : 1000;
}

/** Short and generic on purpose: it can appear on a locked screen. */
export function studyMessage(c: Pick<ReminderCandidate, 'planRemaining' | 'dueCards'>) {
  const parts: string[] = [];
  if (c.planRemaining > 0) parts.push(`${c.planRemaining} ${c.planRemaining === 1 ? 'task' : 'tasks'} left in today's study plan`);
  if (c.dueCards > 0) parts.push(`${c.dueCards} ${c.dueCards === 1 ? 'flashcard' : 'flashcards'} due for review`);
  const url = c.planRemaining > 0 ? '/study-plan' : '/flashcards';
  return { title: 'Time to study', body: parts.join(' and '), url, tag: 'study-reminder' };
}

export const classroomMessage = { title: 'Your lesson is waiting', body: 'You have an unfinished lesson in Classroom. Pick up where you left off.', url: '/classroom', tag: 'classroom-reminder' };

@Injectable()
export class PushReminderService {
  private readonly logger = new Logger(PushReminderService.name);

  constructor(private readonly prisma: PrismaService, private readonly study: StudyReminderService, private readonly push: PushService) {}

  // Five minutes after the daily reminder email, so the database wakes once for both.
  @Cron('15 18 * * *', { timeZone: 'Africa/Lagos' })
  async sendDailyPushReminders() {
    if (process.env.PUSH_REMINDERS_ENABLED === 'false' || !this.push.isEnabled()) return;
    try {
      const sent = await this.run(new Date());
      this.logger.log(`Push reminders: ${sent.study} study, ${sent.classroom} classroom`);
    } catch (error) {
      this.logger.error(`Push reminder run failed: ${(error as Error).message}`);
    }
  }

  async run(now: Date): Promise<{ study: number; classroom: number }> {
    if (isQuietHours(now)) return { study: 0, classroom: 0 };
    const work = await this.study.collectWork(now);
    const baseWhere = {
      isBanned: false,
      lastActiveAt: { lt: new Date(now.getTime() - RECENTLY_ACTIVE_MS) },
      pushSubscriptions: { some: {} },
      OR: [{ lastPushReminderAt: null }, { lastPushReminderAt: { lt: new Date(now.getTime() - MIN_GAP_MS) } }],
    };

    let remaining = pushCap();
    const handled = new Set<string>();
    let study = 0;
    if (work.size) {
      const users = (await this.prisma.user.findMany({ where: { ...baseWhere, id: { in: [...work.keys()] }, pushStudyReminders: true }, select: { id: true } })) as Array<{ id: string }>;
      const ranked = users.map((u) => work.get(u.id)!).filter(Boolean).sort((a, b) => b.planRemaining + b.dueCards - (a.planRemaining + a.dueCards)).slice(0, remaining);
      for (const candidate of ranked) {
        handled.add(candidate.userId);
        if (await this.sendOne(candidate.userId, studyMessage(candidate), now)) study++;
      }
      remaining -= ranked.length;
    }

    // Students with no study task today but an unfinished lesson from 1 to 7 days ago.
    let classroom = 0;
    if (remaining > 0) {
      const idle = await this.prisma.classroomSession.groupBy({
        by: ['userId'],
        where: { status: 'ACTIVE', updatedAt: { lt: new Date(now.getTime() - LESSON_IDLE_MIN_MS), gt: new Date(now.getTime() - LESSON_IDLE_MAX_MS) } },
      });
      const ids = idle.map((r) => r.userId).filter((id) => !handled.has(id));
      if (ids.length) {
        const users = (await this.prisma.user.findMany({ where: { ...baseWhere, id: { in: ids }, pushClassroomReminders: true }, select: { id: true }, take: remaining })) as Array<{ id: string }>;
        for (const user of users) if (await this.sendOne(user.id, classroomMessage, now)) classroom++;
      }
    }
    return { study, classroom };
  }

  private async sendOne(userId: string, message: ReturnType<typeof studyMessage>, now: Date): Promise<boolean> {
    try {
      // Record first: if sending then fails we skip the person today rather than risk notifying twice.
      await this.prisma.user.update({ where: { id: userId }, data: { lastPushReminderAt: now } });
      return (await this.push.sendToUser(userId, message)) > 0;
    } catch (error) {
      this.logger.warn(`Push reminder failed for a user: ${(error as Error).message}`);
      return false;
    }
  }
}
