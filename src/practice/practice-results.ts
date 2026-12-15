/** Checks a practice result before it is saved. Pure: never trusts the client's numbers. */
export type TopicTally = { topicId: string; correct: number; asked: number };
export type CheckedResult = {
  materialId: string;
  planId: string | null;
  score: number;
  total: number;
  topics: TopicTally[];
};

export const MAX_QUESTIONS = 50;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function checkResult(body: unknown): CheckedResult | string {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  if (typeof b.materialId !== 'string' || !UUID.test(b.materialId))
    return 'A valid material ID is required.';
  if (
    b.planId != null &&
    (typeof b.planId !== 'string' || !UUID.test(b.planId))
  )
    return 'The plan ID is not valid.';
  const { score, total } = b;
  if (
    !Number.isInteger(score) ||
    !Number.isInteger(total) ||
    (total as number) < 1 ||
    (total as number) > MAX_QUESTIONS ||
    (score as number) < 0 ||
    (score as number) > (total as number)
  )
    return 'The score is not valid.';
  const topics: TopicTally[] = [];
  if (b.topics != null) {
    if (!Array.isArray(b.topics) || b.topics.length > 30)
      return 'The topic scores are not valid.';
    const seen = new Set<string>();
    let asked = 0;
    let correct = 0;
    for (const t of b.topics as Array<Record<string, unknown>>) {
      if (
        !t ||
        typeof t.topicId !== 'string' ||
        t.topicId.length > 64 ||
        seen.has(t.topicId)
      )
        return 'The topic scores are not valid.';
      if (
        !Number.isInteger(t.asked) ||
        !Number.isInteger(t.correct) ||
        (t.asked as number) < 1 ||
        (t.correct as number) < 0 ||
        (t.correct as number) > (t.asked as number)
      )
        return 'The topic scores are not valid.';
      seen.add(t.topicId);
      asked += t.asked as number;
      correct += t.correct as number;
      topics.push({
        topicId: t.topicId,
        correct: t.correct as number,
        asked: t.asked as number,
      });
    }
    if (asked > (total as number) || correct > (score as number))
      return 'The topic scores do not match the total.';
  }
  return {
    materialId: b.materialId,
    planId: (b.planId as string) ?? null,
    score: score as number,
    total: total as number,
    topics,
  };
}
