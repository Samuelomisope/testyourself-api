import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../prisma/prisma.service';

export type PushPayload = { title: string; body: string; url?: string; tag?: string };
export type PushKind = 'study' | 'classroom' | 'announcement';

const MAX_DEVICES_PER_USER = 5;
const SEND_TIMEOUT_MS = 10_000;

/** Notification text stays short and generic: it can show on a lock screen. */
export function cleanPayload(payload: PushPayload): PushPayload {
  const url = typeof payload.url === 'string' && payload.url.startsWith('/') && !payload.url.startsWith('//') ? payload.url.slice(0, 200) : '/home';
  return {
    title: String(payload.title || 'UniLib').slice(0, 60),
    body: String(payload.body || '').slice(0, 160),
    url,
    tag: payload.tag ? String(payload.tag).slice(0, 40) : undefined,
  };
}

/** Nothing is sent between 22:00 and 07:00 in Lagos (UTC+1, no daylight saving). */
export function isQuietHours(now: Date): boolean {
  const hour = (now.getUTCHours() + 1) % 24;
  return hour >= 22 || hour < 7;
}

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private enabled = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (!publicKey || !privateKey) {
      this.logger.warn('Push notifications are off: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set');
      return;
    }
    try {
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:unilibng@gmail.com', publicKey, privateKey);
      this.enabled = true;
    } catch (error) {
      this.logger.error(`Push notifications are off: invalid VAPID keys (${(error as Error).message})`);
    }
  }

  isEnabled() {
    return this.enabled;
  }

  publicKey() {
    return this.enabled ? process.env.VAPID_PUBLIC_KEY ?? null : null;
  }

  async subscribe(userId: string, input: { endpoint: string; p256dh: string; auth: string; userAgent?: string }) {
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: { userId, endpoint: input.endpoint, p256dh: input.p256dh, auth: input.auth, userAgent: input.userAgent?.slice(0, 200) },
      update: { userId, p256dh: input.p256dh, auth: input.auth, userAgent: input.userAgent?.slice(0, 200) },
    });
    // Keep the newest few devices per student.
    const all = await this.prisma.pushSubscription.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    const extra = all.slice(MAX_DEVICES_PER_USER).map((s) => s.id);
    if (extra.length) await this.prisma.pushSubscription.deleteMany({ where: { id: { in: extra } } });
    return { subscribed: true };
  }

  async unsubscribe(userId: string, endpoint: string) {
    await this.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    return { subscribed: false };
  }

  async getPrefs(userId: string) {
    const [user, devices] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { pushStudyReminders: true, pushClassroomReminders: true, pushAnnouncements: true } }),
      this.prisma.pushSubscription.count({ where: { userId } }),
    ]);
    return {
      devices,
      studyReminders: user?.pushStudyReminders ?? true,
      classroomReminders: user?.pushClassroomReminders ?? true,
      announcements: user?.pushAnnouncements ?? true,
    };
  }

  async setPrefs(userId: string, prefs: { studyReminders?: boolean; classroomReminders?: boolean; announcements?: boolean }) {
    const data: Record<string, boolean> = {};
    if (typeof prefs.studyReminders === 'boolean') data.pushStudyReminders = prefs.studyReminders;
    if (typeof prefs.classroomReminders === 'boolean') data.pushClassroomReminders = prefs.classroomReminders;
    if (typeof prefs.announcements === 'boolean') data.pushAnnouncements = prefs.announcements;
    if (Object.keys(data).length) await this.prisma.user.update({ where: { id: userId }, data });
    return this.getPrefs(userId);
  }

  /** Sends to every device the student turned on. Returns how many devices accepted it. */
  async sendToUser(userId: string, payload: PushPayload): Promise<number> {
    if (!this.enabled) return 0;
    const subs = await this.prisma.pushSubscription.findMany({ where: { userId } });
    if (!subs.length) return 0;
    const body = JSON.stringify(cleanPayload(payload));
    let delivered = 0;
    for (const sub of subs) {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, { TTL: 60 * 60 * 12, timeout: SEND_TIMEOUT_MS });
        delivered++;
        await this.prisma.pushSubscription.update({ where: { id: sub.id }, data: { lastSentAt: new Date() } });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          // The phone or browser removed this subscription: forget it.
          await this.prisma.pushSubscription.deleteMany({ where: { id: sub.id } });
        } else {
          this.logger.warn(`Push send failed (${status ?? 'no status'}): ${(error as Error).message}`);
        }
      }
    }
    return delivered;
  }

  /** Admin announcement to everyone who has devices and left announcements on. */
  async announce(payload: PushPayload): Promise<{ users: number; delivered: number }> {
    if (!this.enabled) return { users: 0, delivered: 0 };
    const users = (await this.prisma.user.findMany({
      where: { isBanned: false, pushAnnouncements: true, pushSubscriptions: { some: {} } },
      select: { id: true },
    })) as Array<{ id: string }>;
    let delivered = 0;
    for (const user of users) delivered += await this.sendToUser(user.id, payload);
    return { users: users.length, delivered };
  }
}
