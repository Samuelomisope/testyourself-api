import {
  MAX_TOPICS,
  RawChunk,
  assembleSyllabus,
  batchChunks,
  buildSyllabusPrompt,
  headingFallback,
  looksNumerical,
  parseSyllabusStarts,
  toChunks,
} from './study-plan-syllabus';

const chunk = (index: number, over: Partial<RawChunk> = {}): RawChunk => ({
  index,
  heading: null,
  text: `Text of chunk ${index}. `.repeat(60),
  ...over,
});
const chunks = (n: number) => Array.from({ length: n }, (_, i) => chunk(i));
const start = (chunkIndex: number, title: string, extra = {}) => ({
  chunkIndex,
  title,
  summary: '',
  subtopics: [],
  complexity: 2 as const,
  calculations: false,
  ...extra,
});

describe('study plan syllabus', () => {
  it('reads long documents in batches of 20 chunks, in order', () => {
    const batches = batchChunks(chunks(45));
    expect(batches.map((b) => b.length)).toEqual([20, 20, 5]);
    expect(batches[1][0].index).toBe(20);
  });

  it('asks only for where topics begin, with subtopics, and treats the document as untrusted', () => {
    const prompt = buildSyllabusPrompt(
      'MME 311 Materials Science',
      chunks(3).map((c, i) =>
        i === 1 ? { ...c, heading: 'Stress and strain' } : c,
      ),
      true,
    );
    expect(prompt).toContain('"subtopics"');
    expect(prompt).toContain('chunk 1 begins a topic');
    expect(prompt).toContain('(Stress and strain)');
    expect(prompt).toMatch(/untrusted evidence/);
    expect(buildSyllabusPrompt('x', chunks(2), false)).toContain(
      'do not list chunk 1',
    );
  });

  it('parses starts, dropping bad numbers, repeats and untitled ones, and clamps the rest', () => {
    const batch = chunks(5);
    const starts = parseSyllabusStarts(
      {
        topics: [
          {
            chunk: 3,
            title: 'Phase diagrams',
            summary: 'x',
            subtopics: ['Lever rule', 'Lever rule', 'Eutectic'],
            complexity: 3,
            calculations: true,
          },
          { chunk: 1, title: 'Intro', complexity: 9 },
          { chunk: 1, title: 'Again' },
          { chunk: 99, title: 'Out' },
          { chunk: 2, title: '' },
          { chunk: 'x', title: 'NaN' },
        ],
      },
      batch,
    );
    expect(starts?.map((s) => [s.chunkIndex, s.title])).toEqual([
      [0, 'Intro'],
      [2, 'Phase diagrams'],
    ]);
    expect(starts?.[0].complexity).toBe(2);
    expect(starts?.[1]).toMatchObject({
      subtopics: ['Lever rule', 'Eutectic'],
      complexity: 3,
      calculations: true,
    });
    expect(parseSyllabusStarts(null, batch)).toBeNull();
    expect(parseSyllabusStarts({ topics: [] }, batch)).toEqual([]);
  });

  it('falls back to the document headings for a batch the model could not read', () => {
    const batch = [
      chunk(0, { heading: 'A' }),
      chunk(1, { heading: 'A' }),
      chunk(2, { heading: 'B' }),
      chunk(3),
    ];
    expect(headingFallback(batch).map((s) => [s.chunkIndex, s.title])).toEqual([
      [0, 'A'],
      [2, 'B'],
    ]);
  });

  it('puts every chunk in exactly one topic, in order, with its place in the document', () => {
    const cs = chunks(10);
    const { topics } = assembleSyllabus(cs, [
      start(0, 'One'),
      start(4, 'Two', { subtopics: ['a', 'b'], calculations: true }),
      start(7, 'Three'),
    ]);
    expect(topics.map((t) => [t.id, t.title, t.from, t.to])).toEqual([
      ['t1', 'One', 0, 3],
      ['t2', 'Two', 4, 6],
      ['t3', 'Three', 7, 9],
    ]);
    expect(topics.reduce((n, t) => n + t.to - t.from + 1, 0)).toBe(10);
    expect(topics[1]).toMatchObject({
      subtopics: ['a', 'b'],
      calculations: true,
      startPercent: 40,
      endPercent: 70,
    });
    expect(topics[0].excerpt.length).toBeGreaterThan(100);
    expect(topics[0].excerpt.length).toBeLessThanOrEqual(1200);
  });

  it('starts a topic at the first chunk even if the model missed it, and never loses text', () => {
    const { topics } = assembleSyllabus(chunks(6), [start(3, 'Later')]);
    expect(topics.map((t) => [t.title, t.from, t.to])).toEqual([
      ['Introduction', 0, 2],
      ['Later', 3, 5],
    ]);
  });

  it('merges a tiny topic into the one before it and keeps its title as a subtopic', () => {
    const cs = [chunk(0), chunk(1), chunk(2, { text: 'tiny.' }), chunk(3)];
    const { topics } = assembleSyllabus(cs, [
      start(0, 'Big'),
      start(2, 'Small note'),
      start(3, 'Next'),
    ]);
    expect(topics.map((t) => t.title)).toEqual(['Big', 'Next']);
    expect(topics[0].subtopics).toContain('Small note');
    expect(topics[0].to).toBe(2);
  });

  it('joins a topic continued across two batches', () => {
    const { topics } = assembleSyllabus(chunks(6), [
      start(0, 'Heat transfer', { subtopics: ['Conduction'] }),
      start(3, 'Heat Transfer!', { subtopics: ['Radiation'] }),
    ]);
    expect(topics).toHaveLength(1);
    expect(topics[0].subtopics).toEqual(['Conduction', 'Radiation']);
  });

  it('keeps more than 150 topics by joining neighbours, not by dropping the end', () => {
    const cs = chunks(400);
    const { topics, joined } = assembleSyllabus(
      cs,
      cs.map((c) => start(c.index, `Topic ${c.index}`)),
    );
    expect(joined).toBe(true);
    expect(topics.length).toBeLessThanOrEqual(MAX_TOPICS);
    expect(topics[topics.length - 1].to).toBe(399);
    expect(topics.reduce((n, t) => n + t.to - t.from + 1, 0)).toBe(400);
    expect(topics[0].title).toMatch(/related topic/);
  });

  it('flags calculation-heavy text even when the model did not', () => {
    expect(
      looksNumerical(
        'F = m a, σ = F/A = 200/0.01 = 2×10^4 Pa, ε = ΔL/L = 0.002/1.5 '.repeat(
          8,
        ),
      ),
    ).toBe(true);
    expect(
      looksNumerical('Stress is the force per unit area. '.repeat(20)),
    ).toBe(false);
    expect(looksNumerical('1+1=2')).toBe(false);
  });

  it('makes chunks from the document text with the heading of each section', () => {
    const text = `CHAPTER 1 STRESS\n${'Stress is a force. '.repeat(120)}\nCHAPTER 2 STRAIN\n${'Strain is a deformation. '.repeat(120)}`;
    const cs = toChunks(text);
    expect(cs.length).toBeGreaterThan(1);
    expect(cs[0].index).toBe(0);
    expect(cs.some((c) => /STRAIN/.test(c.heading ?? ''))).toBe(true);
  });
});
