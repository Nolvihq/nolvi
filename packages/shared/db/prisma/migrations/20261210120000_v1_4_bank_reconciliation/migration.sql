-- v1.4 Phase 5, BANK-01 à BANK-06 : relevés importés et transactions de crédit
-- Aucune reprise de données : tables neuves.

-- CreateEnum
CREATE TYPE "BankStatementFormat" AS ENUM ('CAMT053', 'OFX', 'CSV');

-- CreateEnum
CREATE TYPE "BankTransactionStatus" AS ENUM ('UNMATCHED', 'SUGGESTED', 'CONFIRMED', 'IGNORED');

-- CreateEnum
CREATE TYPE "BankMatchKind" AS ENUM ('SAFE', 'REVIEW');

-- CreateTable
CREATE TABLE "BankStatementImport" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "format" "BankStatementFormat" NOT NULL,
    "accountLabel" TEXT,
    "periodFrom" DATE,
    "periodTo" DATE NOT NULL,
    "creditCount" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankStatementImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankTransaction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "valueDate" DATE NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "label" TEXT NOT NULL,
    "payerName" TEXT,
    "bankRef" TEXT,
    "fingerprint" TEXT NOT NULL,
    "status" "BankTransactionStatus" NOT NULL DEFAULT 'UNMATCHED',
    "matchKind" "BankMatchKind",
    "gapCents" INTEGER,
    "invoiceId" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BankStatementImport_orgId_periodTo_idx" ON "BankStatementImport"("orgId", "periodTo");

-- CreateIndex
CREATE INDEX "BankTransaction_orgId_status_idx" ON "BankTransaction"("orgId", "status");

-- CreateIndex
CREATE INDEX "BankTransaction_invoiceId_idx" ON "BankTransaction"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "BankTransaction_orgId_fingerprint_key" ON "BankTransaction"("orgId", "fingerprint");

-- AddForeignKey
ALTER TABLE "BankStatementImport" ADD CONSTRAINT "BankStatementImport_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_importId_fkey" FOREIGN KEY ("importId") REFERENCES "BankStatementImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
