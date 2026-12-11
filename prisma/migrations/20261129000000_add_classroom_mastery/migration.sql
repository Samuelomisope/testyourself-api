-- Classroom 2.1 adaptive teaching: a running score per student, topic and lesson step, built from check-in results.
-- Additive only: one new table, nothing else is touched. Rows are removed with the student or when they clear their learning data.
-- CreateTable
CREATE TABLE "ClassroomMastery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topicKey" VARCHAR(64) NOT NULL,
    "topicLabel" VARCHAR(200) NOT NULL,
    "courseId" TEXT,
    "score" INTEGER NOT NULL,
    "lastScore" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassroomMastery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClassroomMastery_userId_updatedAt_idx" ON "ClassroomMastery"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClassroomMastery_userId_topicKey_key" ON "ClassroomMastery"("userId", "topicKey");

-- AddForeignKey
ALTER TABLE "ClassroomMastery" ADD CONSTRAINT "ClassroomMastery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
