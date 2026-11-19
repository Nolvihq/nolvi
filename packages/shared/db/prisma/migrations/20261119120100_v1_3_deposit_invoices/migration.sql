-- v1.3 Phase 3 : factures d'acompte et agrégats. Schéma complet de la phase (une seule chaîne de migrations).
-- Le lien Invoice.depositPaymentId (unique) garantit en base une facture d'acompte par Payment (C-02).

-- CreateEnum
CREATE TYPE "DepositEmailStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'NO_SMTP', 'NO_RECIPIENT');

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "depositEmailAt" TIMESTAMP(3),
ADD COLUMN     "depositEmailStatus" "DepositEmailStatus",
ADD COLUMN     "depositPaymentId" TEXT,
ADD COLUMN     "depositSelection" JSONB,
ADD COLUMN     "depositSnapshot" JSONB,
ADD COLUMN     "issuedBeforeDepositCutover" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "priorInvoiceRefs" JSONB;

-- AlterTable
ALTER TABLE "InvoiceLine" ADD COLUMN     "depositInvoiceId" TEXT,
ADD COLUMN     "depositPaymentId" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "legacyUninvoiced" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paidAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_depositPaymentId_key" ON "Invoice"("depositPaymentId");

-- CreateIndex
CREATE INDEX "InvoiceLine_depositInvoiceId_idx" ON "InvoiceLine"("depositInvoiceId");

-- CreateIndex
CREATE INDEX "InvoiceLine_depositPaymentId_idx" ON "InvoiceLine"("depositPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceLine_invoiceId_depositInvoiceId_vatRate_key" ON "InvoiceLine"("invoiceId", "depositInvoiceId", "vatRate");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceLine_invoiceId_depositPaymentId_vatRate_key" ON "InvoiceLine"("invoiceId", "depositPaymentId", "vatRate");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_depositPaymentId_fkey" FOREIGN KEY ("depositPaymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_depositInvoiceId_fkey" FOREIGN KEY ("depositInvoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_depositPaymentId_fkey" FOREIGN KEY ("depositPaymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une ligne de reprise cite une facture d'acompte OU un paiement v1.1, jamais les deux.
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_deposit_ref_one" CHECK ("depositInvoiceId" IS NULL OR "depositPaymentId" IS NULL);

-- reprise de données
-- C-05 : date d'encaissement des paiements déjà PAID (updatedAt n'a pas bougé depuis : seuls le webhook et les liens de facture écrivent un Payment).
UPDATE "Payment" SET "paidAt" = "updatedAt" WHERE "status" = 'PAID';
-- C-03 : garde de bascule, un acompte ou un solde v1.1 déjà encaissé ne reçoit jamais de facture d'acompte rétroactive (jamais kind INVOICE).
UPDATE "Payment" SET "legacyUninvoiced" = true WHERE "status" = 'PAID' AND "kind" IN ('DEPOSIT', 'BALANCE');
-- D-15 : marque, par instance, les factures déjà émises à la migration (pas de date en dur : chaque instance migre à sa date).
UPDATE "Invoice" SET "issuedBeforeDepositCutover" = true WHERE "status" IN ('ISSUED', 'PAID');
