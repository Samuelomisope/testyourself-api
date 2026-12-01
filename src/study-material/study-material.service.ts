import { Injectable, NotFoundException, ForbiddenException, BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { attachmentDisposition, safeDownloadName } from './content-disposition';
import { cleanReportNote, REPORT_REASONS, REPORTS_FOR_REVIEW, ReportReason } from './material-search';
import { v4 as uuidv4 } from 'uuid';

import * as unzipper from 'unzipper';
import * as path from 'path';
import pLimit from 'p-limit';

const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.txt', '.mp4', '.mov', '.avi', '.mkv', '.webm'];
const MAX_FILES = 200;
const MAX_FILE_SIZE = 100 * 1024 * 1024; // same cap as your single upload
const MAX_TOTAL_UNCOMPRESSED = 500 * 1024 * 1024;

// Fields a caller is allowed to touch via bulkUpdate. Anything else
// (userId, courseId, fileUrl, id, ...) is stripped before it reaches Prisma.
const BULK_UPDATE_ALLOWED_FIELDS = [
  'faculty',
  'department',
  'level',
  'semester',
  'course',
  'isPublic',
  'needsReview',
  'isPastQuestion',
] as const;

function mimeTypeFor(filename: string) {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.txt': 'text/plain',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
  };
  return map[ext] || 'application/octet-stream';
}

@Injectable()
export class StudyMaterialService {
  private readonly logger = new Logger(StudyMaterialService.name);
  private s3: S3Client;

