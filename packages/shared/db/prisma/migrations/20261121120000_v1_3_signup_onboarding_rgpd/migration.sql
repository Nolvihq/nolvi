-- v1.3 Phase 4, ONB-01..07 / RGPD-01..05 : acceptation légale, quotas mensuels, exports, état d'instance, colonnes d'organisation.
-- Aucune écriture sur la table "user" : elle n'existe pas encore sur une installation neuve (la reprise D-06 est faite par l'entrypoint, après les migrations Better Auth).

-- CreateEnum
CREATE TYPE "LegalDocumentKind" AS ENUM ('TERMS', 'PRIVACY');

-- CreateEnum
CREATE TYPE "UsageKind" AS ENUM ('AI', 'PDF');

-- CreateEnum
CREATE TYPE "OrgExportKind" AS ENUM ('RGPD', 'INVOICES');

-- CreateEnum
CREATE TYPE "OrgExportStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "OrgExportDelivery" AS ENUM ('ATTACHMENT', 'LINK');

-- AlterTable
ALTER TABLE "organization" ADD COLUMN     "aiEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "invoiceExportEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "onboardingCompletedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LegalAcceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "document" "LegalDocumentKind" NOT NULL,
    "version" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageCounter" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" "UsageKind" NOT NULL,
    "period" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "UsageCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgExport" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" "OrgExportKind" NOT NULL,
    "period" TEXT,
    "status" "OrgExportStatus" NOT NULL DEFAULT 'PENDING',
    "delivery" "OrgExportDelivery",
    "objectKey" TEXT,
    "sizeBytes" BIGINT,
    "requestedBy" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "downloadedAt" TIMESTAMP(3),

    CONSTRAINT "OrgExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstanceState" (
    "key" TEXT NOT NULL,
    "value" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstanceState_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "LegalAcceptance_userId_idx" ON "LegalAcceptance"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "LegalAcceptance_userId_document_version_key" ON "LegalAcceptance"("userId", "document", "version");

-- CreateIndex
CREATE UNIQUE INDEX "UsageCounter_orgId_kind_period_key" ON "UsageCounter"("orgId", "kind", "period");

-- CreateIndex
CREATE INDEX "OrgExport_orgId_kind_createdAt_idx" ON "OrgExport"("orgId", "kind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrgExport_orgId_kind_period_key" ON "OrgExport"("orgId", "kind", "period");

-- AddForeignKey
ALTER TABLE "UsageCounter" ADD CONSTRAINT "UsageCounter_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgExport" ADD CONSTRAINT "OrgExport_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- reprise de données
-- D-06b : les organisations antérieures sont réputées passées par l'assistant de premier lancement. Sur une base vide, aucun effet.
UPDATE "organization" SET "onboardingCompletedAt" = CURRENT_TIMESTAMP WHERE "onboardingCompletedAt" IS NULL;
