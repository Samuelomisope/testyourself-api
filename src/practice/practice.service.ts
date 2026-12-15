import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { checkResult } from './practice-results';

@Injectable()
export class PracticeService {
  constructor(private readonly prisma: PrismaService) {}

  async saveResult(userId: string, body: unknown) {
    const checked = checkResult(body);
    if (typeof checked === 'string') throw new BadRequestException(checked);
    const material = await this.prisma.studyMaterial.findFirst({
      where: {
        id: checked.materialId,
        isDeleted: false,
        OR: [{ isPublic: true }, { userId }],
      },
      select: { id: true },
    });
    if (!material) throw new NotFoundException('That paper was not found.');

    let courseCode: string | null = null;
    let topics = checked.topics;
    if (checked.planId) {
      const plan = await this.prisma.studyPlan.findFirst({
        where: { id: checked.planId, userId },
        select: { meta: true },
      });
      if (!plan) throw new NotFoundException('Study plan not found.');
      const meta = (
        plan.meta && typeof plan.meta === 'object' ? plan.meta : {}
      ) as { courseCode?: string | null; topics?: Array<{ id: string }> };
      const known = new Set((meta.topics ?? []).map((t) => t.id));
      topics = topics.filter((t) => known.has(t.topicId)); // tags the plan does not know are dropped
      courseCode = meta.courseCode?.slice(0, 20) ?? null;
    } else topics = [];

    const row = await this.prisma.practiceResult.create({
      data: {
        userId,
        materialId: checked.materialId,
        planId: checked.planId,
        courseCode,
        score: checked.score,
        total: checked.total,
        topics: topics.length ? (topics as never) : undefined,
      },
      select: { id: true },
    });
    return { saved: true, id: row.id };
  }
}
