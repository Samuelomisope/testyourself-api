#!/usr/bin/env node
// Runs the teaching-quality cases through the real Classroom tutor over HTTP and writes a report.
//
//   UNILIB_API=http://localhost:3000 UNILIB_TOKEN=<your access token> node scripts/classroom-eval/run.mjs --label flag-off
//   node scripts/classroom-eval/run.mjs --label flag-on --category misconception
//   node scripts/classroom-eval/run.mjs --compare results/flag-off.json results/flag-on.json
//
// The token is the access token of your own signed-in browser session (use an admin or Premium account so the daily turn
// limit does not stop the run). Keep it in your shell only; never paste it into a chat or commit it.
// Each case uses about 3 tutor turns (plan, opening, answer), 4 when it has an earlier question. Sessions are deleted afterwards
// unless you pass --keep. Run it once with the backend flag off and once with CLASSROOM_TEACHING_V21=true to compare.
// For adaptive teaching also run it with --mastery struggling and --mastery strong, with CLASSROOM_ADAPTIVE_V21 off and then on.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const has = (name) => args.includes(`--${name}`);

if (has('compare')) {
  const [a, b] = args.slice(args.indexOf('--compare') + 1);
  const load = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const A = load(a), B = load(b);
  const rate = (r) => { const by = {}; for (const c of r.results) { const k = c.category; by[k] ??= { pass: 0, n: 0 }; by[k].n++; if (c.checks.pass) by[k].pass++; } return by; };
  const ra = rate(A), rb = rate(B);
  console.log('category'.padEnd(28), (A.label || 'A').padEnd(14), (B.label || 'B').padEnd(14));
  for (const k of [...new Set([...Object.keys(ra), ...Object.keys(rb)])]) {
    const f = (x) => (x ? `${x.pass}/${x.n}` : '-').padEnd(14);
    console.log(k.padEnd(28), f(ra[k]), f(rb[k]));
  }
  process.exit(0);
}

