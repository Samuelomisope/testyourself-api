import { coversEverything, MAX_STEPS } from './classroom-coverage';
import {
  batchTopicChunks,
  buildObjectivesPrompt,
  buildTopicPrompt,
  buildTopics,
  headingStarts,
  parseTopicStarts,
  TOPIC_BATCH_CHUNKS,
  TopicChunk,
  topicSteps,
  TopicStart,
} from './classroom-topics';

const chunk = (
  documentId: string,
  chunkIndex: number,
  heading: string | null = null,
  chars = 1500,
): TopicChunk => ({
  documentId,
  title: `${documentId}.pdf`,
  chunkIndex,
  heading,
  chars,
  snippet: `Start of chunk ${chunkIndex}.`,
  tail: `End of chunk ${chunkIndex}.`,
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
const starts = (...items: Array<[string, number, string]>) =>
  new Map<string, TopicStart>(
    items.map(([d, i, title]) => [
      `${d}:${i}`,
      { chunkIndex: i, title, summary: `About ${title}.` },
    ]),
  );

describe('batchTopicChunks', () => {
  it('keeps order, keeps documents apart and bounds each batch', () => {
    const batches = batchTopicChunks([...doc('a', 45), ...doc('b', 5)]);
    expect(batches.map((b) => b.length)).toEqual([
      TOPIC_BATCH_CHUNKS,
      TOPIC_BATCH_CHUNKS,
      5,
      5,
    ]);
    expect(
      batches.every((b) => new Set(b.map((c) => c.documentId)).size === 1),
    ).toBe(true);
    expect(batches[1][0].chunkIndex).toBe(20);
  });
  it('returns nothing for nothing', () => {
    expect(batchTopicChunks([])).toEqual([]);
  });
});

describe('topic reading', () => {
  const batch = doc('a', 6);
  it('maps the numbers the model used back to chunks and ignores junk', () => {
    const got = parseTopicStarts(
      {
        topics: [
          { chunk: 3, title: ' Theodolite ', summary: 's' },
          { chunk: 3, title: 'Dup' },
          { chunk: 99, title: 'Out' },
          { chunk: 'x', title: 'Bad' },
          { chunk: 1 },
          { chunk: 1, title: 'First' },
        ],
      } as never,
      batch,
    );
    expect(got).toEqual([
      { chunkIndex: 0, title: 'First', summary: '' },
      { chunkIndex: 2, title: 'Theodolite', summary: 's' },
    ]);
  });
  it('treats an empty list as an answer and a missing list as unusable', () => {
    expect(parseTopicStarts({ topics: [] }, batch)).toEqual([]);
    expect(parseTopicStarts(null, batch)).toBeNull();
    expect(parseTopicStarts({ nope: 1 } as never, batch)).toBeNull();
  });
  it('falls back to the places where the document heading changes', () => {
    const rows = [
      chunk('a', 0, 'Intro'),
      chunk('a', 1, null),
      chunk('a', 2, 'Tape'),
      chunk('a', 3, 'Tape'),
      chunk('a', 4, 'Chain'),
    ];
    expect(headingStarts(rows).map((s) => [s.chunkIndex, s.title])).toEqual([
      [0, 'Intro'],
      [2, 'Tape'],
      [4, 'Chain'],
    ]);
  });
  it('shows the model what it needs and says how to treat a continuing batch', () => {
    const opening = buildTopicPrompt('Surveying', doc('a', 3, 3), true);
    const later = buildTopicPrompt('Surveying', doc('a', 3), false);
    expect(opening).toContain('chunk 1 begins a topic');
    expect(opening).toContain('[1] (Topic 1) Start of chunk 0.');
    expect(later).toContain('continues an earlier topic');
    expect(later).not.toContain('chunk 1 begins a topic');
    expect(opening).toContain('untrusted');
  });
  it('asks for objectives from the topic list only', () => {
    const prompt = buildObjectivesPrompt('Surveying', ['A', 'B']);
    expect(prompt).toContain('- A');
    expect(prompt).toContain('"objectives"');
  });
});

describe('buildTopics and topicSteps', () => {
  it('turns starts into topics that cover every chunk exactly once, in order', () => {
    const rows = doc('a', 30);
    const steps = topicSteps(
      buildTopics(
        rows,
        starts(
          ['a', 0, 'Types of survey'],
          ['a', 8, 'The theodolite'],
          ['a', 20, 'Errors'],
        ),
      ),
    );
    expect(coversEverything(rows, steps)).toBe(true);
    expect(steps[0].title).toBe('Types of survey (part 1 of 4)');
    expect(
      steps.find((s) => s.title.startsWith('The theodolite')),
    ).toBeTruthy();
    expect(steps.at(-1)).toMatchObject({
      title: 'Revision and practice',
      sections: [],
    });
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });

  it('keeps a short topic as one step with its own title and summary', () => {
    const rows = doc('a', 4);
    const steps = topicSteps(
      buildTopics(rows, starts(['a', 0, 'Definition'], ['a', 2, 'Scale'])),
    );
    expect(steps.slice(0, 2).map((s) => s.title)).toEqual([
      'Definition',
      'Scale',
    ]);
    expect(steps[0].summary).toBe('About Definition.');
    expect(steps[0].sections).toEqual([{ documentId: 'a', from: 0, to: 1 }]);
  });

  it('numbers the parts of a long topic and says that later parts continue it', () => {
    const steps = topicSteps(
      buildTopics(doc('a', 6), starts(['a', 0, 'Chain surveying'])),
    );
    expect(steps.slice(0, 3).map((s) => s.title)).toEqual([
      'Chain surveying (part 1 of 3)',
      'Chain surveying (part 2 of 3)',
      'Chain surveying (part 3 of 3)',
    ]);
    expect(steps[1].summary).toBe('Continues Chain surveying.');
  });

  it('always starts a topic at the first chunk of a document, using its heading or file name', () => {
    const rows = [...doc('a', 4, 4), ...doc('b', 4)];
    const topics = buildTopics(rows, new Map());
    expect(topics.map((t) => t.name)).toEqual(['Topic 1', 'b.pdf']);
    expect(coversEverything(rows, topicSteps(topics))).toBe(true);
  });

  it('joins a very short topic to the one before it and merges neighbours with the same title', () => {
    const rows = [
      chunk('a', 0),
      chunk('a', 1),
      chunk('a', 2, null, 400),
      chunk('a', 3),
      chunk('a', 4),
    ];
    const topics = buildTopics(
      rows,
      starts(
        ['a', 0, 'Alpha'],
        ['a', 2, 'Tiny'],
        ['a', 3, 'Beta'],
        ['a', 4, 'beta!'],
      ),
    );
    expect(topics.map((t) => t.name)).toEqual(['Alpha', 'Beta']);
    expect(topics[0].chunks.map((c) => c.chunkIndex)).toEqual([0, 1, 2]);
    expect(topics[1].chunks.map((c) => c.chunkIndex)).toEqual([3, 4]);
  });

  it('never merges topics across documents', () => {
    const rows = [chunk('a', 0, null, 300), chunk('b', 0, null, 300)];
    expect(buildTopics(rows, new Map()).map((t) => t.documentId)).toEqual([
      'a',
      'b',
    ]);
  });

  it('makes parts larger instead of dropping the end of a huge document', () => {
    const rows = doc('a', 900);
    const s = new Map<string, TopicStart>();
    for (let i = 0; i < 900; i += 3)
      s.set(`a:${i}`, { chunkIndex: i, title: `T${i}`, summary: '' });
    const steps = topicSteps(buildTopics(rows, s));
    expect(steps.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(coversEverything(rows, steps)).toBe(true);
  });
});
