import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/**
 * Records who did what in the admin area: the admin, the route, the target id and the names of the fields they sent.
 * Never the values (messages, notes, personal details). Only successful changes are recorded, and a failure to write the
 * record never breaks the admin's request.
 */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AdminAuditInterceptor.name);
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    if (!MUTATING.has(req.method)) return next.handle();
    return next.handle().pipe(
      tap(() => {
        void this.record(req).catch((error: Error) =>
          this.logger.warn(`Audit entry not saved: ${error.message}`),
        );
      }),
    );
  }

  private async record(req: {
    method: string;
    route?: { path?: string };
    params?: Record<string, string>;
    body?: unknown;
    user?: { sub?: string; email?: string };
    ip?: string;
  }) {
    const body =
      req.body && typeof req.body === 'object'
        ? Object.keys(req.body as object).slice(0, 20)
        : [];
    await this.prisma.adminAuditLog.create({
      data: {
        adminId: String(req.user?.sub ?? 'unknown').slice(0, 64),
        adminEmail: String(req.user?.email ?? '').slice(0, 200),
        action: `${req.method} ${String(req.route?.path ?? '').slice(0, 150)}`,
        targetId: req.params?.id ? String(req.params.id).slice(0, 64) : null,
        fields: body as never,
        ip: req.ip ? String(req.ip).slice(0, 64) : null,
      },
    });
  }
}
