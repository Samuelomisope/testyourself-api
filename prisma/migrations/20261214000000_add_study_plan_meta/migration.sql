-- AlterTable
ALTER TABLE "StudyPlan" ADD COLUMN     "meta" JSONB,
ADD COLUMN     "sourceMaterialId" TEXT;

-- CreateIndex
CREATE INDEX "StudyPlan_sourceMaterialId_idx" ON "StudyPlan"("sourceMaterialId");
