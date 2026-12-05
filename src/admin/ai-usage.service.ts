import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AiUsageContext, AiUsageRecord, setAiUsageSink } from '../provider/ai-usage-context';
import { costNgn, parsePricing, Pricing } from './ai-pricing';

export const AI_USAGE_WINDOWS = [7, 30, 90] as const;
const FLUSH_MS = 5_000;
const MAX_BUFFER = 500;
const DEFAULT_PRICE_NGN = 2000;

type UserInfo = { id: string; displayName: string | null; email: string | null; isPremium: boolean | null; premiumUntil: Date | null };
type Row = { userId: string | null; feature: string; task: string; provider: string; model: string; calls: number; inputTokens: number; outputTokens: number; chars: number };

/** Saves one row per AI call (batched, never blocking a request) and turns them into the admin cost report. */
@Injectable()
export class AiUsageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiUsageService.name);
  private buffer: Array<{ id: string; createdAt: Date; userId: string | null; feature: string; task: string; provider: string; model: string; inputTokens: number | null; outputTokens: number | null; chars: number | null }> = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    setAiUsageSink((record, context) => this.record(record, context));
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy() {
    setAiUsageSink(null);
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  record(record: AiUsageRecord, context?: AiUsageContext) {
    if (this.buffer.length >= MAX_BUFFER * 4) return; // database down: drop rather than grow without limit
    this.buffer.push({
      id: randomUUID(), createdAt: new Date(), userId: record.userId ?? context?.userId ?? null, feature: context?.feature ?? 'background',
      task: record.task.slice(0, 20), provider: record.provider.slice(0, 30), model: record.model.slice(0, 120),
      inputTokens: record.inputTokens ?? null, outputTokens: record.outputTokens ?? null, chars: record.chars ?? null,
    });
    if (this.buffer.length >= MAX_BUFFER) void this.flush();
  }

  async flush() {
    if (!this.buffer.length) return;
    const batch = this.buffer.splice(0, MAX_BUFFER);
    try {
      await this.db.aiUsageEvent.createMany({ data: batch });
    } catch (error) {
      this.logger.warn(`Could not save AI usage: ${(error as Error).message}`);
    }
  }

  static window(days: unknown): number {
    const n = Number(days);
    return (AI_USAGE_WINDOWS as readonly number[]).includes(n) ? n : 30;
  }

  async report(daysInput?: unknown) {
    await this.flush();
    const days = AiUsageService.window(daysInput);
    const since = new Date(Date.now() - days * 86_400_000);
    const pricing: Pricing = parsePricing(process.env.AI_PRICING_JSON);
    const priceNgn = Number(process.env.PREMIUM_PRICE_NGN) > 0 ? Number(process.env.PREMIUM_PRICE_NGN) : DEFAULT_PRICE_NGN;

    const raw = (await this.db.$queryRaw`SELECT "userId", "feature", "task", "provider", "model", COUNT(*)::int AS "calls", COALESCE(SUM("inputTokens"),0)::bigint AS "inputTokens", COALESCE(SUM("outputTokens"),0)::bigint AS "outputTokens", COALESCE(SUM("chars"),0)::bigint AS "chars" FROM "AiUsageEvent" WHERE "createdAt" >= ${since} GROUP BY 1,2,3,4,5`) as Array<Record<string, any>>;
    const rows: Row[] = raw.map((r) => ({ ...r, calls: Number(r.calls), inputTokens: Number(r.inputTokens), outputTokens: Number(r.outputTokens), chars: Number(r.chars) }) as Row);

    const daily = (await this.db.$queryRaw`SELECT to_char("createdAt" AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD') AS "day", "task", "model", COUNT(*)::int AS "calls", COALESCE(SUM("inputTokens"),0)::bigint AS "inputTokens", COALESCE(SUM("outputTokens"),0)::bigint AS "outputTokens", COALESCE(SUM("chars"),0)::bigint AS "chars" FROM "AiUsageEvent" WHERE "createdAt" >= ${since} GROUP BY 1,2,3 ORDER BY 1`) as Array<Record<string, any>>;

    const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
    const users: UserInfo[] = userIds.length ? ((await this.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true, email: true, isPremium: true, premiumUntil: true } })) as UserInfo[]) : [];
    const info = new Map<string, UserInfo>(users.map((u): [string, UserInfo] => [u.id, u]));
    const isPremium = (id: string | null) => { const u = id ? info.get(id) : undefined; return !!u && u.isPremium === true && (!u.premiumUntil || u.premiumUntil > new Date()); };

    const cost = (r: Pick<Row, 'model' | 'task' | 'inputTokens' | 'outputTokens' | 'chars'>) => costNgn(pricing, r);
    const sum = (list: Array<number | null>) => list.reduce<number>((a, c) => a + (c ?? 0), 0);

    const group = (key: (r: Row) => string, label: (r: Row) => Record<string, unknown>) => {
      const map = new Map<string, { meta: Record<string, unknown>; calls: number; inputTokens: number; outputTokens: number; chars: number; costNgn: number; priced: boolean }>();
      for (const r of rows) {
        const k = key(r);
        const g = map.get(k) ?? { meta: label(r), calls: 0, inputTokens: 0, outputTokens: 0, chars: 0, costNgn: 0, priced: true };
        const c = cost(r);
        g.calls += r.calls; g.inputTokens += r.inputTokens; g.outputTokens += r.outputTokens; g.chars += r.chars;
        if (c === null) g.priced = false; else g.costNgn += c;
        map.set(k, g);
      }
      return [...map.values()].map((g) => ({ ...g.meta, calls: g.calls, inputTokens: g.inputTokens, outputTokens: g.outputTokens, chars: g.chars, costNgn: Math.round(g.costNgn * 100) / 100, priced: g.priced })).sort((a, b) => b.costNgn - a.costNgn || b.calls - a.calls);
    };

    const perUser = new Map<string, { calls: number; costNgn: number; priced: boolean }>();
    for (const r of rows) {
      if (!r.userId) continue;
      const g = perUser.get(r.userId) ?? { calls: 0, costNgn: 0, priced: true };
      const c = cost(r);
      g.calls += r.calls;
      if (c === null) g.priced = false; else g.costNgn += c;
      perUser.set(r.userId, g);
    }
    const summarise = (premium: boolean) => {
      const list = [...perUser.entries()].filter(([id]) => isPremium(id) === premium).map(([, g]) => g.costNgn);
      const total = list.reduce((a, c) => a + c, 0);
      return { users: list.length, totalCostNgn: Math.round(total * 100) / 100, averageCostNgn: list.length ? Math.round((total / list.length) * 100) / 100 : 0, highestCostNgn: Math.round(Math.max(0, ...list) * 100) / 100, overPriceUsers: premium ? list.filter((c) => c > priceNgn).length : 0 };
    };

    const dailyMap = new Map<string, number>();
    for (const d of daily) {
      const c = cost({ model: d.model, task: d.task, inputTokens: Number(d.inputTokens), outputTokens: Number(d.outputTokens), chars: Number(d.chars) });
      dailyMap.set(d.day, (dailyMap.get(d.day) ?? 0) + (c ?? 0));
    }

    const topUsers = [...perUser.entries()].sort((a, b) => b[1].costNgn - a[1].costNgn || b[1].calls - a[1].calls).slice(0, 10).map(([id, g]) => {
      const u = info.get(id);
      return { userId: id, name: u?.displayName ?? 'Deleted user', email: u?.email ?? null, premium: isPremium(id), calls: g.calls, costNgn: Math.round(g.costNgn * 100) / 100, priced: g.priced };
    });

    const unpriced = [...new Set(rows.filter((r) => cost(r) === null).map((r) => (r.task === 'speech' ? `voice (${r.model})` : r.model)))];
    return {
      days,
      priceNgn,
      pricingConfigured: pricing.usdToNgn > 0,
      unpricedModels: unpriced,
      totalCostNgn: Math.round(sum(rows.map(cost)) * 100) / 100,
      totalCalls: rows.reduce((a, r) => a + r.calls, 0),
      byFeature: group((r) => r.feature, (r) => ({ feature: r.feature })),
      byModel: group((r) => `${r.provider}|${r.model}|${r.task === 'speech' ? 'speech' : 'text'}`, (r) => ({ provider: r.provider, model: r.model, kind: r.task === 'speech' ? 'voice' : 'text' })),
      premium: summarise(true),
      free: summarise(false),
      daily: [...dailyMap.entries()].map(([day, c]) => ({ day, costNgn: Math.round(c * 100) / 100 })),
      topUsers,
    };
  }
}
