import { BadRequestException, Body, Controller, Get, Headers, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../common/decorators/current-user.decorator';
import { PushService } from './push.service';

type SubscribeBody = { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };

export function parseSubscription(body: SubscribeBody) {
  const { endpoint, keys } = body ?? {};
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint) || endpoint.length > 2048) throw new BadRequestException('Invalid subscription endpoint');
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !p256dh || !auth || p256dh.length > 256 || auth.length > 256) {
    throw new BadRequestException('Invalid subscription keys');
  }
  return { endpoint, p256dh, auth };
}

@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('config')
  @UseGuards(JwtAuthGuard)
  config() {
    return { enabled: this.push.isEnabled(), publicKey: this.push.publicKey() };
  }

  @Post('subscribe')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribe(@CurrentUser() user: AuthUser, @Body() body: SubscribeBody, @Headers('user-agent') userAgent?: string) {
    if (!this.push.isEnabled()) throw new BadRequestException('Notifications are not available right now');
    return this.push.subscribe(user.sub, { ...parseSubscription(body), userAgent });
  }

  @Post('unsubscribe')
  @UseGuards(JwtAuthGuard)
  unsubscribe(@CurrentUser() user: AuthUser, @Body() body: { endpoint?: unknown }) {
    if (typeof body?.endpoint !== 'string') throw new BadRequestException('Missing endpoint');
    return this.push.unsubscribe(user.sub, body.endpoint);
  }

  @Get('prefs')
  @UseGuards(JwtAuthGuard)
  prefs(@CurrentUser() user: AuthUser) {
    return this.push.getPrefs(user.sub);
  }

  @Patch('prefs')
  @UseGuards(JwtAuthGuard)
  setPrefs(@CurrentUser() user: AuthUser, @Body() body: { studyReminders?: boolean; classroomReminders?: boolean; announcements?: boolean }) {
    return this.push.setPrefs(user.sub, body ?? {});
  }

  @Post('test')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  async test(@CurrentUser() user: AuthUser) {
    const delivered = await this.push.sendToUser(user.sub, { title: 'UniLib', body: 'Notifications are on. You will get study reminders here.', url: '/home', tag: 'test' });
    return { delivered };
  }

  @Post('announce')
  @UseGuards(JwtAuthGuard, AdminGuard)
  announce(@Body() body: { title?: string; body?: string; url?: string }) {
    if (!body?.title || !body?.body) throw new BadRequestException('title and body are required');
    return this.push.announce({ title: body.title, body: body.body, url: body.url, tag: 'announcement' });
  }
}
