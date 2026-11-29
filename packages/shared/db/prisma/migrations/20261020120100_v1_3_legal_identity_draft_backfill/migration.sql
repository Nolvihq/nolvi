-- v1.3 Phase 2 (D-07) : les brouillons existants reçoivent la catégorie « services ». Les factures émises (ISSUED, PAID)
-- ne sont jamais modifiées : leurs snapshots restent la source de vérité. Idempotent : ne touche que les lignes encore NULL.
UPDATE "Invoice" SET "operationCategory" = 'SERVICES' WHERE "status" = 'DRAFT' AND "operationCategory" IS NULL;
