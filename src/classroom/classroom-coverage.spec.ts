import {
  completionNote,
  describeDocumentLimits,
  readCoverage,
  withStepCoverage,
  mapLimit,
  mergeLessons,
  uncoveredChunks,
  buildNamingPrompt,
  buildSections,
  composeSteps,
  CoverageChunk,
  coverageEnabled,
  coversEverything,
  defaultObjectives,
  MAX_STEPS,
  parseNaming,
  readSections,
} from './classroom-coverage';

const chunk = (
  documentId: string,
  chunkIndex: number,
  heading: string | null = null,
  chars = 1500,
): CoverageChunk => ({
  documentId,
  title: documentId,
  chunkIndex,
  heading,
  chars,
  snippet: `Text of chunk ${chunkIndex}. More words follow.`,
});
const doc = (id: string, n: number, headingEvery = 0) =>
  Array.from({ length: n }, (_, i) =>
    chunk(
      id,
      i,
      headingEvery && i % headingEvery === 0
        ? `Topic ${i / headingEvery + 1}`
        : null,
    ),
  );

describe('coverageEnabled', () => {
  it('needs Premium and the flag', () => {
    expect(
      coverageEnabled(true, { CLASSROOM_FULL_COVERAGE: 'true' } as never),
    ).toBe(true);
    expect(
      coverageEnabled(false, { CLASSROOM_FULL_COVERAGE: 'true' } as never),
    ).toBe(false);
    expect(coverageEnabled(true, {} as never)).toBe(false);
    expect(
      coverageEnabled(true, { CLASSROOM_FULL_COVERAGE: 'yes' } as never),
    ).toBe(false);
  });
});

describe('buildSections', () => {
  it('places every chunk of a long document in exactly one section, in order', () => {
    const rows = doc('a', 120, 6);
    const steps = composeSteps(buildSections(rows), new Map());
    expect(coversEverything(rows, steps)).toBe(true);
    const flat = steps.flatMap((s) => s.sections);
    expect(flat[0].from).toBe(0);
    expect(flat[flat.length - 1].to).toBe(119);
    for (let i = 1; i < flat.length; i++)
      expect(flat[i].from).toBe(flat[i - 1].to + 1);
  });

  it('covers a document with no headings at all', () => {
    const rows = doc('a', 37);
    expect(
      coversEverything(rows, composeSteps(buildSections(rows), new Map())),
    ).toBe(true);
  });

  it('keeps documents apart and covers all of them', () => {
    const rows = [...doc('a', 14, 4), ...doc('b', 9), ...doc('c', 3)];
    const sections = buildSections(rows);
    expect(sections.every((s) => ['a', 'b', 'c'].includes(s.documentId))).toBe(
      true,
    );
    expect(coversEverything(rows, composeSteps(sections, new Map()))).toBe(
      true,
    );
  });

  it('keeps sections small enough to teach from their own text', () => {
    const sections = buildSections(doc('a', 60));
    expect(Math.max(...sections.map((s) => s.chunks))).toBeLessThanOrEqual(6);
  });

  it('makes sections larger instead of dropping the end of a huge document', () => {
    const rows = doc('a', 900, 3);
    const sections = buildSections(rows);
    expect(sections.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(coversEverything(rows, composeSteps(sections, new Map()))).toBe(
      true,
    );
  });

  it('returns nothing for no text and ignores unusable rows', () => {
    expect(buildSections([])).toEqual([]);
    expect(buildSections([{ ...chunk('a', 0), chars: 0 }])).toEqual([]);
  });
});

describe('composeSteps', () => {
  it('uses the model names, falls back to headings, and ends with a revision step', () => {
    const rows = doc('a', 30, 6);
    const sections = buildSections(rows);
    const steps = composeSteps(
      sections,
      new Map([[1, { title: 'Named one', summary: 'S1' }]]),
    );
    expect(steps[0].title).toBe('Named one');
    expect(steps[1].title).toBe(sections[1].heading ?? `a - part 2`);
    expect(steps[steps.length - 1].title).toBe('Revision and practice');
    expect(steps[steps.length - 1].sections).toEqual([]);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });
});

describe('parseNaming', () => {
  it('reads titles by number and ignores junk', () => {
    const r = parseNaming({
      title: ' Mining ',
      objectives: ['a', '', 5],
      steps: [
        { n: 1, title: 'One', summary: 's' },
        { n: 1, title: 'Dup' },
        { n: 'x', title: 'Bad' },
        { n: 2 },
      ],
    } as never);
    expect(r.title).toBe('Mining');
    expect(r.named.size).toBe(1);
    expect(r.named.get(1)?.title).toBe('One');
    expect(r.objectives).toEqual(['a']);
  });
  it('treats a missing answer as empty', () => {
    expect(parseNaming(null).named.size).toBe(0);
  });
});

describe('prompts and storage', () => {
  it('numbers every part and asks for the overall title only once', () => {
    const sections = buildSections(doc('a', 12, 4));
    const batch = sections.map((section, i) => ({ n: i + 1, section }));
    const first = buildNamingPrompt('Topic', batch, ['x'], true);
    expect(first).toContain('"objectives"');
    expect(first).toContain('1. (');
    expect(buildNamingPrompt('Topic', batch, ['x'], false)).not.toContain(
      '"objectives"',
    );
  });
  it('writes fallback objectives from the steps', () => {
    const steps = composeSteps(buildSections(doc('a', 20, 4)), new Map());
    expect(defaultObjectives(steps).length).toBeGreaterThanOrEqual(3);
  });
  it('reads stored sections defensively', () => {
    expect(readSections(undefined)).toEqual([]);
    expect(
      readSections([
        { documentId: 'a', from: 2, to: 4 },
        { documentId: 'a', from: 5, to: 1 },
        { from: 1, to: 2 },
        null,
      ]),
    ).toEqual([{ documentId: 'a', from: 2, to: 4 }]);
  });
});

describe('catch-up helpers', () => {
  it('finds chunks the answer did not cite', () => {
    const supplied = [
      { documentId: 'a', chunkIndex: 4 },
      { documentId: 'a', chunkIndex: 5 },
      { documentId: 'b', chunkIndex: 4 },
    ];
    expect(
      uncoveredChunks(supplied, [{ documentId: 'a', chunkIndex: 4 }]),
    ).toEqual([
      { documentId: 'a', chunkIndex: 5 },
      { documentId: 'b', chunkIndex: 4 },
    ]);
    expect(uncoveredChunks(supplied, supplied)).toEqual([]);
  });

  it('merges a catch-up answer after the first, renumbering and keeping the later question', () => {
    const first = {
      summary: 'one',
      steps: [{ id: 'x', title: 'A' }],
      examples: [1],
      followUpQuestion: 'Q1',
      sources: [{ documentId: 'a', chunkIndex: 4 }],
    };
    const extra = {
      summary: 'two',
      steps: [{ id: 'x', title: 'B' }],
      examples: [2],
      followUpQuestion: null as string | null,
      sources: [
        { documentId: 'a', chunkIndex: 4 },
        { documentId: 'a', chunkIndex: 5 },
      ],
    };
    const merged = mergeLessons(first, extra);
    expect(merged.summary).toBe('one');
    expect(merged.steps.map((s) => [s.id, s.title])).toEqual([
      ['step-1', 'A'],
      ['step-2', 'B'],
    ]);
    expect(merged.examples).toEqual([1, 2]);
    expect(merged.followUpQuestion).toBe('Q1');
    expect(merged.sources).toHaveLength(2);
  });

  it('runs at most the given number of tasks at once and keeps the order', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeLessThanOrEqual(3);
  });
});

