-- AlterTable
ALTER TABLE "TimeEntry" ADD COLUMN     "costRate" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "MemberProfile" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weeklyCapacityHours" DECIMAL(5,2) NOT NULL DEFAULT 35.00,
    "costRate" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MemberProfile_orgId_idx" ON "MemberProfile"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "MemberProfile_orgId_userId_key" ON "MemberProfile"("orgId", "userId");

-- CreateIndex
CREATE INDEX "TimeEntry_orgId_date_idx" ON "TimeEntry"("orgId", "date");

-- AddForeignKey
ALTER TABLE "MemberProfile" ADD CONSTRAINT "MemberProfile_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
