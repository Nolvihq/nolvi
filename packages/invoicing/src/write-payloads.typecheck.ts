// Garde de compilation (03 IN-03) : ce fichier échoue à tsc si les payloads d'écriture Prisma des colonnes
// d'acompte cessent d'être contrôlés (régression : retour de `as never`). Aucun runtime ; non exécuté par vitest.
import type { Prisma } from "@kessel/db";

// Champ mal orthographié sur la mise à jour d'une facture.
const badEmailStatus: Prisma.InvoiceUncheckedUpdateInput = {
  // @ts-expect-error depositEmailStatuss n'existe pas (depositEmailStatus)
  depositEmailStatuss: "SENT",
};

// Référence d'acompte figée au singulier : le champ est priorInvoiceRefs.
const badPriorRefs: Prisma.InvoiceUncheckedUpdateInput = {
  // @ts-expect-error priorInvoiceRef n'existe pas (priorInvoiceRefs)
  priorInvoiceRef: [],
};

// Statut d'email d'acompte hors énumération.
const badStatusValue: Prisma.InvoiceUncheckedUpdateInput = {
  // @ts-expect-error "DELIVERED" n'est pas un DepositEmailStatus
  depositEmailStatus: "DELIVERED",
};

// Ligne de reprise : depositInvoiceID mal casé.
const badLine: Prisma.InvoiceLineCreateManyInput = {
  invoiceId: "i",
  description: "d",
  quantity: 1,
  unitPrice: 1,
  vatRate: 20,
  position: 0,
  // @ts-expect-error depositInvoiceID n'existe pas (depositInvoiceId)
  depositInvoiceID: null,
};

void [badEmailStatus, badPriorRefs, badStatusValue, badLine];
