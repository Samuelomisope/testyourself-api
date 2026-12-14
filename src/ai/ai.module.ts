import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProviderModule } from '../provider/provider.module';
import { UploadModule } from '../upload/upload.module';
import { StudyPlanCoachService } from './study-plan-coach.service';
import { StudyPlanBuilderService } from './study-plan-builder.service';
import { ClassificationModule } from '../classification/classification.module';
import { ActivityTrackingModule } from '../activity/activity-tracking.module';
import { NotificationsModule } from '../notifications/notifications.module';


@Module({
  imports: [AuthModule, PrismaModule, ProviderModule, UploadModule, ActivityTrackingModule, NotificationsModule, ClassificationModule],
  controllers: [AiController],
  providers: [AiService, StudyPlanCoachService, StudyPlanBuilderService],
})
export class AiModule {}
