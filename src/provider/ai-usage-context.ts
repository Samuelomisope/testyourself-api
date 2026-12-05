import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is behind the AI call being made right now, so the cost can be attributed without changing any caller. */
export type AiUsageContext = { userId?: string; feature: string };

export const aiUsageContext = new AsyncLocalStorage<AiUsageContext>();

/** "/classroom/sessions/x" -> "classroom". Fixed short vocabulary of route names, never user input beyond the first segment. */
export function featureFromPath(path: unknown): string {
  const first = typeof path === 'string' ? path.split('?')[0].split('/').filter(Boolean)[0] : '';
  return (first || 'other').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'other';
}

export type AiUsageRecord = {
  task: string;
  provider: string;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  chars?: number | null;
  /** Set when the caller knows the student (voice); otherwise taken from the request. */
  userId?: string;
};

export type AiUsageSink = (record: AiUsageRecord, context: AiUsageContext | undefined) => void;
let sink: AiUsageSink | null = null;
export function setAiUsageSink(next: AiUsageSink | null) { sink = next; }

/** Hands one call to the recorder. Never throws and never waits. */
export function recordAiUsage(record: AiUsageRecord): void {
  try { sink?.(record, aiUsageContext.getStore()); } catch { /* best effort */ }
}
