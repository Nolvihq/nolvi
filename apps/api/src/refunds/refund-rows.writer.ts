import { Injectable } from "@nestjs/common";
import type { Prisma } from "@nolvi/db";
import type { RefundBlockReason, RefundFailureCode } from "@nolvi/shared";
import { randomUUID } from "node:crypto";

// Intention de remboursement à persister (D-02, D-05 à D-09). QUEUED : un envoi Stripe est attendu. BLOCKED : réservé aux
// plans suivants (le crochet d'avoir n'en crée jamais, C2). MANUAL_REQUIRED : le propriétaire rembourse hors Stripe (D-09).
export interface RefundIntent {
  orgId: string;
  creditNoteId: string;
  invoiceId: string;
  paymentId: string | null;
  status: "QUEUED" | "BLOCKED" | "MANUAL_REQUIRED";
  blockReason: RefundBlockReason | null;
  amountCents: number;
  failureCode: RefundFailureCode | null;
}

// RefundRowsWriter : écrit la ligne Refund et son événement CREATED.
//
// Il tourne DANS la transaction de l'appelant (transaction non scopée par forOrg) : orgId est explicite dans chaque data,
// aucun appel réseau, aucun journal (le crochet journalise, avec l'identifiant de l'avoir seulement). Il n'importe pas le
// client brut : la transaction lui est passée.
@Injectable()
export class RefundRowsWriter {
  // createMany + skipDuplicates : le rejeu sur le même avoir (unique creditNoteId) n'ajoute rien et ne lève pas, ce qui
  // laisserait sinon la transaction Postgres avortée. Retourne true quand la ligne vient d'être créée.
  async insertIfAbsent(tx: Prisma.TransactionClient, intent: RefundIntent): Promise<boolean> {
    const id = randomUUID();
    const dispatchable = intent.status === "QUEUED" || intent.status === "BLOCKED";
    const { count } = await tx.refund.createMany({
      data: [
        {
          id,
          orgId: intent.orgId,
          creditNoteId: intent.creditNoteId,
          invoiceId: intent.invoiceId,
          paymentId: intent.paymentId,
          status: intent.status,
          blockReason: intent.blockReason,
          amountCents: intent.amountCents,
          failureCode: intent.failureCode,
          nextAttemptAt: dispatchable ? new Date() : null,
        },
      ],
      skipDuplicates: true,
    });
    if (count !== 1) return false;
    await tx.refundEvent.create({
      data: { orgId: intent.orgId, refundId: id, kind: "CREATED", code: intent.status },
    });
    return true;
  }
}
