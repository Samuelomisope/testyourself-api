-- CreateTable
CREATE TABLE "PracticeResult" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "planId" TEXT,
    "courseCode" VARCHAR(20),
    "score" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "topics" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PracticeResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PracticeResult_userId_createdAt_idx" ON "PracticeResult"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PracticeResult_planId_idx" ON "PracticeResult"("planId");

-- AddForeignKey
ALTER TABLE "PracticeResult" ADD CONSTRAINT "PracticeResult_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
