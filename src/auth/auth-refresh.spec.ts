jest.mock('@prisma/client', () => ({ PrismaClient: class {}, Prisma: {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('resend', () => ({ Resend: class {} }));
jest.mock('google-auth-library', () => ({ OAuth2Client: class {} }));

import { UnauthorizedException } from '@nestjs/common';
import { AuthService, REUSE_GRACE_MS } from './auth.service';

const future = new Date(Date.now() + 86_400_000);

function build(stored: any) {
  const prisma: any = {
    refreshToken: {
      findUnique: jest.fn().mockResolvedValue(stored),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(),
    },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'u1', email: 'a@x.com', isBanned: false }),
    },
  };
  const jwt: any = {
    verify: jest.fn().mockReturnValue({ sub: 'u1' }),
    sign: jest.fn().mockReturnValue('new-token'),
  };
  const svc: any = new AuthService(prisma, jwt, {} as any);
  svc.updateStreak = jest.fn().mockResolvedValue(undefined);
  return { svc, prisma };
}
const row = (over: any = {}) => ({
  id: 't1',
  userId: 'u1',
  familyId: 'fam',
  revokedAt: null,
  rotatedAt: null,
  expiresAt: future,
  deviceInfo: 'd',
  ...over,
});

describe('refresh token rotation and reuse detection', () => {
  it('rotates inside the same family and marks the old token rotated', async () => {
    const { svc, prisma } = build(row());
    await svc.refreshAccessToken('old');
    const rotate = prisma.refreshToken.updateMany.mock.calls[0][0];
    expect(rotate.where).toMatchObject({ id: 't1', revokedAt: null });
    expect(rotate.data.rotatedAt).toBeInstanceOf(Date);
    expect(prisma.refreshToken.create.mock.calls[0][0].data.familyId).toBe(
      'fam',
    );
  });

  it('a token with no family (issued before this change) starts a new family when rotated', async () => {
    const { svc, prisma } = build(row({ familyId: null }));
    await svc.refreshAccessToken('old');
    expect(
      typeof prisma.refreshToken.create.mock.calls[0][0].data.familyId,
    ).toBe('string');
  });

  it('a rotated token shown again after the grace window ends the whole family', async () => {
    const { svc, prisma } = build(
      row({
        revokedAt: new Date(),
        rotatedAt: new Date(Date.now() - REUSE_GRACE_MS - 1000),
      }),
    );
    await expect(svc.refreshAccessToken('old')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'fam', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('a retry inside the grace window fails but does not end other sessions', async () => {
    const { svc, prisma } = build(
      row({ revokedAt: new Date(), rotatedAt: new Date(Date.now() - 2000) }),
    );
    await expect(svc.refreshAccessToken('old')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('a token revoked by logout (never rotated) is refused without ending anything else', async () => {
    const { svc, prisma } = build(row({ revokedAt: new Date() }));
    await expect(svc.refreshAccessToken('old')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("refuses unknown, expired and other users' tokens", async () => {
    await expect(
      build(null).svc.refreshAccessToken('x'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      build(
        row({ expiresAt: new Date(Date.now() - 1000) }),
      ).svc.refreshAccessToken('x'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      build(row({ userId: 'other' })).svc.refreshAccessToken('x'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
