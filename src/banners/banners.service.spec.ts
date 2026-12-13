import { BannersService } from './banners.service';

function make(user: unknown, rows: unknown[] = []) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue(user) },
    appBanner: { findMany },
  };
  return { service: new BannersService(prisma as never), findMany };
}

describe('BannersService.activeFor', () => {
  it('asks for ALL and FREE banners for a free student', async () => {
    const { service, findMany } = make({
      isPremium: false,
      role: 'USER',
      email: 'a@b.c',
    });
    await service.activeFor('u1');
    expect(findMany.mock.calls[0][0].where.audience.in).toEqual([
      'ALL',
      'FREE',
    ]);
  });
  it('asks for ALL and PREMIUM banners for a paid student', async () => {
    const { service, findMany } = make({
      isPremium: true,
      premiumUntil: new Date(Date.now() + 86_400_000),
      role: 'USER',
      email: 'a@b.c',
    });
    await service.activeFor('u1');
    expect(findMany.mock.calls[0][0].where.audience.in).toEqual([
      'ALL',
      'PREMIUM',
    ]);
  });
  it('only returns live banners and returns just the public fields', async () => {
    const row = {
      id: 'b1',
      title: 'T',
      message: 'M',
      ctaLabel: null,
      ctaUrl: null,
      audience: 'ALL',
      active: true,
      createdBy: 'admin',
    };
    const { service, findMany } = make(
      { isPremium: false, role: 'USER', email: 'a@b.c' },
      [row],
    );
    const out = await service.activeFor('u1');
    const where = findMany.mock.calls[0][0].where;
    expect(where.active).toBe(true);
    expect(where.OR).toHaveLength(2);
    expect(out).toEqual({
      id: 'b1',
      title: 'T',
      message: 'M',
      ctaLabel: null,
      ctaUrl: null,
    });
  });
  it('returns null when nothing is live', async () => {
    const { service } = make(
      { isPremium: false, role: 'USER', email: 'a@b.c' },
      [],
    );
    expect(await service.activeFor('u1')).toBeNull();
  });
});
