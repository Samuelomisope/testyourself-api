import { BadRequestException, Controller, Post, Get, Body, Patch, Param, Query, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AiService } from './ai.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../common/decorators/current-user.decorator';
import { Throttle } from '@nestjs/throttler';
import { StudyPlanCoachService } from './study-plan-coach.service';
import { StudyPlanBuilderService } from './study-plan-builder.service';
import { ActivityTrackingService } from '../activity/activity-tracking.service';
import { validateUploadedFile } from '../common/file-signature';


const MAX_AI_FILE_SIZE = 15 * 1024 * 1024;
const ALLOWED_AI_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const aiFileInterceptorOptions = {
  limits: { fileSize: MAX_AI_FILE_SIZE },
  fileFilter: (_request: unknown, file: Express.Multer.File, callback: (error: Error | null, acceptFile: boolean) => void) => {
    if (!ALLOWED_AI_MIME_TYPES.has(file.mimetype)) {
      callback(new BadRequestException('Only PDF, JPEG, PNG, and WebP files are supported.'), false);
      return;
    }
    callback(null, true);
  },
};

const PLAN_MIME_TYPES = new Set(['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
const planFileInterceptorOptions = {
  limits: { fileSize: MAX_AI_FILE_SIZE },
  fileFilter: (_request: unknown, file: Express.Multer.File, callback: (error: Error | null, acceptFile: boolean) => void) => {
    if (!PLAN_MIME_TYPES.has(file.mimetype)) {
      callback(new BadRequestException('Upload a PDF or Word (DOCX) file, or paste the course outline.'), false);
      return;
    }
    callback(null, true);
  },
};

function validateSessionId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException('Invalid session ID.');
  }
  return value;
}

function validateCount(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > maximum) {
    throw new BadRequestException(`Count must be a whole number between 1 and ${maximum}.`);
  }
  return count;
}

function validateText(value: unknown, field: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 30_000) {
    throw new BadRequestException(`${field} must be text of 30,000 characters or fewer.`);
  }
  return value;
}

function validateDifficulty(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'Medium';
  if (!['Easy', 'Medium', 'Hard'].includes(String(value))) {
    throw new BadRequestException('Difficulty must be Easy, Medium, or Hard.');
  }
  return String(value);
}

function validateMaterialId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException('Invalid material ID.');
  }
  return value;
}