  constructor(private prisma: PrismaService) {
    this.s3 = new S3Client({
      region: 'auto',
      endpoint: process.env.R2_ENDPOINT,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY!,
        secretAccessKey: process.env.R2_SECRET_KEY!,
      },
      forcePathStyle: true,
    });
  }

  // ── Single source of truth for turning a stored fileUrl back into an
  // R2/Wasabi object key. Both getSignedFileUrl and deleteFromR2 (and
  // anything else that needs the key) go through this, so they can never
  // drift out of sync again. Throws instead of silently falling back to
  // "key = whole URL", since a wrong key is worse than a clear failure —
  // silently means the DB row disappears while the R2 object doesn't.
  private extractR2Key(fileUrl: string): string {
    let key: string | undefined;
    if (fileUrl.includes(`/${process.env.R2_BUCKET_NAME}/`)) {
      key = fileUrl.split(`/${process.env.R2_BUCKET_NAME}/`)[1];
    } else if (fileUrl.includes(`${process.env.R2_BUCKET_NAME}/`)) {
      key = fileUrl.split(`${process.env.R2_BUCKET_NAME}/`)[1];
    } else if (fileUrl.includes('.r2.cloudflarestorage.com/')) {
      key = fileUrl.split('.r2.cloudflarestorage.com/')[1];
    } else if (fileUrl.includes('.r2.dev/')) {
      key = fileUrl.split('.r2.dev/')[1];
    } else if (fileUrl.includes('.wasabisys.com/')) {
      const afterHost = fileUrl.split('.wasabisys.com/')[1];
      const segments = afterHost.split('/');
      key = segments[0] === 'testyourself' ? segments.slice(1).join('/') : afterHost;
    }

    if (!key) {
      throw new Error(`Could not extract R2 key from fileUrl: ${fileUrl}`);
    }
    return key;
  }

  async getSignedFileUrl(fileUrl: string): Promise<string> {
    let key: string;
    try {
      key = this.extractR2Key(fileUrl);
    } catch {
      // Bad/unrecognized stored URL is a data problem, not a client error —
      // but callers should still get a clean 404 rather than an unhandled 500.
      throw new NotFoundException('Stored file reference is invalid');
    }
    const command = new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
    });
    return getSignedUrl(this.s3, command, { expiresIn: 3600 });
  }

  /** A one-hour link that makes the browser save the file instead of showing it. Same visibility rule as findOne; does not count as another download. */
  async getDownloadUrl(id: string, userId: string) {
    const material = await this.prisma.studyMaterial.findUnique({ where: { id }, select: { id: true, title: true, fileUrl: true, fileType: true, isPublic: true, userId: true, classificationStatus: true } });
    if (!material || material.classificationStatus === 'DUPLICATE') throw new NotFoundException('Study material not found');
    if (!material.isPublic && material.userId !== userId) throw new ForbiddenException('Not your material');
    let key: string;
    try { key = this.extractR2Key(material.fileUrl); } catch { throw new NotFoundException('Stored file reference is invalid'); }
    const command = new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      ResponseContentDisposition: attachmentDisposition(safeDownloadName(material.title, material.fileType, key)),
    });
    return { url: await getSignedUrl(this.s3, command, { expiresIn: 3600 }), expiresIn: 3600 };
  }

  /** Reports a broken or wrong material. One report per student; sending again updates it. Enough distinct reports put the material in the admin needs-review list. */
  async report(id: string, userId: string, reasonInput: unknown, noteInput: unknown) {
    if (typeof reasonInput !== 'string' || !(REPORT_REASONS as readonly string[]).includes(reasonInput)) throw new BadRequestException('Choose a valid reason.');
    const reason = reasonInput as ReportReason;
    const material = await this.prisma.studyMaterial.findUnique({ where: { id }, select: { id: true, userId: true, isPublic: true, classificationStatus: true } });
    if (!material || material.classificationStatus === 'DUPLICATE' || (!material.isPublic && material.userId !== userId)) throw new NotFoundException('Study material not found');
    if (material.userId === userId) throw new BadRequestException('You can edit or delete your own material instead.');
    const note = cleanReportNote(noteInput);
    await this.prisma.materialReport.upsert({
      where: { materialId_userId: { materialId: id, userId } },
      create: { materialId: id, userId, reason, note },
      update: { reason, note },
    });
    const distinct = await this.prisma.materialReport.count({ where: { materialId: id } });
    if (distinct >= REPORTS_FOR_REVIEW) await this.prisma.studyMaterial.update({ where: { id }, data: { needsReview: true } });
    return { ok: true };
  }

  /** Most opened materials at the person's university, all time, optionally for one course. */
  async popular(userId: string, universityId: string, courseId?: string, limitInput?: number) {
    const take = Math.min(20, Math.max(1, Math.trunc(Number(limitInput) || 8)));
    const rows = await this.prisma.studyMaterial.findMany({
      where: {
        universityId, isDeleted: false, classificationStatus: { not: 'DUPLICATE' }, downloadCount: { gt: 0 },
        ...(courseId && { courseId }),
        OR: [{ isPublic: true }, { userId }],
      },
      orderBy: [{ downloadCount: 'desc' }, { createdAt: 'desc' }],
      take,
      omit: { extractedText: true },
      include: { user: { select: { displayName: true, photoURL: true } }, courseRef: { select: { id: true, code: true, title: true } } },
    });
    return Promise.all(rows.map((m) => this.withSignedUrl(m)));
  }

  async withSignedUrl(material: any) {
    const signedUrl = await this.getSignedFileUrl(material.fileUrl);
    return { ...material, signedUrl };
  }

  async uploadToR2(buffer: Buffer, originalName: string, mimeType: string): Promise<string> {
    const safeName = path.basename(originalName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'upload';
    const key = `study-materials/${uuidv4()}-${safeName}`;
    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: buffer,
      ContentType: mimeType,
    });
    await this.s3.send(command);
    return `${process.env.R2_ENDPOINT}/${process.env.R2_BUCKET_NAME}/${key}`;
  }

  // ── Resolve a real Course row from typed classification fields ──────
  // Matches on: course code (case-insensitive) + level + semester, scoped
  // to the material's university, then confirms the typed "department"
  // value against the course's Department — accepting a match on the
  // Department's own name, OR its parent School's full name, OR the
  // School's short code (e.g. "SIMME") — for either the course's primary
  // Program or one of its cross-listed programs (via ProgramCourse).
  // Returns null — never guesses — if nothing matches, so callers can
  // fall back to needsReview instead of silently mis-filing a material.
  private async resolveCourseId(input: {
    universityId: string;
    departmentName?: string | null;
    courseCode?: string | null;
    level?: string | null;
    semester?: string | null;
  }): Promise<string | null> {
    if (!input.departmentName || !input.courseCode || !input.level || !input.semester) {
      return null;
    }

    const code = input.courseCode.trim();
    const typed = input.departmentName.trim().toLowerCase();

    const candidates = await this.prisma.course.findMany({
      where: {
        code: { equals: code, mode: 'insensitive' },
        level: input.level,
        semester: input.semester,
        program: {
          department: {
            school: { universityId: input.universityId },
          },
        },
      },
      include: {
        program: { include: { department: { include: { school: true } } } },
        crossListedIn: {
          include: { program: { include: { department: { include: { school: true } } } } },
        },
      },
    });

    
    const matchesTyped = (dept: {
      name: string;
      school: { name: string; code: string };
    }): boolean => {
      const deptName = dept.name.trim().toLowerCase();
      const schoolName = dept.school.name.trim().toLowerCase();
      const schoolCode = dept.school.code.trim().toLowerCase();
      return typed === deptName || typed === schoolName || typed === schoolCode;
    };

    for (const c of candidates) {
      if (matchesTyped(c.program.department)) return c.id;
      for (const pc of c.crossListedIn) {
        if (matchesTyped(pc.program.department)) return c.id;
      }
    }


    return null;
  }


  private isPathSafe(entryPath: string): boolean {
    if (entryPath.startsWith('/') || entryPath.includes('\\')) return false;
    const parts = entryPath.split('/').filter(Boolean);
    return !parts.some((p) => p === '..');
  }

 async bulkUploadFromZip(
  zipBuffer: Buffer,
  opts: {
    userId: string;
    universityId: string;
    programId: string;
    level?: string;
    semester?: string;
    isPublic?: boolean;
  },
) {
    const directory = await unzipper.Open.buffer(zipBuffer);

    const summary = {
      courses: [] as string[],
      uploaded: [] as { file: string; course: string }[],
      skipped: [] as { file: string; reason: string }[],
    };

    const grouped = new Map<string, unzipper.File[]>();
    let totalUncompressed = 0;
    let consideredFileCount = 0; // real, filterable files — not raw zip entries

    for (const entry of directory.files) {
      if (entry.type !== 'File') continue;

      if (!this.isPathSafe(entry.path)) {
        summary.skipped.push({ file: entry.path, reason: 'Unsafe path in zip entry' });
        continue;
      }

      const parts = entry.path.split('/').filter(Boolean);
      if (parts.length < 2) {
        summary.skipped.push({ file: entry.path, reason: 'File is not inside a course folder' });
        continue;
      }

      const ext = path.extname(parts[parts.length - 1]).toLowerCase();
      if (!ALLOWED_EXTENSIONS.includes(ext)) {
        summary.skipped.push({ file: entry.path, reason: `Unsupported file type (${ext || 'no extension'})` });
        continue;
      }

      consideredFileCount++;
      if (consideredFileCount > MAX_FILES) {
        throw new BadRequestException(`Zip has too many files (max ${MAX_FILES})`);
      }

      totalUncompressed += entry.uncompressedSize ?? 0;
      if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
        throw new BadRequestException('Zip is too large once unpacked');
      }

      const folderName = parts[0];
      if (!grouped.has(folderName)) grouped.set(folderName, []);
      grouped.get(folderName)!.push(entry);
    }

    const limit = pLimit(2); // bound peak memory while unpacking and uploading

    for (const [folderName, entries] of grouped) {
      summary.courses.push(folderName);

     await Promise.all(
  entries.map((entry) =>
    limit(async () => {
      let uploadedUrl: string | undefined;
      try {
        const buffer = await entry.buffer();
        if (buffer.length > MAX_FILE_SIZE) {
          summary.skipped.push({ file: entry.path, reason: 'File too large (max 100MB)' });
          return;
        }

        const courseId = await this.findOrCreateCourseId({
          programId: opts.programId,
          code: folderName,
          level: opts.level,
          semester: opts.semester,
        });

        const fileName = path.basename(entry.path);
        uploadedUrl = await this.uploadToR2(buffer, fileName, mimeTypeFor(fileName));

        await this.prisma.studyMaterial.create({
          data: {
            title: fileName.replace(/\.[^/.]+$/, ''),
            fileUrl: uploadedUrl,
            fileType: mimeTypeFor(fileName),
            fileSize: buffer.length,
            userId: opts.userId,
            universityId: opts.universityId,
            course: folderName,
            courseId,
            level: opts.level,
            semester: opts.semester,
            isPublic: opts.isPublic ?? true,
            needsReview: false,
          },
        });

        summary.uploaded.push({ file: entry.path, course: folderName });
      } catch (err) {
        if (uploadedUrl) {
          try { await this.deleteFromR2(uploadedUrl); } catch (cleanupError) {
            this.logger.warn(`Failed to clean up upload for ${entry.path}: ${(cleanupError as Error).message}`);
          }
        }
        summary.skipped.push({ file: entry.path, reason: err.message });
      }
    }),
  ),
);
    }

    return summary;
  }

  async deleteFromR2(fileUrl: string): Promise<void> {
    const key = this.extractR2Key(fileUrl);
    const command = new DeleteObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
    });
    await this.s3.send(command);
  }

  async create(data: {
  title: string;
  description?: string;
  fileBuffer: Buffer;
  originalName: string;
  fileType: string;
  fileSize: number;
  userId: string;
  universityId: string;
  faculty?: string;
  department?: string;
  level?: string;
  semester?: string;
  course?: string;
  courseId?: string;   // ← new: trust this when the frontend already resolved it
  isPublic?: boolean;
  isPastQuestion?: boolean;
}) {
  const fileUrl = await this.uploadToR2(data.fileBuffer, data.originalName, data.fileType);

  try {
    let courseId: string | null = null;

    if (data.courseId) {
      // Frontend already resolved (or created) the course via the cascade
      // UI — trust it, but verify it actually belongs to this university
      // so a stale/mismatched id can't attach a material to the wrong school.
      const course = await this.prisma.course.findUnique({
        where: { id: data.courseId },
        include: { program: { include: { department: { include: { school: true } } } } },
      });
      if (course && course.program.department.school.universityId === data.universityId) {
        courseId = course.id;
      }
    } else {
      courseId = await this.resolveCourseId({
        universityId: data.universityId,
        departmentName: data.department,
        courseCode: data.course,
        level: data.level,
        semester: data.semester,
      });
    }

    const material = await this.prisma.studyMaterial.create({
      data: {
        title: data.title,
        description: data.description,
        fileUrl,
        fileType: data.fileType,
        fileSize: data.fileSize,
        userId: data.userId,
        universityId: data.universityId,
        faculty: data.faculty,
        department: data.department,
        level: data.level,
        semester: data.semester,
        course: data.course,
        courseId: courseId ?? undefined,
        isPublic: data.isPublic ?? true,
        isPastQuestion: data.isPastQuestion ?? false,
        needsReview: !courseId,
      },
      include: {
        user: { select: { displayName: true, photoURL: true } },
        courseRef: { include: { program: { include: { department: { include: { school: true } } } } } },
      },
    });

    await this.prisma.activityLog.create({
      data: {
        userId: data.userId,
        type: 'upload',
        description: `Uploaded "${data.title}"`,
        href: '/study-material',
      },
    });

    return this.withSignedUrl(material);
  } catch (err) {
    try {
      await this.deleteFromR2(fileUrl);
    } catch (cleanupErr) {
      err.message = `${err.message} (additionally failed to clean up orphaned R2 object: ${cleanupErr.message})`;
    }
    throw err;
  }
}

  // ── UPDATE metadata (owner only) ─────────────────────────────
