-- v1.3 Phase 1 : liens de paiement expirables/révocables (PROD-01, PROD-02) et email de contact d'agence (D-03, D-08). Additif.

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "tokenExpiresAt" TIMESTAMP(3),
ADD COLUMN "tokenRevokedAt" TIMESTAMP(3),
ADD COLUMN "tokenKid" TEXT;

-- AlterTable
ALTER TABLE "organization" ADD COLUMN "contactEmail" TEXT;
