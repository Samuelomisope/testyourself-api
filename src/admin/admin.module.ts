import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { FeatureUsageService } from './feature-usage.service';
import { AiUsageService } from './ai-usage.service';
import { AdminAuditInterceptor } from './admin-audit.interceptor';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { EmailModule } from '../email/email.module';
import { StudyMaterialModule } from '../study-material/study-material.module';

@Module({
  imports: [AuthModule, PrismaModule, EmailModule, StudyMaterialModule],
  controllers: [AdminController],
  providers: [AdminService, FeatureUsageService, AiUsageService, AdminAuditInterceptor],
})
export class AdminModule {}