async update(id: string, userId: string, data: {
  title?: string;
  description?: string;
  faculty?: string;
  course?: string;
  department?: string;
  level?: string;
  semester?: string;
  courseId?: string | null;   // ← new: explicit id from the cascade UI; null = user cleared it
  isPublic?: boolean;
  isPastQuestion?: boolean;
}) {
  const material = await this.prisma.studyMaterial.findUnique({ where: { id } });
  if (!material) throw new NotFoundException('Study material not found');
  if (material.userId !== userId) throw new ForbiddenException('Not your material');

  const touchingClassification =
    data.faculty !== undefined ||
    data.department !== undefined ||
    data.level !== undefined ||
    data.semester !== undefined ||
    data.course !== undefined ||
    data.courseId !== undefined;

  let resolvedCourseId: string | null | undefined = undefined;
  if (data.courseId !== undefined) {
    // Frontend cascade already resolved (or created) the course — trust it,
    // but verify it belongs to this material's university.
    if (data.courseId === null) {
      resolvedCourseId = null;
    } else {
      const course = await this.prisma.course.findUnique({
        where: { id: data.courseId },
        include: { program: { include: { department: { include: { school: true } } } } },
      });
      resolvedCourseId =
        course && course.program.department.school.universityId === material.universityId
          ? course.id
          : null;
    }
  } else if (touchingClassification) {
    resolvedCourseId = await this.resolveCourseId({
      universityId: material.universityId,
      departmentName: data.department ?? material.department,
      courseCode: data.course ?? material.course,
      level: data.level ?? material.level,
      semester: data.semester ?? material.semester,
    });
  }

  const updated = await this.prisma.studyMaterial.update({
    where: { id },
    data: {
      ...(data.title !== undefined && { title: data.title }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.faculty !== undefined && { faculty: data.faculty }),
      ...(data.course !== undefined && { course: data.course }),
      ...(data.department !== undefined && { department: data.department }),
      ...(data.level !== undefined && { level: data.level }),
      ...(data.semester !== undefined && { semester: data.semester }),
      ...(data.isPublic !== undefined && { isPublic: data.isPublic }),
      ...(data.isPastQuestion !== undefined && { isPastQuestion: data.isPastQuestion }),
      ...(touchingClassification && { courseId: resolvedCourseId }),
      ...(touchingClassification && { needsReview: !resolvedCourseId }),
    },
    include: {
      user: { select: { displayName: true, photoURL: true } },
      university: { select: { id: true, name: true, shortName: true } },
      courseRef: { include: { program: { include: { department: { include: { school: true } } } } } },
    },
  });
  return this.withSignedUrl(updated);
}

  async findByUser(userId: string) {
    const materials = await this.prisma.studyMaterial.findMany({
      where: { userId, classificationStatus: { not: 'DUPLICATE' } },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { displayName: true, photoURL: true } } },
    });
    return Promise.all(materials.map((m) => this.withSignedUrl(m)));
  }

  // ── Single-material fetch, now visibility-checked ────────────
  // Previously returned ANY material (including private ones owned by
  // someone else) to ANY caller who knew or guessed its id, complete
  // with a signed download URL. Now mirrors the same visibility rule
  // findByUniversity already enforces: public, or owned by the caller.
  async findOne(id: string, userId: string) {
    const material = await this.prisma.studyMaterial.findUnique({
      where: { id },
      include: { user: { select: { displayName: true, photoURL: true } } },
    });
    if (!material) throw new NotFoundException('Study material not found');
    if (material.classificationStatus === 'DUPLICATE') throw new NotFoundException('Study material not found');
    if (!material.isPublic && material.userId !== userId) {
      throw new ForbiddenException('Not your material');
    }
    return this.withSignedUrl(material);
  }

  // ── Same visibility rule as findOne. Previously ungated, so anyone
  // could confirm a private material's existence and bump its counter
  // purely by guessing/enumerating ids.
  async incrementDownload(id: string, userId: string) {
    const material = await this.prisma.studyMaterial.findUnique({ where: { id } });
    if (!material) throw new NotFoundException('Study material not found');
    if (material.classificationStatus === 'DUPLICATE') throw new NotFoundException('Study material not found');
    if (!material.isPublic && material.userId !== userId) {
      throw new ForbiddenException('Not your material');
    }
    return this.prisma.studyMaterial.update({
      where: { id },
      data: { downloadCount: { increment: 1 } },
    });
  }

  async delete(id: string, userId: string) {
    const material = await this.prisma.studyMaterial.findUnique({ where: { id } });
    if (!material) throw new NotFoundException('Study material not found');
    if (material.userId !== userId) throw new ForbiddenException('Not your material');
    const deleted = await this.prisma.studyMaterial.delete({ where: { id } });
    try {
      await this.deleteFromR2(material.fileUrl);
    } catch (error) {
      this.logger.error(`Study material ${id} was deleted but its storage object needs cleanup: ${(error as Error).message}`);
    }
    return deleted;
  }

