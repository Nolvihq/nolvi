-- WR-03 : requalifie les paiements de facture écrits en BALANCE avant l'introduction de INVOICE.
-- Seul PaymentService.createInvoicePayLink renseigne Payment.invoiceId ; les acomptes et soldes de
-- projet ne le renseignent jamais. invoiceId non nul identifie donc un paiement de facture.
-- Idempotent : rejouable sans effet une fois les lignes requalifiées.
UPDATE "Payment" SET "kind" = 'INVOICE' WHERE "invoiceId" IS NOT NULL AND "kind" = 'BALANCE';
