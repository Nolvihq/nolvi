-- v1.3 Phase 2 : identité légale de la réforme (LEGAL-01..05). Additif, sauf renommage non destructif.
-- Aucune écriture sur sellerSnapshot / buyerSnapshot / vatSnapshot : les factures émises restent intactes (D-07).

-- CreateEnum
CREATE TYPE "OperationCategory" AS ENUM ('GOODS', 'SERVICES', 'MIXED');

-- AlterTable : D-02, renommage sans perte (les valeurs à 9 chiffres v1.2 sont signalées par la checklist)
ALTER TABLE "organization" RENAME COLUMN "siren" TO "siret";

-- AlterTable : D-05 / D-07 (défaut SERVICES posé sur les orgs existantes), D-08, D-10
ALTER TABLE "organization"
  ADD COLUMN "vatOnDebits" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "defaultOperationCategory" "OperationCategory" NOT NULL DEFAULT 'SERVICES',
  ADD COLUMN "routingAddress" TEXT;

-- AlterTable : D-04, D-10
ALTER TABLE "ClientOrg"
  ADD COLUMN "isPublicEntity" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "routingAddress" TEXT;

-- AlterTable : colonne ajoutée SANS défaut pour que les lignes existantes (dont les factures émises) restent NULL
ALTER TABLE "Invoice"
  ADD COLUMN "operationCategory" "OperationCategory",
  ADD COLUMN "deliveryAddress" JSONB;

-- Le défaut ne s'applique qu'aux insertions futures
ALTER TABLE "Invoice" ALTER COLUMN "operationCategory" SET DEFAULT 'SERVICES';
