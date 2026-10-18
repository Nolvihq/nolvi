-- WR-03 : un paiement de facture (pay-link) n'est plus enregistré comme solde de projet (BALANCE).
-- Postgres n'autorise pas l'usage d'une valeur ajoutée par ALTER TYPE ... ADD VALUE dans la même
-- transaction : le backfill est dans la migration suivante (20261018210100_v1_2_payment_kind_invoice_backfill).

-- AlterEnum
ALTER TYPE "PaymentKind" ADD VALUE 'INVOICE';
