-- v1.2 Phase 7 : taux TVA par défaut org (D-07) et moyen de paiement manuel (D-13). Additif.

-- CreateEnum
CREATE TYPE "InvoicePaymentMethod" AS ENUM ('TRANSFER', 'CHECK', 'OTHER');

-- AlterTable
ALTER TABLE "organization" ADD COLUMN "defaultVatRate" DECIMAL(5,4) NOT NULL DEFAULT 0.2000;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN "paymentMethod" "InvoicePaymentMethod";
