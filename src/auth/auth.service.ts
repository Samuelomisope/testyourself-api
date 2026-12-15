import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OAuth2Client } from 'google-auth-library';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { Logger } from '@nestjs/common';

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
/** A rotated token shown again inside this window is a retry from a bad network, not theft. */
export const REUSE_GRACE_MS = 10_000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  private googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private emailService: EmailService,
  ) {}

  private readonly logger = new Logger(AuthService.name);

  async loginWithGoogle(idToken: string, deviceInfo?: string) {
    const ticket = await this.googleClient.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.email || payload.email_verified !== true) {
      throw new UnauthorizedException('Invalid Google token');
    }

    const { sub: googleId, email, name, picture } = payload;

    let user = await this.prisma.user.findUnique({ where: { googleId } });

    if (!user) {
      user = await this.prisma.user.findUnique({ where: { email } });
      if (user) {
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { googleId },
        });
      }
    }

    if (!user) {
      user = await this.prisma.user.create({
        data: { googleId, email, displayName: name || email.split('@')[0], photoURL: picture },
      });
      // Only for a brand-new account, and never allowed to slow down or break sign-in.
      void this.emailService.sendWelcomeEmail(user.email, user.displayName).catch((error: Error) => this.logger.warn(`Welcome email not sent: ${error.message}`));
    }
    if (user.isBanned) throw new UnauthorizedException('This account is unavailable.');

    await this.updateStreak(user.id); 
    return this.issueTokens(user, deviceInfo);
  }

  private async issueTokens(user: { id: string; email: string }, deviceInfo?: string, familyId?: string) {
    const accessToken = this.jwtService.sign(
      { sub: user.id, email: user.email },
      { expiresIn: '15m' },
    );
    const refreshToken = this.jwtService.sign(
      { sub: user.id, jti: randomUUID() },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '30d' },
    );

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
        deviceInfo,
        familyId: familyId ?? randomUUID(),
      },
    });

    return { accessToken, refreshToken, user };
  }

  async refreshAccessToken(refreshToken: string, deviceInfo?: string) {
    let payload: { sub: string };
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const tokenHash = hashToken(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });

    if (!stored || stored.userId !== payload.sub) throw new UnauthorizedException('Session revoked or expired');
    if (stored.rotatedAt) {
      // This token was already exchanged for a newer one. Outside the grace window, someone other than the browser that
      // rotated it is using it, so every session that came from the same sign-in is ended.
      if (stored.familyId && Date.now() - stored.rotatedAt.getTime() > REUSE_GRACE_MS) {
        const ended = await this.prisma.refreshToken.updateMany({
          where: { familyId: stored.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        this.logger.warn(`Refresh token reuse detected for user ${stored.userId}; ended ${ended.count} session(s).`);
      }
      throw new UnauthorizedException('Session revoked or expired');
    }
    if (stored.revokedAt || stored.expiresAt < new Date()) throw new UnauthorizedException('Session revoked or expired');

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) throw new UnauthorizedException('User not found');
    if (user.isBanned) throw new UnauthorizedException('This account is unavailable.');

    const revoked = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date(), rotatedAt: new Date() },
    });
    if (revoked.count !== 1) throw new UnauthorizedException('Session revoked or expired');
    const tokens = await this.issueTokens(user, deviceInfo ?? stored.deviceInfo ?? undefined, stored.familyId ?? undefined);
    await this.updateStreak(user.id);
    return tokens;
  }

  /** Revoke a single refresh token — used on logout. */
  async revokeRefreshToken(refreshToken: string) {
    const tokenHash = hashToken(refreshToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoke every active session for a user — used for password reset, ban, force-logout. */
  async revokeAllSessionsForUser(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** List active (non-revoked, non-expired) sessions for a user — feeds an "Active Sessions" UI. */
  async listActiveSessions(userId: string) {
    return this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, issuedAt: true, expiresAt: true, deviceInfo: true },
      orderBy: { issuedAt: 'desc' },
    });
  }

  async becomeWriter(userId: string, penName: string, bio?: string, avatarUrl?: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        isWriter: true,
        penName,
        writerBio: bio,
        writerAvatarUrl: avatarUrl,
        becameWriterAt: new Date(),
      },
    });
  }

  private async updateStreak(userId: string) {
  const user = await this.prisma.user.findUnique({ where: { id: userId } });
  if (!user) return;

  const now = new Date();
  const last = new Date(user.lastActiveAt);
  const isSameDay = now.toDateString() === last.toDateString();

  if (isSameDay) {
    // Already counted today — just refresh lastActiveAt
    await this.prisma.user.update({
      where: { id: userId },
      data: { lastActiveAt: now },
    });
    return;
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isConsecutiveDay = yesterday.toDateString() === last.toDateString();

  await this.prisma.user.update({
    where: { id: userId },
    data: {
      streakCount: isConsecutiveDay ? user.streakCount + 1 : 1,
      lastActiveAt: now,
    },
  });
}
}
