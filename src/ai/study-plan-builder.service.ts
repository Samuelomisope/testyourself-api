import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CacheService } from '../redis/cache.service';
import { AIService as ProviderAIService } from '../provider/services/ai.service';
import { UploadService } from '../upload/upload.service';
import { TextExtractionService } from '../classification/services/text-extraction.service';
import { PREMIUM_SELECT, hasPremiumAccess } from '../common/premium-access';
import { computeProgress } from './study-plan-progress';
import {
  mergeEntries,
  remainingTopics,
  RescheduleError,
  weakTopics,
  mergeWeak,
  practiceWeakTopics,
  type MetaTopic,
} from './study-plan-reschedule';
import { getPlanDayNumber } from './study-plan.utils';
import { mapLimit } from '../classroom/classroom-coverage';
import { ScheduleError, buildSchedule } from './study-plan-schedule';
import {
  MAX_TOPICS,
  SyllabusTopic,
  assembleSyllabus,
  batchChunks,
  buildSyllabusPrompt,
  headingFallback,
  parseSyllabusStarts,
  toChunks,
} from './study-plan-syllabus';
import {
  DayJob,
  WrittenDay,
  buildDayPrompt,
  composeEntry,
  readDays,
} from './study-plan-validate';

const PDF_PAGE_LIMIT = 400;
const MAX_CHARS = 300_000;
const MIN_CHARS = 300;
const SYLLABUS_TTL_SECONDS = 3 * 60 * 60;
const DAYS_PER_CALL = 4;
const PARALLEL_CALLS = 3;
/**
 * Render ends a request after about 100 seconds. No new AI call is started after this long, so the answer can still be sent in
 * time. Whatever was not reached uses the document's own headings (syllabus) or plain task text (daily tasks), and is disclosed.
 */
export const STEP_BUDGET_MS = 55_000;
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type SourceInfo = {
  kind: 'LIBRARY' | 'UPLOAD' | 'PASTE';
  materialId?: string | null;
  title: string;
  chars: number;
  pagesRead: number | null;
  totalPages: number | null;
  method: string | null;
};
type Cached = {
  course: string;
  source: SourceInfo;
  warnings: string[];
  topics: SyllabusTopic[];
};
export type ConfirmedTopic = { id: string; title: string; subtopics: string[] };
export type BuildInput = {
  syllabusId: string;
  course: string;
  courseCode: string | null;
  examDate: string;
  hoursPerDay: number;
  studyWeekdays: number[];
  topics: ConfirmedTopic[];
};

const clean = (v: unknown, max: number) =>
  typeof v === 'string'
    ? v
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
/** The student's calendar date. UniLib students are in Nigeria, so the plan's days follow Lagos time, not the server's. */
export const lagosToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);

function extractJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  const first = cleaned.indexOf('{');
  for (const candidate of [
    cleaned,
    first >= 0 ? cleaned.slice(first, cleaned.lastIndexOf('}') + 1) : '',
  ]) {
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      /* next */
    }
  }
  return null;
}

/**
 * The full exam study plan (Premium). The AI reads the material and writes the daily tasks; the server decides the schedule
 * (study-plan-schedule.ts) and checks everything the AI returns (study-plan-validate.ts).
 */
@Injectable()
export class StudyPlanBuilderService {
  private readonly logger = new Logger(StudyPlanBuilderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly ai: ProviderAIService,
    private readonly uploads: UploadService,
    private readonly extractor: TextExtractionService,
  ) {}

