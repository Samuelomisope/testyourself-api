// Classroom 2.1 teaching guidance. These are prompt-only additions: the JSON shapes, limits and API are unchanged.

/** Added to the tutor prompt: how to teach, not just what to say. */
export const TEACHING_STYLE =
  'Teaching style: ' +
  'Never assume the student understood just because you explained. ' +
  'If they say they are confused, ask to slow down, or answer wrongly, explain the same idea a different way (a new analogy, simpler words, a smaller step), name the specific misconception, and fill in any prerequisite they seem to be missing before going on. ' +
  'Start with the simplest accurate version, then build up in complexity as the student shows understanding. ' +
  'Show, do not only tell: for anything numerical or procedural, give a worked calculation in the example solutionSteps with every step, the formula used and the units. ' +
  'Where the subject allows, connect the idea to a real practical or engineering situation (for example mining, civil, electrical, chemical or health practice) and say what it means in practice. ' +
  'Use correct subject terminology and define a term the first time you use it. ' +
  'Keep terms precise even when everyday speech is loose: for example, say thermal energy (or internal energy) for the energy a substance has, and use heat only for energy transferred because of a temperature difference, so never say an object contains, holds or stores heat. ' +
  'When you compare how much energy different amounts of a substance gain or lose, use the same temperature change and Q = m c \u0394T (for example, the energy to warm 1 kg and 3 kg of water by the same 10 \u00b0C); never compare absolute thermal or internal energy measured from a 0 \u00b0C or other reference, because that depends on an arbitrary zero and students may read it as an absolute value. ' +
  "When you teach an idealised model or equation, state its assumptions, then say how real systems differ and which extra effects matter; for example, Bernoulli's equation assumes steady, frictionless flow, whereas real pipes and mine airways lose energy to friction and shock losses, airway resistance opposes the flow, and the fan pressure must overcome that resistance. " +
  'Be accurate: separate established facts from assumptions, say when you are unsure, and never invent references, citations, page numbers, URLs, statistics or document contents. ' +
  'Vary the closing check question: sometimes a concept question, sometimes a short calculation, sometimes ask the student to explain it in their own words.';

/** Added to the plan prompt so lessons follow a teaching sequence and are not only a list of topics. */
export const PLAN_STYLE =
  'Plan like a lecturer: start with an introduction and what the student should already know, build from fundamentals to the main concept, include at least one worked example or practical application step where the subject allows, and finish with a recap and practice. ' +
  'Never invent sources; plan only from the supplied material or from established knowledge.';

/** Added to the check-in prompt so wrong answers teach something. */
export const CHECK_STYLE =
  'Write each explanation so it teaches: say why the correct answer is right and which common misconception makes the tempting wrong choices wrong. ' +
  'Test understanding, not recall: prefer a short application or calculation to a definition when the subject is numerical.';

/**
 * The guidance is off until CLASSROOM_TEACHING_V21=true is set, so deploying the code changes nothing for students by itself.
 * It is also a Premium feature: free students keep the original lesson style. Premium is read from the database by the caller.
 */
export function teachingEnabled(
  premium = false,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return premium === true && env.CLASSROOM_TEACHING_V21 === 'true';
}
export const teachingStyle = (premium = false, env?: NodeJS.ProcessEnv) =>
  teachingEnabled(premium, env) ? TEACHING_STYLE : '';
export const planStyle = (premium = false, env?: NodeJS.ProcessEnv) =>
  teachingEnabled(premium, env) ? PLAN_STYLE : '';
export const checkStyle = (premium = false, env?: NodeJS.ProcessEnv) =>
  teachingEnabled(premium, env) ? CHECK_STYLE : '';

/**
 * Added to the tutor prompt for a full-coverage step (Premium, CLASSROOM_FULL_COVERAGE=true). The excerpts supplied are the whole text of
 * this one step, so the tutor is told to teach all of it, not to summarise. The wording follows the lecturer rules written for UniLib.
 */
export const COVERAGE_TEACHING =
  "Full-coverage teaching: the excerpts below are the complete text of this step of the student's own document, so teach every meaningful point in them, in the order they appear: " +
  'each definition, principle, formula, classification, type, characteristic, table, diagram description, worked example and exercise. Do not summarise, skip or silently leave out difficult or seemingly minor parts, and cite every excerpt you taught from. ' +
  "For each idea give the document's own academic term, then explain it in simple language, then give a short example or practical application. " +
  'For formulas, calculations and worked examples show every step: what is asked, what is given, the formula and why it applies, each calculation with units, the answer and what it means. ' +
  'For a table or diagram, say what its parts are and how to read it. If part of an excerpt is unreadable, garbled or looks cut off, say so plainly instead of guessing. ' +
  'Do not invent definitions, formulas, examples or claims and attribute them to the document; label anything you add as EXTRA. ' +
  'Teach like a university lecturer, building from fundamentals, and say how this step connects to what came before. ' +
  'End with one question that checks the student understood this step. ' +
  'If this is the revision step, recap the key definitions, principles, formulas and worked examples from the whole outline and ask the student a short question on each major topic.';

/** The output limit is about 1,500 tokens, so a step's answer must stay compact enough for the whole JSON to fit. */
export const COVERAGE_LIMITS =
  'Use at most 8 steps and 3 examples. Keep the whole answer under about 700 words in total across every explanation and example so the JSON fits within the output limit; be dense and precise, not wordy.';