@Controller('ai')
@UseGuards(JwtAuthGuard)
@Throttle({ default: { limit: 15, ttl: 60_000 } })
export class AiController {
 constructor(
     private readonly aiService: AiService,
     private readonly coachService: StudyPlanCoachService,
     private readonly planBuilder: StudyPlanBuilderService,
     private readonly activity: ActivityTrackingService,
   ) {}


@Post('quiz')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async generateQuiz(
  @Body() body: { text: string; count?: number; difficulty?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const text = validateText(body.text, 'Text');
  if (!text && !file) throw new BadRequestException('Provide text or a supported file.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
 const count = validateCount(body.count, 5, 20);
const difficulty = validateDifficulty(body.difficulty);
const result = await this.aiService.generateQuiz(user.sub, text, count, difficulty, fileData, fileMimeType);
void this.activity.record(user.sub, {
  eventType: 'student_generated_questions',
  payload: { count, difficulty },
 });
return result;
 }

  // Generate quiz from an existing library material
 @Post('quiz/from-material')
async generateQuizFromMaterial(
  @Body() body: { materialId: string; count?: number; difficulty?: string; planId?: string },
  @CurrentUser() user: AuthUser,
) {
  if (typeof body.materialId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.materialId)) {
    throw new BadRequestException('A valid material ID is required.');
  }
  const count = validateCount(body.count, 5, 20);
  const difficulty = validateDifficulty(body.difficulty);
 const result = await this.aiService.generateQuizFromMaterial(user.sub, body.materialId, count, difficulty);
  void this.activity.record(user.sub, {
    eventType: 'student_generated_questions',
    materialId: body.materialId,
    payload: { count, difficulty },
  });
  const planId = body.planId == null ? null : validateMaterialId(body.planId);
  const questions = (result as { questions?: Array<{ question?: string }> })?.questions;
  if (planId && Array.isArray(questions)) {
    return { ...(result as object), questions: await this.planBuilder.tagQuestions(user.sub, planId, questions) };
  }
  return result;
 }

 @Post('ask')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async askQuestion(
  @Body() body: { question: string; history?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() _user: AuthUser,
) {
  const question = validateText(body.question, 'Question');
  const history = validateText(body.history, 'History');
  if (!question && !file) throw new BadRequestException('Provide a question or a supported file.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  return this.aiService.askQuestion(question, fileData, fileMimeType, history);
}

@Post('summarize')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async summarize(
  @Body() body: { text: string; style?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const text = validateText(body.text, 'Text');
  if (!text && !file) throw new BadRequestException('Provide text or a supported file.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  const style = ['Bullet points', 'Short paragraph', 'Key terms only'].includes(body.style ?? '') ? body.style : 'Bullet points';
  return this.aiService.summarize(user.sub, text, style, fileData, fileMimeType);
}

 @Post('explain/from-material')
async explainFromMaterial(@Body() body: { materialId: string; level?: string }, @CurrentUser() user: AuthUser) {
  const materialId = validateMaterialId(body.materialId);
  if (!materialId) throw new BadRequestException('A valid material ID is required.');
  const level = ['Simple', 'Detailed', "Like I'm 5"].includes(body.level ?? '') ? body.level : 'Detailed';
  return this.aiService.explainFromMaterial(user.sub, materialId, level);
}

@Post('revision')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async generateRevisionMaterial(
  @Body() body: { text?: string; materialId?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const text = validateText(body.text, 'Text');
  const materialId = validateMaterialId(body.materialId);
  if (!text && !file && !materialId) throw new BadRequestException('Provide text, a file, or a material ID.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  return this.aiService.generateRevisionMaterial(user.sub, text, fileData, fileMimeType, materialId);
}

@Post('practice')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async generatePracticeProblems(
  @Body() body: { text?: string; count?: number; difficulty?: string; materialId?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const text = validateText(body.text, 'Text');
  const materialId = validateMaterialId(body.materialId);
  if (!text && !file && !materialId) throw new BadRequestException('Provide text, a file, or a material ID.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  const count = validateCount(body.count, 5, 20);
  const difficulty = validateDifficulty(body.difficulty);
  const result = await this.aiService.generatePracticeProblems(
    user.sub, text, count, difficulty, fileData, fileMimeType, materialId,
  );
  void this.activity.record(user.sub, {
    eventType: 'student_generated_questions',
    materialId,
    payload: { count, difficulty },
  });
  return result;
 }
  @Post('chat')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async chat(
  @Body() body: { sessionId?: string; question: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const question = validateText(body.question, 'Question');
  const sessionId = validateSessionId(body.sessionId);
  if (!question && !file) throw new BadRequestException('Provide a question or a supported file.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  return this.aiService.chat(user.sub, sessionId, question, fileData, fileMimeType);
}

@Get('chat')
async listChatSessions(@CurrentUser() user: AuthUser) {
  return this.aiService.listChatSessions(user.sub);
}

@Get('chat/:id')
async getChatSession(@Param('id') id: string, @CurrentUser() user: AuthUser) {
  return this.aiService.getChatSession(user.sub, validateSessionId(id)!);
}

@Post('explain')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async explain(
  @Body() body: { text: string; level?: string; continueFrom?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const text = validateText(body.text, 'Text');
  const continueFrom = validateText(body.continueFrom, 'Continuation');
  if (!text && !file && !continueFrom) throw new BadRequestException('Provide text or a supported file.');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;
  const level = ['Simple', 'Detailed', "Like I'm 5"].includes(body.level ?? '') ? body.level : 'Detailed';
const result = await this.aiService.explain(user.sub, text, level, fileData, fileMimeType, continueFrom || undefined);
  if (!continueFrom) {
    void this.activity.record(user.sub, {
      eventType: 'student_requested_explanation',
      payload: { level: level as string },
    });
  }
  return result;
 }
@Post('study-plan')
@UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
async generateStudyPlan(
  @Body() body: { subject: string; examDate?: string; daysAvailable?: number; hoursPerDay?: number; text?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const subject = validateText(body.subject, 'Subject');
  if (!subject) throw new BadRequestException('Provide a subject or course to study.');
  const text = validateText(body.text, 'Text');
  if (file) validateUploadedFile(file);
  const fileData = file ? file.buffer.toString('base64') : undefined;
  const fileMimeType = file ? file.mimetype : undefined;

  const daysAvailable = validateCount(body.daysAvailable, 7, 90);
  const hoursPerDay = body.hoursPerDay !== undefined ? Number(body.hoursPerDay) : 2;
  if (!Number.isFinite(hoursPerDay) || hoursPerDay <= 0 || hoursPerDay > 12) {
    throw new BadRequestException('Hours per day must be a number between 1 and 12.');
  }

  return this.aiService.generateStudyPlan(user.sub, subject, daysAvailable, hoursPerDay, body.examDate, text, fileData, fileMimeType);
}

/** Premium: read a course material and list its topics and subtopics for the student to review. Nothing is scheduled yet. */
@Post('study-plan/syllabus')
@Throttle({ default: { limit: 4, ttl: 60_000 } })
@UseInterceptors(FileInterceptor('file', planFileInterceptorOptions))
async extractStudyPlanSyllabus(
  @Body() body: { course?: string; materialId?: string; text?: string },
  @UploadedFile() file: Express.Multer.File,
  @CurrentUser() user: AuthUser,
) {
  const course = validateText(body.course, 'Course');
  if (!course) throw new BadRequestException('Enter the course title.');
  const materialId = validateMaterialId(body.materialId);
  const text = typeof body.text === 'string' ? body.text : '';
  if (file) validateUploadedFile(file);
  const given = [materialId, file, text.trim()].filter(Boolean).length;
  if (given !== 1) throw new BadRequestException('Choose one source: a library material, an uploaded file, or a pasted course outline.');
  return this.planBuilder.extractSyllabus(user.sub, { course, materialId, text, file });
}

/** Premium: the server schedules, the AI writes the daily tasks, and the plan is saved as the active plan. */
@Post('study-plan/build')
@Throttle({ default: { limit: 3, ttl: 60_000 } })
async buildStudyPlan(@Body() body: Record<string, unknown>, @CurrentUser() user: AuthUser) {
  const course = validateText(body.course, 'Course');
  if (!course) throw new BadRequestException('Enter the course title.');
  const syllabusId = typeof body.syllabusId === 'string' && /^[0-9a-f-]{36}$/i.test(body.syllabusId) ? body.syllabusId : '';
  if (!syllabusId) throw new BadRequestException('Read your material first.');
  const examDate = typeof body.examDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.examDate) ? body.examDate : '';
  if (!examDate) throw new BadRequestException('The exam date is required.');
  const hoursPerDay = Number(body.hoursPerDay);
  if (!Number.isFinite(hoursPerDay) || hoursPerDay < 0.5 || hoursPerDay > 12) throw new BadRequestException('Study hours per day must be between 0.5 and 12.');
  const days = Array.isArray(body.studyWeekdays) ? body.studyWeekdays.map(Number) : [];
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || days.length > 7) throw new BadRequestException('Choose the days of the week you can study.');
  const topics = Array.isArray(body.topics) ? body.topics : [];
  if (!topics.length || topics.length > 150) throw new BadRequestException('Keep between 1 and 150 topics.');
  const confirmed = topics.map((t: any) => ({
    id: typeof t?.id === 'string' ? t.id.slice(0, 20) : '',
    title: typeof t?.title === 'string' ? t.title : '',
    subtopics: Array.isArray(t?.subtopics) ? t.subtopics.filter((s: unknown) => typeof s === 'string').slice(0, 12) : [],
  }));
  const courseCode = typeof body.courseCode === 'string' && body.courseCode.trim() ? body.courseCode.trim().slice(0, 20) : null;
  return this.planBuilder.buildPlan(user.sub, { syllabusId, course, courseCode, examDate, hoursPerDay, studyWeekdays: [...new Set(days)], topics: confirmed });
}

@Get('study-plan/:id/progress')
@Throttle({ default: { limit: 30, ttl: 60_000 } })
async getStudyPlanProgress(@Param('id') id: string, @CurrentUser() user: AuthUser) {
  return this.planBuilder.getProgress(user.sub, validateMaterialId(id) as string);
}

@Post('study-plan/:id/reschedule')
@Throttle({ default: { limit: 3, ttl: 60_000 } })
async rescheduleStudyPlan(@Param('id') id: string, @Body() body: { confirm?: unknown }, @CurrentUser() user: AuthUser) {
  return this.planBuilder.reschedule(user.sub, validateMaterialId(id) as string, body?.confirm === true);
}

@Get('study-plan/:id/resources')
@Throttle({ default: { limit: 20, ttl: 60_000 } })
async getStudyPlanResources(@Param('id') id: string, @CurrentUser() user: AuthUser) {
  return this.planBuilder.getResources(user.sub, validateMaterialId(id) as string);
}

@Get('study-plan/current')
async getCurrentStudyPlan(@CurrentUser() user: AuthUser) {
  return this.aiService.getCurrentStudyPlan(user.sub);
}

@Get('study-plan')
async listStudyPlans(@CurrentUser() user: AuthUser) {
  return this.aiService.listStudyPlans(user.sub);
}

@Patch('study-plan/:id/task')
async toggleTask(
  @Param('id') id: string,
  @Body() body: { day: number; taskIndex: number },
  @CurrentUser() user: AuthUser,
) {
  const planId = validateMaterialId(id); // reuses the existing UUID check
  if (!planId) throw new BadRequestException('Invalid plan ID.');
  const day = Number(body.day);
  const taskIndex = Number(body.taskIndex);
  if (!Number.isInteger(day) || day < 1) throw new BadRequestException('Invalid day.');
  if (!Number.isInteger(taskIndex) || taskIndex < 0) throw new BadRequestException('Invalid task index.');
  return this.aiService.toggleTaskCompletion(user.sub, planId, day, taskIndex);
}

  @Get('study-plan/:id/coach')
   @Throttle({ default: { limit: 10, ttl: 60_000 } })
   async getStudyPlanCoach(@Param('id') id: string, @CurrentUser() user: AuthUser) {
     const planId = validateMaterialId(id); // same UUID check you use in toggleTask
     if (!planId) throw new BadRequestException('Invalid plan ID.');
     return this.coachService.getCoachMessage(user.sub, planId);
   }
  @Post('flashcards')
  @UseInterceptors(FileInterceptor('file', aiFileInterceptorOptions))
  async generateFlashcards(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { text?: string; count?: string },
    @CurrentUser() user: AuthUser,
  ) {
    const text = validateText(body.text, 'Text');
    if (!text && !file) throw new BadRequestException('Provide text or a supported file.');
    if (file) validateUploadedFile(file);
    const fileData = file ? file.buffer.toString('base64') : undefined;
    const fileMimeType = file ? file.mimetype : undefined;
    const count = validateCount(body.count, 10, 30);
    const result = await this.aiService.generateFlashcards(text, count, fileData, fileMimeType);
    void this.activity.record(user.sub, {
   eventType: 'student_generated_flashcards',
      payload: { count },
    });
    return result;
   }

  @Get('generations')
async listGenerations(@Query('tool') tool: string, @CurrentUser() user: AuthUser) {
  if (!['quiz', 'explain', 'revision', 'practice', 'summarize'].includes(tool)) {
    throw new BadRequestException('Invalid tool type.');
  }
  return this.aiService.listGenerations(user.sub, tool);
}

@Get('generations/:id')
async getGeneration(@Param('id') id: string, @CurrentUser() user: AuthUser) {
  return this.aiService.getGeneration(user.sub, id);
}
}
