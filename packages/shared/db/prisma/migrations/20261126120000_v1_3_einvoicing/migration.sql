-- v1.3 Phase 6, EINV-01..03 / EINV-05 : connexion PA, transmissions, historique
-- Aucune reprise de données : tables neuves.

-- CreateEnum
CREATE TYPE "EInvoiceProvider" AS ENUM ('SUPER_PDP');

-- CreateEnum
CREATE TYPE "EInvoiceConnectionStatus" AS ENUM ('ACTIVE', 'BLOCKED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "InvoiceTransmissionStatus" AS ENUM ('PENDING', 'SUBMITTING', 'SUBMITTED', 'DEPOSITED', 'REJECTED', 'REFUSED', 'FAILED', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "InvoiceTransmissionEventKind" AS ENUM ('QUEUED', 'FILE_FROZEN', 'SENT', 'FAILED', 'RETRIED', 'PA_LIFECYCLE', 'PA_REJECTED', 'PA_OTHER');

-- CreateTable
CREATE TABLE "EInvoiceConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "provider" "EInvoiceProvider" NOT NULL DEFAULT 'SUPER_PDP',
    "status" "EInvoiceConnectionStatus" NOT NULL,
    "credentialsCipher" TEXT,
    "credentialsKeyId" TEXT,
    "env" TEXT,
    "companySiren" TEXT,
    "activatedAt" TIMESTAMP(3),
    "lastTestAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastTestErrorCode" TEXT,
    "lastEventId" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EInvoiceConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceTransmission" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "status" "InvoiceTransmissionStatus" NOT NULL,
    "reasonCode" TEXT,
    "lifecycleCode" TEXT,
    "paInvoiceId" TEXT,
    "paReason" TEXT,
    "frozenKey" TEXT,
    "frozenSha256" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "fileAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "submitStartedAt" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceTransmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceTransmissionEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "transmissionId" TEXT NOT NULL,
    "kind" "InvoiceTransmissionEventKind" NOT NULL,
    "paEventId" TEXT,
    "lifecycleCode" TEXT,
    "rawCode" TEXT,
    "reason" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceTransmissionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EInvoiceConnection_orgId_key" ON "EInvoiceConnection"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceTransmission_invoiceId_key" ON "InvoiceTransmission"("invoiceId");

-- CreateIndex
CREATE INDEX "InvoiceTransmission_orgId_status_idx" ON "InvoiceTransmission"("orgId", "status");

-- CreateIndex
CREATE INDEX "InvoiceTransmission_status_nextAttemptAt_idx" ON "InvoiceTransmission"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "InvoiceTransmission_orgId_paInvoiceId_idx" ON "InvoiceTransmission"("orgId", "paInvoiceId");

-- CreateIndex
CREATE INDEX "InvoiceTransmissionEvent_orgId_transmissionId_occurredAt_idx" ON "InvoiceTransmissionEvent"("orgId", "transmissionId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceTransmissionEvent_transmissionId_paEventId_key" ON "InvoiceTransmissionEvent"("transmissionId", "paEventId");

-- AddForeignKey
ALTER TABLE "EInvoiceConnection" ADD CONSTRAINT "EInvoiceConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceTransmission" ADD CONSTRAINT "InvoiceTransmission_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceTransmission" ADD CONSTRAINT "InvoiceTransmission_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceTransmissionEvent" ADD CONSTRAINT "InvoiceTransmissionEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceTransmissionEvent" ADD CONSTRAINT "InvoiceTransmissionEvent_transmissionId_fkey" FOREIGN KEY ("transmissionId") REFERENCES "InvoiceTransmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

