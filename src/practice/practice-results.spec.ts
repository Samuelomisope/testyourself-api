import { checkResult } from './practice-results';

const M = '11111111-1111-4111-8111-111111111111';
const P = '22222222-2222-4222-8222-222222222222';

describe('checkResult', () => {
  it('accepts a valid result with topic tallies', () => {
    expect(
      checkResult({
        materialId: M,
        planId: P,
        score: 6,
        total: 10,
        topics: [
          { topicId: 'a', correct: 3, asked: 5 },
          { topicId: 'b', correct: 3, asked: 5 },
        ],
      }),
    ).toMatchObject({ score: 6, total: 10, planId: P });
  });
  it('accepts a paper-only result', () => {
    expect(checkResult({ materialId: M, score: 0, total: 5 })).toMatchObject({
      planId: null,
      topics: [],
    });
  });
  it.each([
    [{ materialId: 'x', score: 1, total: 2 }],
    [{ materialId: M, score: 3, total: 2 }],
    [{ materialId: M, score: -1, total: 2 }],
    [{ materialId: M, score: 1, total: 51 }],
    [{ materialId: M, score: 1.5, total: 2 }],
    [{ materialId: M, planId: 'bad', score: 1, total: 2 }],
    [
      {
        materialId: M,
        score: 1,
        total: 4,
        topics: [{ topicId: 'a', correct: 2, asked: 1 }],
      },
    ],
    [
      {
        materialId: M,
        score: 1,
        total: 4,
        topics: [
          { topicId: 'a', correct: 1, asked: 3 },
          { topicId: 'b', correct: 0, asked: 3 },
        ],
      },
    ],
    [
      {
        materialId: M,
        score: 1,
        total: 4,
        topics: [
          { topicId: 'a', correct: 1, asked: 1 },
          { topicId: 'a', correct: 0, asked: 1 },
        ],
      },
    ],
    [
      {
        materialId: M,
        score: 1,
        total: 4,
        topics: [{ topicId: 'a', correct: 2, asked: 2 }],
      },
    ],
    [null],
  ])('rejects %j', (body) => {
    expect(typeof checkResult(body)).toBe('string');
  });
});