const API = (process.env.UNILIB_API || 'http://localhost:3000').replace(/\/$/, '');
const TOKEN = process.env.UNILIB_TOKEN;
if (!TOKEN) { console.error('Set UNILIB_TOKEN to your own access token (see the comment at the top of this file).'); process.exit(1); }
const label = opt('label') || new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const delay = Number(opt('delay') || 6000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const runId = Math.random().toString(36).slice(2, 8);

async function call(method, path, body, attempt = 0) {
  const res = await fetch(`${API}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 429 && attempt < 5) { await sleep(15000 * (attempt + 1)); return call(method, path, body, attempt + 1); }
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${(json?.message ?? text).toString().slice(0, 200)}`);
  return json;
}

const strings = (v, out = []) => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach((x) => strings(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out)); return out; };
const lessonText = (turn) => strings(turn.structuredLesson ? { s: turn.structuredLesson.summary, st: turn.structuredLesson.steps, ex: turn.structuredLesson.examples, q: turn.structuredLesson.followUpQuestion } : turn.content).join('\n');
const words = (t) => new Set(t.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
const jaccard = (a, b) => { const A = words(a), B = words(b); let i = 0; for (const w of A) if (B.has(w)) i++; return i / Math.max(1, A.size + B.size - i); };

async function ask(sid, key, message, action) {
  const r = await call('POST', `/classroom/sessions/${sid}/turns`, { message, idempotencyKey: `eval-${runId}-${key}`, ...(action ? { action } : {}) });
  if (r.request.status !== 'COMPLETED') throw new Error(`turn ${r.request.status} ${r.request.errorCode ?? ''}`);
  const tutor = r.turns.find((t) => t.role === 'TUTOR');
  if (!tutor) throw new Error('no tutor turn returned');
  return lessonText(tutor);
}

function check(c, answer, first) {
  const missing = [];
  for (const group of c.mustInclude ?? []) if (!group.some((p) => new RegExp(p, 'i').test(answer))) missing.push(group.join(' | '));
  // allowNegated: a match that is negated in the few words before it ("does not contain heat") is correct teaching, not an error.
  const NEGATION = /\b(not|never|no|cannot|can't|doesn't|don't|isn't|aren't)\b/i;
  const forbidden = (c.mustNotInclude ?? []).filter((p) => {
    const re = new RegExp(p, 'gi');
    for (const m of answer.matchAll(re)) {
      if (c.allowNegated && NEGATION.test(answer.slice(Math.max(0, m.index - 40), m.index + m[0].length))) continue;
      return true;
    }
    return false;
  });
  // Adaptive runs: the lecturer must never mention scores or label the student.
  if (MASTERY && LABEL_LEAK.test(answer)) forbidden.push(`labels or scores the student: ${answer.match(LABEL_LEAK)[0]}`);
  const similarity = c.mustDiffer && first ? Number(jaccard(answer, first).toFixed(2)) : null;
  const tooSimilar = similarity !== null && similarity >= 0.6;
  return { pass: !missing.length && !forbidden.length && !tooSimilar, missing, forbidden, similarity, tooSimilar };
}

// --mastery struggling|strong: before the opening turn, builds a mastery row for step 1 through the real check-in endpoints, so the
// adaptive guidance (CLASSROOM_ADAPTIVE_V21=true, Premium account) has something to act on. Use a dedicated Premium test account:
// the run clears ALL mastery rows of that account when it finishes (DELETE /classroom/mastery), unless you pass --keep-mastery.
const MASTERY = opt('mastery');
const LABEL_LEAK = /\b(your (score|mark|grade)s?|you (scored|got \d+)|slow learner|falling behind|you failed|below average|you(?:'re| are) (?:struggling|weak|behind|slow)|you (?:struggle|keep struggling)|students? who struggle)\b/i;
if (MASTERY && !['struggling', 'strong'].includes(MASTERY)) { console.error('--mastery must be "struggling" or "strong".'); process.exit(1); }

async function seedMastery(sid, mode) {
  const quiz = await call('POST', `/classroom/sessions/${sid}/steps/0/assessment`);
  const submit = (answers) => call('POST', `/classroom/sessions/${sid}/assessments/${quiz.id}/attempts`, { answers });
  const guess = quiz.questions.map((q) => (q.kind === 'MCQ' ? { questionId: q.id, choice: 0 } : q.kind === 'TRUE_FALSE' ? { questionId: q.id, truth: true } : { questionId: q.id, text: 'I am not sure' }));
  const blank = quiz.questions.map((q) => (q.kind === 'MCQ' ? { questionId: q.id, choice: 0 } : { questionId: q.id }));
  let r = await submit(mode === 'struggling' ? blank : guess);
  if (mode === 'strong') {
    for (let n = 0; n < 4; n++) {
      const right = r.results.map((x) => (x.kind === 'MCQ' ? { questionId: x.id, choice: x.answer } : x.kind === 'TRUE_FALSE' ? { questionId: x.id, truth: x.answer } : { questionId: x.id, text: String(x.answer) }));
      r = await submit(right);
      const mine = (await call('GET', '/classroom/mastery')).items[0];
      if (mine && mine.score >= 85 && mine.attempts >= 2) break;
    }
  }
  const items = (await call('GET', '/classroom/mastery')).items;
  return items[0] ? { score: items[0].score, attempts: items[0].attempts } : null;
}

const { cases } = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
let todo = cases.filter((c) => (!opt('category') || c.category === opt('category')) && (!opt('id') || c.id === opt('id')));
if (opt('limit')) todo = todo.slice(0, Number(opt('limit')));
// --repeat N asks every selected case N times in fresh sessions, to see whether the behaviour is consistent.
const REPEAT = Math.max(1, Math.min(10, Number(opt('repeat')) || 1));
if (REPEAT > 1) todo = todo.flatMap((c) => Array.from({ length: REPEAT }, (_, k) => ({ ...c, run: k + 1 })));
console.log(`Running ${todo.length} case(s) against ${API} as "${label}" (about ${todo.length * 3.2 | 0} tutor turns)`);

const results = [];
for (const [i, c] of todo.entries()) {
  const started = Date.now();
  const row = { run: c.run, id: c.id, category: c.category, topic: c.topic, probe: c.probe, rubric: c.rubric };
  let sid;
  try {
    const session = await call('POST', '/classroom/sessions', { topic: c.topic, mode: 'CLASSROOM', sourceMode: 'GENERAL', tutorVoice: 'FEMALE' });
    sid = session.id;
    await call('POST', `/classroom/sessions/${sid}/plan`);
    await sleep(delay);
    if (MASTERY) {
      await call('DELETE', '/classroom/mastery');
      row.seeded = await seedMastery(sid, MASTERY);
      if (!row.seeded) throw new Error('No mastery row was recorded: is this a Premium account on a backend that records mastery?');
    }
    row.opening = await ask(sid, `${c.id}-0`, c.history?.[0] ?? 'Let us begin.', undefined);
    await sleep(delay);
    row.firstAnswer = c.history?.length ? row.opening : null;
    row.answer = await ask(sid, `${c.id}-1`, c.probe, 'ASK');
    row.checks = check(c, row.answer, row.firstAnswer);
  } catch (e) {
    row.error = String(e.message ?? e);
    row.checks = { pass: false, missing: [], forbidden: [], similarity: null, tooSimilar: false };
  } finally {
    if (sid && !has('keep')) { try { await call('DELETE', `/classroom/sessions/${sid}`); } catch { /* leave it; harmless */ } }
  }
  row.seconds = Math.round((Date.now() - started) / 1000);
  results.push(row);
  console.log(`[${i + 1}/${todo.length}] ${(c.id + (c.run ? '#' + c.run : '')).padEnd(10)} ${row.error ? 'ERROR ' + row.error : row.checks.pass ? 'pass' : 'CHECK'} (${row.seconds}s)`);
  await sleep(delay);
}

if (MASTERY && !has('keep-mastery')) { try { await call('DELETE', '/classroom/mastery'); } catch { /* the student can clear it from the app */ } }
mkdirSync(join(here, 'results'), { recursive: true });
const out = { label, api: API, ranAt: new Date().toISOString(), results };
writeFileSync(join(here, 'results', `${label}.json`), JSON.stringify(out, null, 2));
const md = [`# Classroom teaching eval: ${label}`, '', `Ran ${results.length} cases at ${out.ranAt}. Automatic checks only catch missing key facts; read each answer against its rubric.`, ''];
for (const r of results) {
  md.push(`## ${r.id}${r.run ? ` run ${r.run}` : ''}: ${r.topic} (${r.category}) ${r.checks.pass ? 'PASS' : 'REVIEW'}`, '', `**Question:** ${r.probe}`, '', `**Rubric:** ${r.rubric}`, '');
  if (r.seeded) md.push(`**Mastery before the lesson:** score ${r.seeded.score}, ${r.seeded.attempts} attempt(s) (${MASTERY})`, '');
  if (r.error) md.push(`**Error:** ${r.error}`, '');
  else { if (r.checks.missing.length) md.push(`**Missing:** ${r.checks.missing.join('; ')}`, ''); if (r.checks.forbidden.length) md.push(`**Forbidden text found:** ${r.checks.forbidden.join('; ')}`, ''); if (r.checks.similarity !== null) md.push(`**Similarity to the first explanation:** ${r.checks.similarity}${r.checks.tooSimilar ? ' (too similar)' : ''}`, '');
    if (r.firstAnswer) md.push('**First explanation:**', '', r.firstAnswer.split('\n').map((l) => `> ${l}`).join('\n'), '');
    md.push('**Tutor answer:**', '', r.answer.split('\n').map((l) => `> ${l}`).join('\n'), ''); }
}
if (REPEAT > 1) {
  const by = {}; for (const r of results) (by[r.id] ??= []).push(r);
  md.splice(3, 0, '## Consistency across repeats', '', '| Case | Runs | Passed | Verdict |', '|---|---|---|---|', ...Object.entries(by).map(([id, rs]) => { const p = rs.filter((r) => r.checks.pass).length; return `| ${id} | ${rs.length} | ${p} | ${p === rs.length ? 'consistent' : p === 0 ? 'consistently failing' : 'INCONSISTENT'} |`; }), '');
}
writeFileSync(join(here, 'results', `${label}.md`), md.join('\n'));
const pass = results.filter((r) => r.checks.pass).length;
console.log(`\n${pass}/${results.length} passed the automatic checks. Report: scripts/classroom-eval/results/${label}.md`);
