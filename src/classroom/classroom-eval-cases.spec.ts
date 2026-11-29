import { readFileSync } from 'fs';
import { join } from 'path';

type EvalCase = {
  id: string;
  category: string;
  topic: string;
  probe: string;
  rubric: string;
  history?: string[];
  mustInclude?: string[][];
  mustNotInclude?: string[];
  allowNegated?: boolean;
  mustDiffer?: boolean;
};
const file = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', 'scripts', 'classroom-eval', 'cases.json'),
    'utf8',
  ),
) as { cases: EvalCase[] };

describe('classroom teaching eval cases', () => {
  it('has 30 cases with unique ids in the five groups', () => {
    const ids = file.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(file.cases).toHaveLength(30);
    const groups = new Set(file.cases.map((c) => c.category));
    expect([...groups].sort()).toEqual([
      'alternative-explanation',
      'engineering-application',
      'hard-concept',
      'misconception',
      'step-by-step-calculation',
    ]);
  });

  it('gives every case a topic, a question, a rubric and a valid answer key', () => {
    for (const c of file.cases) {
      expect(c.topic.length).toBeGreaterThan(1);
      expect(c.probe.length).toBeGreaterThan(5);
      expect(c.rubric.length).toBeGreaterThan(10);
      expect(
        (c.mustInclude ?? []).length + (c.mustNotInclude ?? []).length,
      ).toBeGreaterThan(0);
      for (const g of c.mustInclude ?? [])
        for (const p of g) expect(() => new RegExp(p, 'i')).not.toThrow();
      for (const p of c.mustNotInclude ?? [])
        expect(() => new RegExp(p, 'i')).not.toThrow();
    }
  });

  it('marks every alternative-explanation case with an earlier question and a difference check', () => {
    for (const c of file.cases.filter(
      (x) => x.category === 'alternative-explanation',
    )) {
      expect(c.history?.length).toBeGreaterThan(0);
      expect(c.mustDiffer).toBe(true);
    }
  });

  it('keeps the calculation answers consistent with hand-checked values', () => {
    const find = (id: string) => file.cases.find((c) => c.id === id)!;
    expect(Math.round((50000 / (Math.PI * 0.01 ** 2) / 1e6) * 10) / 10).toBe(
      159.2,
    );
    expect(find('calc-1').mustInclude![0][0]).toBe('159');
    expect((6 ** 2 * 10) / 8).toBe(45);
    expect(find('calc-2').mustInclude![1][0]).toBe('45');
    expect(Math.round((2 * 8.314 * 300) / 0.05)).toBe(99768);
    expect(12 / (10 + 20 + 30)).toBeCloseTo(0.2);
    expect(0.5 * 1200 * 20 ** 2).toBe(240000);
    expect(Math.round(((2700 * 9.81 * 500) / 1e6) * 100) / 100).toBe(13.24);
  });
});
