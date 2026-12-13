import { BadRequestException } from '@nestjs/common';
import { AnnouncementController } from './announcement.controller';
import { resolveAnnouncementTemplate } from './announcement-template';

describe('announcement template choice', () => {
  it('defaults to the custom message', () => {
    for (const v of [undefined, null, '', 'custom'])
      expect(resolveAnnouncementTemplate(v)).toBe('custom');
  });
  it('accepts the classroom template', () => {
    expect(resolveAnnouncementTemplate('classroom')).toBe('classroom');
  });
  it('refuses anything else', () => {
    for (const v of ['Classroom', 'welcome', 'x', 5, {}])
      expect(() => resolveAnnouncementTemplate(v)).toThrow(BadRequestException);
  });
});

describe('AnnouncementController', () => {
  function make(
    users: Array<{ email: string }> = [
      { email: 'a@x.com' },
      { email: 'b@x.com' },
    ],
  ) {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue(users),
        findUnique: jest.fn().mockResolvedValue(users[0]),
      },
    };
    const email = {
      sendUpdateAnnouncement: jest.fn().mockResolvedValue(undefined),
      sendClassroomAnnouncement: jest.fn().mockResolvedValue(undefined),
    };
    return {
      controller: new AnnouncementController(prisma as never, email as never),
      email,
      prisma,
    };
  }
  beforeEach(() =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }),
  );
  afterEach(() => jest.useRealTimers());

  it('without a template it still sends the title-and-message email to everyone', async () => {
    const { controller, email } = make();
    const run = controller.broadcast({ title: 'T', description: 'D' });
    await jest.runAllTimersAsync();
    expect(await run).toEqual({ sent: 2 });
    expect(email.sendUpdateAnnouncement).toHaveBeenCalledTimes(2);
    expect(email.sendClassroomAnnouncement).not.toHaveBeenCalled();
  });
  it('with the classroom template it sends that email instead', async () => {
    const { controller, email } = make();
    const run = controller.broadcast({
      title: '',
      description: '',
      template: 'classroom',
    });
    await jest.runAllTimersAsync();
    expect(await run).toEqual({ sent: 2 });
    expect(email.sendClassroomAnnouncement).toHaveBeenCalledTimes(2);
    expect(email.sendUpdateAnnouncement).not.toHaveBeenCalled();
  });
  it('an unknown template sends nothing and does not even look up users', async () => {
    const { controller, email, prisma } = make();
    await expect(
      controller.broadcast({ title: 'T', description: 'D', template: 'oops' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(email.sendUpdateAnnouncement).not.toHaveBeenCalled();
    expect(email.sendClassroomAnnouncement).not.toHaveBeenCalled();
  });
  it('single send honours the template too', async () => {
    const { controller, email } = make();
    await controller.broadcastSingle({
      email: 'a@x.com',
      title: '',
      description: '',
      template: 'classroom',
    });
    expect(email.sendClassroomAnnouncement).toHaveBeenCalledWith('a@x.com');
    await controller.broadcastSingle({
      email: 'a@x.com',
      title: 'T',
      description: 'D',
    });
    expect(email.sendUpdateAnnouncement).toHaveBeenCalledTimes(1);
  });
});
