import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { PushController } from './push.controller';
import { PushReminderService } from './push-reminder.service';
import { PushService } from './push.service';

@Module({
  imports: [EmailModule],
  controllers: [PushController],
  providers: [PushService, PushReminderService],
  exports: [PushService],
})
export class PushModule {}
