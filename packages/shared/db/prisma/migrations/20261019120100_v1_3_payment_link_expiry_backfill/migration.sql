-- v1.3 Phase 1 (D-04) : les liens de facture permanents déjà envoyés expirent 30 jours après le déploiement.
-- now() = date de la transaction de migration. Liens d'acompte/solde (sans facture) exclus : aucun chemin
-- de régénération n'existe pour eux (décision A1). Idempotent : ne touche que les lignes encore sans expiration.
UPDATE "Payment" SET "tokenExpiresAt" = now() + interval '30 days' WHERE "paymentTokenHash" IS NOT NULL AND "invoiceId" IS NOT NULL AND "status" <> 'PAID' AND "tokenExpiresAt" IS NULL;
