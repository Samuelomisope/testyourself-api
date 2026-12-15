import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PracticeService } from './practice.service';

const M = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';

describe('PracticeService', () => {
  let prisma: any;
  let svc: PracticeService;
  beforeEach(() => {
    prisma = {
      studyMaterial: { findFirst: jest.fn().mockResolvedValue({ id: M }) },
      studyPlan: {
        findFirst: jest
          .fn()
          .mockResolvedValue({
            meta: { courseCode: 'MME 311', topics: [{ id: 'a' }] },
          }),
      },
      practiceResult: { create: jest.fn().mockResolvedValue({ id: 'r1' }) },
    };
    svc = new PracticeService(prisma);
  });

  it('saves a plan result, dropping tags the plan does not know', async () => {
    await svc.saveResult('u', {
      materialId: M,
      planId: P,
      score: 4,
      total: 10,
      topics: [
        { topicId: 'a', correct: 2, asked: 5 },
        { topicId: 'zzz', correct: 2, asked: 5 },
      ],
    });
    const data = prisma.practiceResult.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      userId: 'u',
      planId: P,
      courseCode: 'MME 311',
      score: 4,
      total: 10,
    });
    expect(data.topics).toEqual([{ topicId: 'a', correct: 2, asked: 5 }]);
    expect(prisma.studyPlan.findFirst).toHaveBeenCalledWith({
      where: { id: P, userId: 'u' },
      select: { meta: true },
    });
  });
  it('stores paper-only results without topics', async () => {
    await svc.saveResult('u', {
      materialId: M,
      score: 4,
      total: 10,
      topics: [{ topicId: 'a', correct: 1, asked: 1 }],
    });
    const data = prisma.practiceResult.create.mock.calls[0][0].data;
    expect(data.planId).toBeNull();
    expect(data.topics).toBeUndefined();
  });
  it("rejects bad numbers, unseen papers and other people's plans", async () => {
    await expect(
      svc.saveResult('u', { materialId: M, score: 9, total: 2 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.studyMaterial.findFirst.mockResolvedValue(null);
    await expect(
      svc.saveResult('u', { materialId: M, score: 1, total: 2 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.studyMaterial.findFirst.mockResolvedValue({ id: M });
    prisma.studyPlan.findFirst.mockResolvedValue(null);
    await expect(
      svc.saveResult('u', { materialId: M, planId: P, score: 1, total: 2 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.practiceResult.create).not.toHaveBeenCalled();
  });
});