  async requirePremium(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PREMIUM_SELECT,
    });
    if (!hasPremiumAccess(user))
      throw new ForbiddenException(
        'The full exam study plan is a Premium feature. The simple study plan is free.',
      );
  }

  /** Step 1: read the material and list its topics and subtopics, for the student to review. Nothing is scheduled yet. */
  async extractSyllabus(
    userId: string,
    input: {
      course: string;
      materialId?: string;
      text?: string;
      file?: { buffer: Buffer; mimetype: string; originalname: string };
    },
  ) {
    await this.requirePremium(userId);
    const warnings: string[] = [];
    const { text, source } = await this.readSource(userId, input, warnings);
    const chunks = toChunks(text);
    const batches = batchChunks(chunks);
    let failed = 0;
    let late = 0;
    const deadline = Date.now() + STEP_BUDGET_MS;
    const results = await mapLimit(
      batches,
      PARALLEL_CALLS,
      async (batch, i) => {
        if (Date.now() > deadline) {
          late += 1;
          failed += 1;
          return headingFallback(batch);
        }
        try {
          const reply = await this.ai.generate(
            buildSyllabusPrompt(input.course, batch, i === 0),
          );
          const starts =
            reply.providerUsed === 'none'
              ? null
              : parseSyllabusStarts(extractJson(reply.text), batch);
          if (starts) return starts;
        } catch (error) {
          this.logger.warn(
            `Study plan syllabus batch ${i + 1}/${batches.length} failed: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
        failed += 1;
        return headingFallback(batch);
      },
    );
    if (failed === batches.length)
      throw new BadGatewayException(
        'The tutor could not read this material right now. Nothing was used. Try again in a moment.',
      );
    if (failed)
      warnings.push(
        `${failed} of ${batches.length} parts of the document could not be analysed by the AI${late ? ` (${late} ran out of time on a long document)` : ''}, so their topics come from the document's own headings and may be missing subtopics. Check them below.`,
      );
    const { topics, joined } = assembleSyllabus(chunks, results.flat());
    if (!topics.length)
      throw new BadRequestException(
        'No topics could be found in this material.',
      );
    if (joined)
      warnings.push(
        `The material has more than ${MAX_TOPICS} topics, so neighbouring ones were grouped. Their titles are kept as subtopics.`,
      );

    const syllabusId = randomUUID();
    const cached: Cached = {
      course: clean(input.course, 150),
      source,
      warnings,
      topics,
    };
    await this.cache.set(
      `studyplan:syllabus:${userId}:${syllabusId}`,
      cached,
      SYLLABUS_TTL_SECONDS,
    );
    return {
      syllabusId,
      source,
      warnings,
      topics: topics.map(({ excerpt: _excerpt, ...t }) => (void _excerpt, t)),
    };
  }

  /** Step 2: schedule (server), tasks (AI, validated), then save as the student's active plan. */
  async buildPlan(userId: string, input: BuildInput, now = new Date()) {
    await this.requirePremium(userId);
    const cached = await this.cache.get<Cached>(
      `studyplan:syllabus:${userId}:${input.syllabusId}`,
    );
    if (!cached)
      throw new NotFoundException(
        'Your syllabus has expired. Read the material again to continue.',
      );
    const byId = new Map(cached.topics.map((t) => [t.id, t]));
    const confirmed: SyllabusTopic[] = [];
    const seen = new Set<string>();
    for (const c of input.topics) {
      const base = byId.get(c.id);
      if (!base || seen.has(c.id)) continue;
      seen.add(c.id);
      const title = clean(c.title, 120) || base.title;
      const subtopics = [
        ...new Set(c.subtopics.map((s) => clean(s, 100)).filter(Boolean)),
      ].slice(0, 12);
      confirmed.push({ ...base, title, subtopics });
    }
    if (!confirmed.length)
      throw new BadRequestException('Keep at least one topic in the syllabus.');
    const excluded = cached.topics
      .filter((t) => !seen.has(t.id))
      .map((t) => ({ id: t.id, title: t.title }));

    let schedule;
    const today = lagosToday(now);
    try {
      schedule = buildSchedule({
        today,
        examDate: input.examDate,
        hoursPerDay: input.hoursPerDay,
        studyWeekdays: input.studyWeekdays,
        topics: confirmed.map((t) => ({
          id: t.id,
          title: t.title,
          subtopics: t.subtopics.length,
          chars: t.chars,
          complexity: t.complexity,
          calculations: t.calculations,
        })),
      });
    } catch (error) {
      if (error instanceof ScheduleError)
        throw new BadRequestException(error.message);
      throw error;
    }

    const topicOf = new Map(confirmed.map((t) => [t.id, t]));
    const jobs: DayJob[] = schedule.days.map((day) => ({
      day,
      topics: day.topicIds
        .map((id) => topicOf.get(id))
        .filter((t): t is SyllabusTopic => !!t),
    }));
    const { done: written, skipped } = await this.writeDays(
      cached.course,
      jobs.filter((j) => j.day.slots.length),
    );
    const entries = jobs.map((job) =>
      composeEntry(job, written.get(job.day.day) ?? null),
    );
    const studyEntries = entries.filter((e) => e.activities.length);
    const fallbackDays = studyEntries.filter((e) => !e.aiWritten).length;
    // Running out of time is not the AI failing: the plan is still saved, with the rest in plain words. Only when the AI wrote nothing at all is it refused.
    const tooMuchFailed = skipped
      ? written.size === 0
      : fallbackDays > studyEntries.length / 2;
    if (studyEntries.length && tooMuchFailed) {
      throw new BadGatewayException(
        'The tutor could not write your daily tasks right now. Nothing was saved. Try again in a moment.',
      );
    }

    const warnings = [...cached.warnings, ...schedule.warnings];
    if (fallbackDays)
      warnings.push(
        `${fallbackDays} day${fallbackDays === 1 ? '' : 's'} ${skipped ? 'ran out of time on a long plan, so ' : 'could not be written in detail by the AI and '}${fallbackDays === 1 ? 'has' : 'have'} plainer instructions taken from your syllabus.`,
      );
    if (excluded.length)
      warnings.push(
        `You removed ${excluded.length} topic${excluded.length === 1 ? '' : 's'} from the syllabus, so ${excluded.length === 1 ? 'it is' : 'they are'} not in this plan.`,
      );
    const titleOf = (id: string) => topicOf.get(id)?.title ?? id;
    const planInfo = {
      version: 1,
      courseCode: input.courseCode,
      source: cached.source,
      topics: confirmed.map((t) => ({
        id: t.id,
        title: t.title,
        subtopics: t.subtopics,
        startPercent: t.startPercent,
        endPercent: t.endPercent,
        heading: t.heading,
        chars: t.chars,
        complexity: t.complexity,
        calculations: t.calculations,
      })),
      excluded,
      combined: schedule.groups
        .filter((g) => g.topicIds.length > 1)
        .map((g) => g.topicIds.map(titleOf)),
      notCovered: schedule.uncovered.map((id) => ({ id, title: titleOf(id) })),
      warnings,
      summary: schedule.summary,
      aiDays: studyEntries.length - fallbackDays,
      fallbackDays,
      studyWeekdays: input.studyWeekdays,
    };

    const subject = input.courseCode
      ? `${input.courseCode} – ${cached.course}`
      : cached.course;
    const plan = await this.prisma.$transaction(async (tx) => {
      await tx.studyPlan.updateMany({
        where: { userId, active: true },
        data: { active: false },
      });
      return tx.studyPlan.create({
        data: {
          userId,
          subject: subject.slice(0, 200),
          examDate: new Date(`${input.examDate}T00:00:00Z`),
          daysAvailable: schedule.summary.calendarDays,
          hoursPerDay: Math.max(1, Math.round(input.hoursPerDay)),
          startDate: new Date(`${today}T00:00:00+01:00`),
          entries: entries as never,
          active: true,
          meta: planInfo as never,
          sourceMaterialId: cached.source.materialId ?? null,
        },
      });
    });
    return {
      plan,
      summary: schedule.summary,
      warnings,
      aiDays: planInfo.aiDays,
      fallbackDays,
    };
  }

  /** Progress for one of the student's plans, calculated from its days and ticked tasks. */
  async getProgress(userId: string, planId: string, now = new Date()) {
    const plan = await this.prisma.studyPlan.findFirst({
      where: { id: planId, userId },
    });
    if (!plan) throw new NotFoundException('Study plan not found.');
    const progress = computeProgress(plan, now);
    const meta = (
      plan.meta && typeof plan.meta === 'object' ? plan.meta : {}
    ) as { topics?: MetaTopic[] };
    let weak: ReturnType<typeof weakTopics> = [];
    if (meta.topics?.length) {
      const rows = await this.prisma.classroomAttempt.findMany({
        where: { userId, createdAt: { gte: plan.startDate } },
        select: {
          score: true,
          total: true,
          assessment: { select: { session: { select: { title: true } } } },
        },
        take: 500,
      });
      weak = weakTopics(
        rows.map((r) => ({
          title: r.assessment?.session?.title ?? '',
          score: r.score,
          total: r.total,
        })),
        meta.topics,
      );
    }
    if (meta.topics?.length) {
      const practice = await this.prisma.practiceResult.findMany({
        where: { userId, planId: plan.id },
        select: { topics: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      weak = mergeWeak(weak, practiceWeakTopics(practice, meta.topics));
    }
    return { ...progress, weakTopics: weak };
  }

  /**
   * Tags each quiz question with the plan topic it belongs to, in a separate small AI call so the cached quiz is untouched.
   * Any failure returns the questions as they were: no tags is better than wrong tags.
   */
  async tagQuestions<T extends { question?: string }>(
    userId: string,
    planId: string,
    questions: T[],
  ): Promise<Array<T & { topicId?: string }>> {
    try {
      const plan = await this.prisma.studyPlan.findFirst({
        where: { id: planId, userId },
        select: { meta: true },
      });
      const topics = (
        (plan?.meta as { topics?: MetaTopic[] } | null)?.topics ?? []
      ).slice(0, 60);
      if (!topics.length || !questions.length) return questions;
      const prompt =
        'Match each exam question to the ONE course topic it is about. Answer only with JSON: {"tags":[{"q":1,"topic":"T2"}]}. ' +
        'Leave a question out if no topic clearly fits.\nTopics:\n' +
        topics.map((t, i) => `T${i + 1}. ${t.title}`).join('\n') +
        '\nQuestions:\n' +
        questions
          .map((q, i) => `${i + 1}. ${String(q.question ?? '').slice(0, 300)}`)
          .join('\n');
      const reply = await this.ai.generate(prompt);
      if (reply.providerUsed === 'none') return questions;
      const tags = (
        extractJson(reply.text) as {
          tags?: Array<{ q?: unknown; topic?: unknown }>;
        } | null
      )?.tags;
      if (!Array.isArray(tags)) return questions;
      const out: Array<T & { topicId?: string }> = questions.map((q) => ({
        ...q,
      }));
      for (const t of tags) {
        const qi = Number(t?.q) - 1;
        const ti = Number(String(t?.topic).replace(/^T/i, '')) - 1;
        if (
          Number.isInteger(qi) &&
          Number.isInteger(ti) &&
          out[qi] &&
          topics[ti]
        )
          out[qi].topicId = topics[ti].id;
      }
      return out;
    } catch (error) {
      this.logger.warn(
        `Quiz topic tagging failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return questions;
    }
  }

  /** Plans the days that are left for the topics not yet finished. Preview writes nothing; confirm asks the AI for the words and saves. */
  async reschedule(
    userId: string,
    planId: string,
    confirm: boolean,
    now = new Date(),
  ) {
    await this.requirePremium(userId);
    const plan = await this.prisma.studyPlan.findFirst({
      where: { id: planId, userId },
    });
    if (!plan) throw new NotFoundException('Study plan not found.');
    const meta = (
      plan.meta && typeof plan.meta === 'object' ? plan.meta : null
    ) as {
      topics?: MetaTopic[];
      studyWeekdays?: number[];
      summary?: { hoursPerDay?: number };
      warnings?: string[];
      history?: unknown[];
      reschedules?: unknown[];
    } | null;
    if (!meta?.topics?.length || !plan.examDate)
      throw new BadRequestException(
        'Only a full exam plan can be rescheduled.',
      );
    const progress = computeProgress(plan, now);
    const todayDay = getPlanDayNumber(plan.startDate, now);
    const today = lagosToday(now);
    const examDate = plan.examDate.toISOString().slice(0, 10);

    let remaining;
    let schedule;
    try {
      remaining = remainingTopics(meta.topics, progress);
      schedule = buildSchedule({
        today,
        examDate,
        hoursPerDay: meta.summary?.hoursPerDay ?? plan.hoursPerDay,
        studyWeekdays: meta.studyWeekdays?.length
          ? meta.studyWeekdays
          : [0, 1, 2, 3, 4, 5, 6],
        topics: remaining.topics,
      });
    } catch (error) {
      if (error instanceof ScheduleError || error instanceof RescheduleError)
        throw new BadRequestException(error.message);
      throw error;
    }
    const titleOf = new Map(meta.topics.map((t) => [t.id, t.title]));
    const dayView = (d: (typeof schedule.days)[number]) => ({
      day: d.day + todayDay - 1,
      date: d.date,
      type: d.type,
      minutes: d.minutes,
      topics: d.topicIds.map((id) => titleOf.get(id) ?? id),
    });
    if (!confirm) {
      return {
        applied: false,
        todayDay,
        topics: remaining.kept.map((t) => t.title),
        notCovered: schedule.uncovered.map((id) => titleOf.get(id) ?? id),
        warnings: schedule.warnings,
        days: schedule.days.map(dayView),
        note: 'Today and later days are replaced. Ticks on those days are cleared. Earlier days stay as they are.',
      };
    }

    const topicOf = new Map(
      remaining.kept.map((t) => [
        t.id,
        {
          id: t.id,
          title: t.title,
          summary: '',
          subtopics: t.subtopics ?? [],
          excerpt: '',
        },
      ]),
    );
    const jobs: DayJob[] = schedule.days.map((day) => ({
      day,
      topics: day.topicIds
        .map((id) => topicOf.get(id))
        .filter((t): t is NonNullable<typeof t> => !!t),
    }));
    const { done: written, skipped } = await this.writeDays(
      plan.subject,
      jobs.filter((j) => j.day.slots.length),
    );
    const fresh = jobs.map((job) =>
      composeEntry(job, written.get(job.day.day) ?? null),
    );
    const study = fresh.filter((e) => e.activities.length);
    const fallbackDays = study.filter((e) => !e.aiWritten).length;
    if (
      study.length &&
      (skipped ? written.size === 0 : fallbackDays > study.length / 2)
    )
      throw new BadGatewayException(
        'The tutor could not write your new tasks right now. Nothing was changed. Try again in a moment.',
      );

    const merged = mergeEntries(
      (Array.isArray(plan.entries) ? plan.entries : []) as never,
      fresh as never,
      todayDay,
      (plan.completedTasks && typeof plan.completedTasks === 'object'
        ? plan.completedTasks
        : {}) as Record<string, number[]>,
    );
    const nextMeta = {
      ...meta,
      warnings: [...(meta.warnings ?? []), ...schedule.warnings],
      history: [
        ...(meta.history ?? []),
        { at: now.toISOString(), fromDay: todayDay, entries: merged.dropped },
      ].slice(-3),
      reschedules: [
        ...(meta.reschedules ?? []),
        {
          at: now.toISOString(),
          fromDay: todayDay,
          topics: remaining.kept.length,
        },
      ].slice(-10),
    };
    const updated = await this.prisma.studyPlan.update({
      where: { id: plan.id },
      data: {
        entries: merged.entries as never,
        completedTasks: merged.completedTasks as never,
        meta: nextMeta as never,
      },
    });
    return {
      applied: true,
      plan: updated,
      fallbackDays,
      warnings: schedule.warnings,
    };
  }

  /**
   * What UniLib actually has for this plan, so the app only shows links that lead somewhere: the source material, past questions for the
   * course code, and flashcard decks made from the material. Nothing here is guessed.
   */
  async getResources(userId: string, planId: string) {
    const plan = await this.prisma.studyPlan.findFirst({
      where: { id: planId, userId },
    });
    if (!plan) throw new NotFoundException('Study plan not found.');
    const meta = (
      plan.meta && typeof plan.meta === 'object' ? plan.meta : {}
    ) as { courseCode?: string | null; source?: { title?: string } };
    const visible = [{ isPublic: true }, { userId }];

    let material: { id: string; title: string } | null = null;
    if (plan.sourceMaterialId) {
      const row = await this.prisma.studyMaterial.findFirst({
        where: { id: plan.sourceMaterialId, isDeleted: false, OR: visible },
        select: { id: true, title: true },
      });
      material = row ?? null;
    }

    const code = (meta.courseCode ?? '').trim();
    let pastQuestions: {
      available: boolean;
      count: number;
      course: string | null;
    } = { available: false, count: 0, course: code || null };
    if (code) {
      const variants = [
        ...new Set([
          code,
          code.replace(/\s+/g, ''),
          code.replace(/^([A-Za-z]+)\s*(\d)/, '$1 $2'),
        ]),
      ];
      const count = await this.prisma.studyMaterial.count({
        where: {
          isPastQuestion: true,
          isDeleted: false,
          classificationStatus: { not: 'DUPLICATE' },
          AND: [
            { OR: visible },
            {
              OR: variants.flatMap((v) => [
                {
                  courseRef: {
                    code: { equals: v, mode: 'insensitive' as const },
                  },
                },
                { course: { contains: v, mode: 'insensitive' as const } },
              ]),
            },
          ],
        },
      });
      pastQuestions = { available: count > 0, count, course: code };
    }

    let flashcards: {
      available: boolean;
      count: number;
      decks: Array<{ id: string; title: string }>;
    } = { available: false, count: 0, decks: [] };
    if (plan.sourceMaterialId) {
      const decks = await this.prisma.flashcardDeck.findMany({
        where: { sourceMaterialId: plan.sourceMaterialId, OR: visible },
        select: { id: true, title: true },
        orderBy: { createdAt: 'desc' },
        take: 3,
      });
      flashcards = { available: decks.length > 0, count: decks.length, decks };
    }

    return { material, pastQuestions, flashcards, courseCode: code || null };
  }

  /** The AI writes the tasks a few days at a time. Days that come back wrong get one more try, then are left for the fallback. */
  private async writeDays(
    course: string,
    jobs: DayJob[],
  ): Promise<{ done: Map<number, WrittenDay>; skipped: number }> {
    const done = new Map<number, WrittenDay>();
    const deadline = Date.now() + STEP_BUDGET_MS;
    let skipped = 0;
    for (let pass = 0; pass < 2; pass++) {
      const todo = jobs.filter((j) => !done.has(j.day.day));
      if (!todo.length) break;
      const groups: DayJob[][] = [];
      for (let i = 0; i < todo.length; i += DAYS_PER_CALL)
        groups.push(todo.slice(i, i + DAYS_PER_CALL));
      let passSkipped = 0;
      await mapLimit(groups, PARALLEL_CALLS, async (group) => {
        if (Date.now() > deadline) {
          passSkipped += group.length;
          return;
        }
        try {
          const reply = await this.ai.generate(buildDayPrompt(course, group));
          if (reply.providerUsed === 'none') return;
          for (const [day, value] of readDays(extractJson(reply.text), group))
            done.set(day, value);
        } catch (error) {
          this.logger.warn(
            `Study plan task call failed: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      });
      skipped = passSkipped;
    }
    return { done, skipped: Math.min(skipped, jobs.length) };
  }

  private async readSource(
    userId: string,
    input: {
      materialId?: string;
      text?: string;
      file?: { buffer: Buffer; mimetype: string; originalname: string };
    },
    warnings: string[],
  ) {
    let text = '';
    let source: SourceInfo;
    if (input.materialId) {
      const material = await this.prisma.studyMaterial.findUnique({
        where: { id: input.materialId },
      });
      if (
        !material ||
        material.isDeleted ||
        (!material.isPublic && material.userId !== userId)
      )
        throw new NotFoundException('Study material not found.');
      const mime = /pdf/i.test(material.fileType)
        ? 'application/pdf'
        : /docx|wordprocessingml/i.test(material.fileType)
          ? DOCX
          : material.fileType;
      let read: Awaited<
        ReturnType<TextExtractionService['extractText']>
      > | null = null;
      try {
        // Read the whole file again: the text saved when the material was uploaded may only cover its first pages.
        read = await this.extractor.extractText(
          await this.uploads.downloadFile(material.fileUrl),
          mime,
          { pdfPageLimit: PDF_PAGE_LIMIT },
        );
      } catch (error) {
        this.logger.warn(
          `Study plan could not re-read material ${material.id}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
      text = read?.text ?? '';
      let pagesRead = read?.pagesRead ?? null;
      let totalPages = read?.totalPages ?? null;
      if (
        text.length < MIN_CHARS &&
        material.extractedText &&
        material.extractedText.length >= MIN_CHARS
      ) {
        text = material.extractedText;
        pagesRead = null;
        totalPages = null;
        warnings.push(
          'The full file could not be read again, so the text saved when it was uploaded was used. It may not cover the whole document.',
        );
      }
      source = {
        kind: 'LIBRARY',
        materialId: material.id,
        title: clean(material.title, 150),
        chars: 0,
        pagesRead,
        totalPages,
        method: read?.method ?? null,
      };
    } else if (input.file) {
      const read = await this.extractor.extractText(
        input.file.buffer,
        input.file.mimetype,
        { pdfPageLimit: PDF_PAGE_LIMIT },
      );
      text = read.text;
      source = {
        kind: 'UPLOAD',
        title: clean(input.file.originalname, 150),
        chars: 0,
        pagesRead: read.pagesRead ?? null,
        totalPages: read.totalPages ?? null,
        method: read.method,
      };
    } else {
      text = clean(input.text ?? '', MAX_CHARS * 2).length
        ? (input.text ?? '').replace(/\u0000/g, '').trim()
        : '';
      source = {
        kind: 'PASTE',
        title: 'Pasted course outline',
        chars: 0,
        pagesRead: null,
        totalPages: null,
        method: null,
      };
    }
    if (text.length < MIN_CHARS)
      throw new BadRequestException(
        'Not enough readable text was found. Try a text-based PDF or DOCX, or paste the course outline.',
      );
    if (
      source.pagesRead &&
      source.totalPages &&
      source.pagesRead < source.totalPages
    )
      warnings.push(
        `Only the first ${source.pagesRead} of ${source.totalPages} pages could be read. Topics from the rest of the document are not in this syllabus.`,
      );
    if (source.method === 'OCR')
      warnings.push(
        'This looks like a scanned document. Only its first pages are read with text recognition, so topics from later pages may be missing or misread.',
      );
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS);
      warnings.push(
        `The material is very long. Only the first ${MAX_CHARS.toLocaleString('en-US')} characters were read, so topics near the end may be missing.`,
      );
    }
    source.chars = text.length;
    return { text, source };
  }
}
