-- v1.3 Phase 3 : une ligne de facture peut provenir d'un acompte encaissé (facture d'acompte automatique).
-- Postgres n'autorise pas l'usage d'une valeur ajoutée par ALTER TYPE ... ADD VALUE dans la même
-- transaction : colonnes, index et reprise de données sont dans la migration suivante (20261119120100_v1_3_deposit_invoices).

-- AlterEnum
ALTER TYPE "InvoiceSource" ADD VALUE 'DEPOSIT';
