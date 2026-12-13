import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { hasPremiumAccess, PREMIUM_SELECT } from '../common/premium-access';
import { BannerInput, cleanBannerInput } from './banner-input';

type BannerRow = {
  id: string;
  title: string;
  message: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  audience: string;
  startsAt: Date;
  endsAt: Date | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class BannersService {
  constructor(private prisma: PrismaService) {}

  /** The newest banner this student should see right now, or null. A failure never reaches the student's page. */
  async activeFor(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PREMIUM_SELECT,
    });
    const audiences = hasPremiumAccess(user)
      ? ['ALL', 'PREMIUM']
      : ['ALL', 'FREE'];
    const now = new Date();
    const rows = (await this.prisma.appBanner.findMany({
      where: {
        active: true,
        startsAt: { lte: now },
        audience: { in: audiences },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 1,
    })) as BannerRow[];
    const b = rows[0];
    if (!b) return null;
    return {
      id: b.id,
      title: b.title,
      message: b.message,
      ctaLabel: b.ctaLabel,
      ctaUrl: b.ctaUrl,
    };
  }

  async list() {
    return (await this.prisma.appBanner.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    })) as BannerRow[];
  }

  async create(input: BannerInput, adminId?: string) {
    const data = cleanBannerInput(input, true);
    return this.prisma.appBanner.create({
      data: { ...data, createdBy: adminId ?? null } as never,
    });
  }

  async update(id: string, input: BannerInput) {
    const data = cleanBannerInput(input, false);
    const found = await this.prisma.appBanner.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Banner not found.');
    return this.prisma.appBanner.update({ where: { id }, data: data as never });
  }

  async remove(id: string) {
    const found = await this.prisma.appBanner.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Banner not found.');
    await this.prisma.appBanner.delete({ where: { id } });
    return { deleted: true };
  }
}
