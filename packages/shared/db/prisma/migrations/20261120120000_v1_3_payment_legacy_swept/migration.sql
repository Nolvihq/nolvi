-- v1.3 Phase 3, G-03-1 : marqueur du balayage de démarrage WR-03 (date de rattachement d'un acompte v1.1 encaissé hors v1.3).
-- Aucune reprise de données : le balayage n'a jamais été livré sur main, aucune instance ne porte un paiement balayé sans marqueur.

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "legacySweptAt" TIMESTAMP(3);
