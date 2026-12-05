/**
 * What the AI providers charge, set by the owner in Render as AI_PRICING_JSON so no deploy is needed when prices change:
 * {"usdToNgn":1600,"models":{"openai/gpt-oss-120b":{"in":0.15,"out":0.6}},"voicePerMillionChars":22}
 * "in" and "out" are US dollars per million tokens. Prices are never guessed: a model without a price shows its tokens
 * and is listed as unpriced.
 */
export type ModelPrice = { in: number; out: number };
export type Pricing = { usdToNgn: number; models: Record<string, ModelPrice>; voicePerMillionChars: number | null };

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function parsePricing(raw: string | undefined): Pricing {
  const empty: Pricing = { usdToNgn: 0, models: {}, voicePerMillionChars: null };
  if (!raw) return empty;
  try {
    const j = JSON.parse(raw);
    const models: Record<string, ModelPrice> = {};
    for (const [name, p] of Object.entries(j?.models ?? {}) as Array<[string, any]>) {
      if (positive(p?.in) && positive(p?.out)) models[name] = { in: p.in, out: p.out };
    }
    return { usdToNgn: positive(j?.usdToNgn) ? j.usdToNgn : 0, models, voicePerMillionChars: positive(j?.voicePerMillionChars) ? j.voicePerMillionChars : null };
  } catch {
    return empty;
  }
}

/** Naira cost of one group of calls, or null when it cannot be priced (no price or no exchange rate). */
export function costNgn(p: Pricing, row: { model: string; task: string; inputTokens: number; outputTokens: number; chars: number }): number | null {
  if (!p.usdToNgn) return null;
  if (row.task === 'speech') return p.voicePerMillionChars === null ? null : (row.chars / 1e6) * p.voicePerMillionChars * p.usdToNgn;
  const m = p.models[row.model];
  return m ? ((row.inputTokens / 1e6) * m.in + (row.outputTokens / 1e6) * m.out) * p.usdToNgn : null;
}
