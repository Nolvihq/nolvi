-- CreateEnum
CREATE TYPE "TimerState" AS ENUM ('RUNNING', 'PAUSED');

-- AlterTable
ALTER TABLE "TimeEntry" ALTER COLUMN "description" DROP NOT NULL;

-- CreateTable
CREATE TABLE "TimerSession" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT,
    "description" TEXT,
    "billable" BOOLEAN NOT NULL DEFAULT true,
    "state" "TimerState" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "segmentStartedAt" TIMESTAMP(3),
    "accumulatedSeconds" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimerSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TimerSession_orgId_idx" ON "TimerSession"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "TimerSession_orgId_userId_key" ON "TimerSession"("orgId", "userId");

-- CreateIndex
CREATE INDEX "TimeEntry_orgId_userId_date_idx" ON "TimeEntry"("orgId", "userId", "date");

-- AddForeignKey
ALTER TABLE "TimerSession" ADD CONSTRAINT "TimerSession_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimerSession" ADD CONSTRAINT "TimerSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