describe('honest completion', () => {
  const outline = [
    { title: 'A', sections: [{}], coverage: { covered: 2, total: 2 } },
    { title: 'B', sections: [{}], coverage: { covered: 1, total: 3 } },
    { title: 'C', sections: [{}] },
    { title: 'Revision and practice' },
  ];

  it('lists steps that were not fully taught, and those not taught yet', () => {
    const note = completionNote(outline);
    expect(note).toContain('NOT fully taught');
    expect(note).toContain('"B" (1 of 3 parts taught)');
    expect(note).toContain('"C" (not taught yet)');
    expect(note).not.toContain('"A"');
    expect(note).toContain('do NOT say the document has been fully covered');
  });

  it('allows the complete claim only when everything was taught', () => {
    const done = outline.slice(0, 1);
    expect(completionNote(done)).toContain(
      'every part of every step was taught',
    );
    expect(completionNote([{ title: 'General step' }])).toBe('');
  });

  it('records one step without touching the others', () => {
    const stored = [
      { id: 's1', title: 'A', sections: [1] },
      { id: 's2', title: 'B' },
    ];
    const next = withStepCoverage(stored, 1, { covered: 1, total: 2 }) as any[];
    expect(next[1].coverage).toEqual({ covered: 1, total: 2 });
    expect(next[0]).toEqual(stored[0]);
    expect(stored[1]).not.toHaveProperty('coverage');
    expect(withStepCoverage(stored, 5, { covered: 1, total: 2 })).toBeNull();
    expect(withStepCoverage('nope', 0, { covered: 1, total: 2 })).toBeNull();
  });

  it('reads stored coverage defensively', () => {
    expect(readCoverage({ covered: 1, total: 2 })).toEqual({
      covered: 1,
      total: 2,
    });
    expect(readCoverage({ covered: 3, total: 2 })).toBeNull();
    expect(readCoverage({ covered: 0, total: 0 })).toBeNull();
    expect(readCoverage('x')).toBeNull();
  });

  it('describes documents that were cut, unreadable or nearly empty', () => {
    expect(
      describeDocumentLimits([
        {
          originalName: 'ok.pdf',
          status: 'READY',
          extractedChars: 5000,
          totalChars: 5000,
        },
      ]),
    ).toBe('');
    const cut = describeDocumentLimits([
      {
        originalName: 'big.pdf',
        status: 'READY',
        extractedChars: 100000,
        totalChars: 400000,
      },
    ]);
    expect(cut).toContain('only the first 25%');
    expect(cut).toContain('400,000');
    expect(
      describeDocumentLimits([
        {
          originalName: 'bad.pdf',
          status: 'FAILED',
          extractedChars: null,
          totalChars: null,
        },
      ]),
    ).toContain('could not be read at all');
    expect(
      describeDocumentLimits([
        {
          originalName: 'scan.pdf',
          status: 'READY',
          extractedChars: 40,
          totalChars: 40,
        },
      ]),
    ).toContain('scanned images');
  });
});
