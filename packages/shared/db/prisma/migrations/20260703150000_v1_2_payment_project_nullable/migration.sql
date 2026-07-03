-- INV-08 : Payment.projectId devient nullable — une facture free-line (sans projet) reste
-- payable via pay-link (Payment lié à invoiceId, sans projectId). Le FK reste inchangé
-- (ON DELETE RESTRICT), seule la contrainte NOT NULL est relâchée.
ALTER TABLE "Payment" ALTER COLUMN "projectId" DROP NOT NULL;
