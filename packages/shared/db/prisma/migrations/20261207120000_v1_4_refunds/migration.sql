-- v1.4 Phase 2, RFD-01..05 : remboursement sur avoir (Refund, RefundEvent)
-- Aucune reprise de données : tables neuves, aucun avoir antérieur n'est rattrapé (D-04).

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('QUEUED', 'BLOCKED', 'SUBMITTING', 'PENDING', 'SUCCEEDED', 'FAILED', 'MANUAL_REQUIRED', 'MANUAL_DONE', 'NOT_REQUIRED');

-- CreateEnum
CREATE TYPE "RefundBlockReason" AS ENUM ('DISPUTE_OPEN', 'DISPUTE_LOST', 'PAYMENT_UNSETTLED');

-- CreateEnum
CREATE TYPE "RefundChannel" AS ENUM ('CARD', 'SEPA_DEBIT', 'OTHER');

-- CreateEnum
CREATE TYPE "RefundEventKind" AS ENUM ('CREATED', 'SUBMITTED', 'PENDING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'RESUMED', 'NOT_REQUIRED', 'RETRIED', 'MANUAL_MARKED', 'DISPUTE_NOTED', 'STRIPE_CANCELED');

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "creditNoteId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paymentId" TEXT,
    "status" "RefundStatus" NOT NULL,
    "blockReason" "RefundBlockReason",
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "channel" "RefundChannel",
    "stripeRefundId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "keyAttempt" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lockedUntil" TIMESTAMP(3),
    "submitStartedAt" TIMESTAMP(3),
    "failureCode" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "succeededAt" TIMESTAMP(3),
    "manualDate" TIMESTAMP(3),
    "manualMethod" "InvoicePaymentMethod",
    "manualNote" TEXT,
    "manualByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "kind" "RefundEventKind" NOT NULL,
    "stripeEventId" TEXT,
    "actorUserId" TEXT,
    "code" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Refund_creditNoteId_key" ON "Refund"("creditNoteId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_stripeRefundId_key" ON "Refund"("stripeRefundId");

-- CreateIndex
CREATE INDEX "Refund_orgId_status_idx" ON "Refund"("orgId", "status");

-- CreateIndex
CREATE INDEX "Refund_status_nextAttemptAt_idx" ON "Refund"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Refund_orgId_invoiceId_idx" ON "Refund"("orgId", "invoiceId");

-- CreateIndex
CREATE INDEX "Refund_paymentId_idx" ON "Refund"("paymentId");

-- CreateIndex
CREATE INDEX "RefundEvent_orgId_refundId_occurredAt_idx" ON "RefundEvent"("orgId", "refundId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundEvent_refundId_stripeEventId_key" ON "RefundEvent"("refundId", "stripeEventId");

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_creditNoteId_fkey" FOREIGN KEY ("creditNoteId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundEvent" ADD CONSTRAINT "RefundEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundEvent" ADD CONSTRAINT "RefundEvent_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;
