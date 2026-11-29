-- v1.3 Phase 7, EINV-04 / EINV-08 : notification d'encaissement (212), champs Chorus Pro
-- Aucune reprise de données : table neuve et colonnes nullables.

-- CreateEnum
CREATE TYPE "InvoiceCollectionNoticeStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'NOT_DUE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InvoiceTransmissionEventKind" ADD VALUE 'COLLECTION_QUEUED';
ALTER TYPE "InvoiceTransmissionEventKind" ADD VALUE 'COLLECTION_SENT';
ALTER TYPE "InvoiceTransmissionEventKind" ADD VALUE 'COLLECTION_RETRYING';
ALTER TYPE "InvoiceTransmissionEventKind" ADD VALUE 'COLLECTION_FAILED';

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "commitmentNumber" TEXT;

-- AlterTable
ALTER TABLE "ClientOrg" ADD COLUMN     "serviceCode" TEXT;

-- CreateTable
CREATE TABLE "InvoiceCollectionNotice" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "transmissionId" TEXT NOT NULL,
    "status" "InvoiceCollectionNoticeStatus" NOT NULL,
    "reportedData" JSONB NOT NULL,
    "paidOn" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "sendStartedAt" TIMESTAMP(3),
    "paEventId" TEXT,
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceCollectionNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceCollectionNotice_invoiceId_key" ON "InvoiceCollectionNotice"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceCollectionNotice_transmissionId_key" ON "InvoiceCollectionNotice"("transmissionId");

-- CreateIndex
CREATE INDEX "InvoiceCollectionNotice_orgId_status_idx" ON "InvoiceCollectionNotice"("orgId", "status");

-- CreateIndex
CREATE INDEX "InvoiceCollectionNotice_status_nextAttemptAt_idx" ON "InvoiceCollectionNotice"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "InvoiceCollectionNotice" ADD CONSTRAINT "InvoiceCollectionNotice_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCollectionNotice" ADD CONSTRAINT "InvoiceCollectionNotice_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCollectionNotice" ADD CONSTRAINT "InvoiceCollectionNotice_transmissionId_fkey" FOREIGN KEY ("transmissionId") REFERENCES "InvoiceTransmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

