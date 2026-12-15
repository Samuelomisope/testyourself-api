import { of, throwError, lastValueFrom } from 'rxjs';
import { AdminAuditInterceptor } from './admin-audit.interceptor';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

const ctx = (req: any) =>
  ({ switchToHttp: () => ({ getRequest: () => req }) }) as any;
const flush = () => new Promise((r) => setImmediate(r));

describe('AdminAuditInterceptor', () => {
  let prisma: any;
  let interceptor: AdminAuditInterceptor;
  beforeEach(() => {
    prisma = { adminAuditLog: { create: jest.fn().mockResolvedValue({}) } };
    interceptor = new AdminAuditInterceptor(prisma);
  });
  const req = (over: any = {}) => ({
    method: 'DELETE',
    route: { path: '/admin/users/:id' },
    params: { id: 'u9' },
    body: { reason: 'secret text', note: 'x' },
    user: { sub: 'a1', email: 'boss@x.com' },
    ip: '1.2.3.4',
    ...over,
  });

  it('records a successful change with field names only, never values', async () => {
    await lastValueFrom(
      interceptor.intercept(ctx(req()), { handle: () => of({ ok: true }) }),
    );
    await flush();
    const data = prisma.adminAuditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      adminId: 'a1',
      adminEmail: 'boss@x.com',
      action: 'DELETE /admin/users/:id',
      targetId: 'u9',
      fields: ['reason', 'note'],
    });
    expect(JSON.stringify(data)).not.toContain('secret text');
  });
  it('ignores reads and failed requests', async () => {
    await lastValueFrom(
      interceptor.intercept(ctx(req({ method: 'GET' })), {
        handle: () => of(1),
      }),
    );
    await expect(
      lastValueFrom(
        interceptor.intercept(ctx(req()), {
          handle: () => throwError(() => new Error('no')),
        }),
      ),
    ).rejects.toThrow('no');
    await flush();
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });
  it('never breaks the request when the log cannot be written', async () => {
    prisma.adminAuditLog.create.mockRejectedValue(new Error('db down'));
    await expect(
      lastValueFrom(
        interceptor.intercept(ctx(req()), { handle: () => of('done') }),
      ),
    ).resolves.toBe('done');
    await flush();
  });
});
