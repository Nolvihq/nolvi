import { ForbiddenException } from "@nestjs/common";

// assertDraft (INV-05) — garde d'immuabilité du cycle de vie DRAFT -> ISSUED -> PAID.
//
// Une facture ISSUED (ou PAID) est un document légal figé : toute mutation ultérieure
// (updateDraft / deleteDraft) est INTERDITE. La seule correction légale d'une facture émise est
// un avoir (série AV, Plan 09) — jamais une édition en place. On lève 403 plutôt que 404 : la
// facture existe bien dans l'org, mais l'opération est illégale sur son état courant.
export function assertDraft(inv: { status: string }): void {
  if (inv.status !== "DRAFT") {
    throw new ForbiddenException({ message: "Facture émise : immuable.", i18nKey: "domain.invoicing.immutable" });
  }
}
