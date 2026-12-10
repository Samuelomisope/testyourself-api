import {
  CHECK_STYLE,
  PLAN_STYLE,
  TEACHING_STYLE,
  checkStyle,
  planStyle,
  teachingEnabled,
  teachingStyle,
} from './classroom-teaching';
import { buildAssessmentPrompt } from './classroom-assessment';

describe('classroom 2.1 teaching guidance', () => {
  it('asks for adaptive re-explanation, worked calculations, practical application and accuracy', () => {
    for (const phrase of [
      'different way',
      'misconception',
      'worked calculation',
      'units',
      'engineering',
      'never invent references',
    ]) {
      expect(TEACHING_STYLE.toLowerCase()).toContain(phrase.toLowerCase());
    }
  });
  it('keeps heat and thermal energy distinct and teaches ideal versus real systems', () => {
    expect(TEACHING_STYLE).toContain('thermal energy');
    expect(TEACHING_STYLE).toMatch(/same temperature change and Q = m c/);
    expect(TEACHING_STYLE).toMatch(/never compare absolute thermal or internal energy measured from a 0/);
    expect(TEACHING_STYLE).toContain('never say an object contains, holds or stores heat');
    expect(TEACHING_STYLE).toContain('state its assumptions');
    expect(TEACHING_STYLE).toContain('airway resistance');
    expect(TEACHING_STYLE).toContain('fan pressure');
  });
  it('asks the plan for a teaching sequence and never to invent sources', () => {
    expect(PLAN_STYLE).toContain('recap and practice');
    expect(PLAN_STYLE).toContain('Never invent sources');
  });
  it('asks check-ins to explain the misconception behind wrong answers', () => {
    expect(CHECK_STYLE).toContain('misconception');
    const input = {
      topic: 'Rock mechanics',
      stepTitle: 'Stress',
      stepSummary: 's',
      objectives: [],
      chunks: [],
    };
    const original = process.env.CLASSROOM_TEACHING_V21;
    try {
      delete process.env.CLASSROOM_TEACHING_V21;
      expect(buildAssessmentPrompt({ ...input, premium: true })).not.toContain(CHECK_STYLE);
      process.env.CLASSROOM_TEACHING_V21 = 'true';
      expect(buildAssessmentPrompt(input)).not.toContain(CHECK_STYLE); // free student
      expect(buildAssessmentPrompt({ ...input, premium: false })).not.toContain(CHECK_STYLE);
      const prompt = buildAssessmentPrompt({ ...input, premium: true });
      expect(prompt).toContain(CHECK_STYLE);
      expect(prompt).toContain('Return ONLY valid JSON');
    } finally {
      if (original === undefined) delete process.env.CLASSROOM_TEACHING_V21;
      else process.env.CLASSROOM_TEACHING_V21 = original;
    }
  });
  it('adds no new JSON fields, so the API stays the same', () => {
    for (const text of [TEACHING_STYLE, PLAN_STYLE, CHECK_STYLE])
      expect(text).not.toMatch(/"[a-zA-Z]+":/);
  });

  it('is off unless CLASSROOM_TEACHING_V21 is exactly "true", and only for Premium', () => {
    const on = { CLASSROOM_TEACHING_V21: 'true' } as any;
    expect(teachingEnabled(true, {})).toBe(false);
    expect(teachingEnabled(true, { CLASSROOM_TEACHING_V21: '1' } as any)).toBe(false);
    expect(teachingEnabled(true, on)).toBe(true);
    expect(teachingEnabled(false, on)).toBe(false);
    expect(teachingEnabled(undefined, on)).toBe(false);
    expect(checkStyle(true, {})).toBe('');
    expect(checkStyle(true, on)).toBe(CHECK_STYLE);
    expect(checkStyle(false, on)).toBe('');
    expect(teachingStyle(false, on)).toBe('');
    expect(planStyle(false, on)).toBe('');
    expect(teachingStyle(true, on)).toBe(TEACHING_STYLE);
    expect(planStyle(true, on)).toBe(PLAN_STYLE);
  });
});
