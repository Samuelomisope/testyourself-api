-- CreateTable
CREATE TABLE "AppBanner" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "message" VARCHAR(400) NOT NULL,
    "ctaLabel" VARCHAR(40),
    "ctaUrl" VARCHAR(300),
    "audience" VARCHAR(10) NOT NULL DEFAULT 'ALL',
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT,

    CONSTRAINT "AppBanner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AppBanner_active_startsAt_idx" ON "AppBanner"("active", "startsAt");
