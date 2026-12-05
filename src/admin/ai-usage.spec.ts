jest.mock('@prisma/client', () => ({ PrismaClient: class {}, Prisma: {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { costNgn, parsePricing } from './ai-pricing';
import { AiUsageService } from './ai-usage.service';
import { aiUsageContext, featureFromPath, recordAiUsage, setAiUsageSink } from '../provider/ai-usage-context';

const PRICING = JSON.stringify({ usdToNgn: 1500, models: { 'm1': { in: 0.15, out: 0.6 }, bad: { in: 'x', out: 1 } }, voicePerMillionChars: 22 });

describe('pricing', () => {
  it('ignores missing, broken or incomplete prices', () => {
    expect(parsePricing(undefined).usdToNgn).toBe(0);
    expect(parsePricing('not json').models).toEqual({});
    expect(Object.keys(parsePricing(PRICING).models)).toEqual(['m1']);
  });
  it('prices text and voice in naira, and refuses to guess', () => {
    const p = parsePricing(PRICING);
    expect(costNgn(p, { model: 'm1', task: 'generate', inputTokens: 1_000_000, outputTokens: 1_000_000, chars: 0 })).toBeCloseTo((0.15 + 0.6) * 1500);
    expect(costNgn(p, { model: 'tts', task: 'speech', inputTokens: 0, outputTokens: 0, chars: 1_000_000 })).toBeCloseTo(22 * 1500);
    expect(costNgn(p, { model: 'unknown', task: 'generate', inputTokens: 5, outputTokens: 5, chars: 0 })).toBeNull();
    expect(costNgn(parsePricing('{"models":{"m1":{"in":1,"out":1}}}'), { model: 'm1', task: 'generate', inputTokens: 5, outputTokens: 5, chars: 0 })).toBeNull();
  });
});

describe('feature and context', () => {
  it('uses the first path segment', () => {
    expect(featureFromPath('/classroom/sessions/abc?x=1')).toBe('classroom');
    expect(featureFromPath('/ai/explain')).toBe('ai');
    expect(featureFromPath(undefined)).toBe('other');
  });
  it('attaches the request context to a recorded call', () => {
    const seen: any[] = [];
    setAiUsageSink((r, c) => seen.push([r, c]));
    aiUsageContext.run({ userId: 'u1', feature: 'ai' }, () => recordAiUsage({ task: 'generate', provider: 'groq', model: 'm1', inputTokens: 10, outputTokens: 5 }));
    recordAiUsage({ task: 'generate', provider: 'groq', model: 'm1' });
    setAiUsageSink(null);
    expect(seen[0][1]).toEqual({ userId: 'u1', feature: 'ai' });
    expect(seen[1][1]).toBeUndefined();
  });
});

describe('AiUsageService', () => {
  function make(over: any = {}) {
    const db: any = { aiUsageEvent: { createMany: jest.fn().mockResolvedValue({}) }, $queryRaw: jest.fn(), user: { findMany: jest.fn().mockResolvedValue([]) }, ...over };
    return { db, service: new AiUsageService(db) };
  }
  afterEach(() => { delete process.env.AI_PRICING_JSON; delete process.env.PREMIUM_PRICE_NGN; });

  it('buffers calls and saves them in one batch, attributed to the request user', async () => {
    const { db, service } = make();
    service.record({ task: 'generate', provider: 'groq', model: 'm1', inputTokens: 100, outputTokens: 50 }, { userId: 'u1', feature: 'classroom' });
    service.record({ task: 'speech', provider: 'groq', model: 'tts', chars: 80, userId: 'u2' });
    expect(db.aiUsageEvent.createMany).not.toHaveBeenCalled();
    await service.flush();
    const data = db.aiUsageEvent.createMany.mock.calls[0][0].data;
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({ userId: 'u1', feature: 'classroom', inputTokens: 100 });
    expect(data[1]).toMatchObject({ userId: 'u2', feature: 'background', chars: 80 });
  });

  it('a failed save never throws', async () => {
    const { service } = make({ aiUsageEvent: { createMany: jest.fn().mockRejectedValue(new Error('db down')) } });
    service.record({ task: 'generate', provider: 'groq', model: 'm1' });
    await expect(service.flush()).resolves.toBeUndefined();
  });

  it('only accepts the supported windows', () => {
    expect(AiUsageService.window('7')).toBe(7);
    expect(AiUsageService.window('999')).toBe(30);
  });

  it('reports cost per feature and premium vs free, and flags unpriced models', async () => {
    process.env.AI_PRICING_JSON = PRICING;
    process.env.PREMIUM_PRICE_NGN = '1000';
    const row = (userId: string, feature: string, model: string, task: string, inT: number, outT: number, chars = 0) => ({ userId, feature, task, provider: 'groq', model, calls: 2, inputTokens: BigInt(inT), outputTokens: BigInt(outT), chars: BigInt(chars) });
    const { db, service } = make();
    db.$queryRaw
      .mockResolvedValueOnce([row('p1', 'classroom', 'm1', 'generate', 2_000_000, 1_000_000), row('f1', 'ai', 'm1', 'generate', 100_000, 0), row('f1', 'ai', 'mystery', 'generate', 10, 10)])
      .mockResolvedValueOnce([{ day: '2026-12-01', task: 'generate', model: 'm1', calls: 4, inputTokens: BigInt(2_100_000), outputTokens: BigInt(1_000_000), chars: BigInt(0) }]);
    db.user.findMany.mockResolvedValue([
      { id: 'p1', displayName: 'Pat', email: 'p@x.com', isPremium: true, premiumUntil: null },
      { id: 'f1', displayName: 'Fay', email: 'f@x.com', isPremium: false, premiumUntil: null },
    ]);
    const r = await service.report('30');
    const p1 = (0.15 * 2 + 0.6) * 1500; // 1350
    expect(r.premium).toMatchObject({ users: 1, overPriceUsers: 1 });
    expect(r.premium.averageCostNgn).toBeCloseTo(p1, 1);
    expect(r.free.users).toBe(1);
    expect(r.unpricedModels).toEqual(['mystery']);
    expect(r.byFeature[0]).toMatchObject({ feature: 'classroom', priced: true });
    expect(r.byFeature.find((f: any) => f.feature === 'ai')!.priced).toBe(false);
    expect(r.topUsers[0]).toMatchObject({ name: 'Pat', premium: true });
    expect(r.priceNgn).toBe(1000);
    expect(r.pricingConfigured).toBe(true);
  });

  it('works with no prices set: shows counts and says pricing is missing', async () => {
    const { db, service } = make();
    db.$queryRaw.mockResolvedValueOnce([{ userId: null, feature: 'ai', task: 'generate', provider: 'groq', model: 'm1', calls: 1, inputTokens: BigInt(5), outputTokens: BigInt(5), chars: BigInt(0) }]).mockResolvedValueOnce([]);
    const r = await service.report();
    expect(r.pricingConfigured).toBe(false);
    expect(r.totalCostNgn).toBe(0);
    expect(r.totalCalls).toBe(1);
    expect(r.priceNgn).toBe(2000);
  });
});