async findByUniversity(universityId: string, userId: string, filters?: {
  faculty?: string;
  department?: string;
  level?: string;
  semester?: string;
  course?: string;
  search?: string;
}) {
  const materials = await this.prisma.studyMaterial.findMany({
    where: {
      universityId,
      classificationStatus: { not: 'DUPLICATE' },
      ...(filters?.faculty && { faculty: filters.faculty }),
      ...(filters?.department && { department: filters.department }),
      ...(filters?.level && { level: filters.level }),
      ...(filters?.semester && { semester: filters.semester }),
      ...(filters?.course && { course: filters.course }),
      // Visibility check — always applies, its own AND-ed condition
      AND: [
        { classificationStatus: { not: 'DUPLICATE' } },
        { OR: [{ isPublic: true }, { userId }] },
        ...(filters?.search
          ? [{
              OR: [
                { title: { contains: filters.search, mode: 'insensitive' as const } },
                { description: { contains: filters.search, mode: 'insensitive' as const } },
              ],
            }]
          : []),
      ],
    },
    orderBy: { createdAt: 'desc' },
    include: {
      user: { select: { displayName: true, photoURL: true } },
      courseRef: {
        include: {
          program: { include: { department: { include: { school: true } } } },
          crossListedIn: {
            include: { program: { include: { department: { include: { school: true } } } } },
          },
        },
      },
    },
  });
  return Promise.all(materials.map((m) => this.withSignedUrl(m)));
}

  // ── bulkUpdate now (1) verifies the caller owns every id in the batch,
  // instead of blindly updating whatever ids were sent, and (2) whitelists
  // which fields can be written, so a caller can't smuggle userId,
  // courseId, fileUrl, id, etc. through the untyped `data` bag.
  // If this endpoint is meant to be admin-only, keep the controller-level
  // admin guard too — this check is what stops a compromised/careless
  // controller route from turning into a mass-ownership-bypass bug.
  async bulkUpdate(ids: string[], userId: string, data: Record<string, any>) {
    if (!ids?.length) throw new BadRequestException('No files selected');

    const owned = await this.prisma.studyMaterial.findMany({
      where: { id: { in: ids } },
      select: { id: true, userId: true },
    });
    if (owned.length !== ids.length) {
      throw new NotFoundException('One or more materials not found');
    }
    if (owned.some((m) => m.userId !== userId)) {
      throw new ForbiddenException('You do not own all selected materials');
    }

    const safeData: Record<string, any> = {};
    for (const field of BULK_UPDATE_ALLOWED_FIELDS) {
      if (data[field] !== undefined) safeData[field] = data[field];
    }
    if (Object.keys(safeData).length === 0) {
      throw new BadRequestException('No valid fields to update');
    }

    return this.prisma.studyMaterial.updateMany({
      where: { id: { in: ids } },
      data: safeData,
    });
  }

  async findNeedsReview() {
    const materials = await this.prisma.studyMaterial.findMany({
      where: { needsReview: true },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { displayName: true, photoURL: true } } },
    });
    return Promise.all(materials.map((m) => this.withSignedUrl(m)));
  }

  async resolveReview(id: string, data: {
    department: string;
    level: string;
    semester: string;
    faculty: string; // frontend uses this field for course code, per ReviewRow's "faculty" state key
  }) {
    const material = await this.prisma.studyMaterial.findUnique({ where: { id } });
    if (!material) throw new NotFoundException('Study material not found');

    const courseId = await this.resolveCourseId({
      universityId: material.universityId,
      departmentName: data.department,
      courseCode: data.faculty, // see param comment above — "faculty" holds the course code here
      level: data.level,
      semester: data.semester,
    });

    return this.prisma.studyMaterial.update({
      where: { id },
      data: {
        department: data.department,
        level: data.level,
        semester: data.semester,
        faculty: data.faculty,
        courseId: courseId ?? undefined,
        needsReview: false,
      },
    });
  }

  private async findOrCreateCourseId(input: {
  programId: string;
  code: string;
  level?: string | null;
  semester?: string | null;
}): Promise<string> {
  const code = input.code.trim();
  const existing = await this.prisma.course.findUnique({
    where: { programId_code: { programId: input.programId, code } },
  });
  if (existing) return existing.id;

  const created = await this.prisma.course.create({
    data: {
      programId: input.programId,
      code,
      title: code, // zip folder names don't carry a separate course title
      level: input.level ?? undefined,
      semester: input.semester ?? undefined,
    },
  });
  return created.id;
}
}
