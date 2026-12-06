import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@nolvi/db";
import type { CreditNoteIssuedHook } from "@nolvi/invoicing";
import { toCents, type InvoiceDto } from "@nolvi/shared";
import Decimal from "decimal.js";
import { RefundRowsWriter } from "./refund-rows.writer";

// RefundIntentHook : corps du crochet d'avoir (CREDIT_NOTE_ISSUED_HOOK, v1.4 phase 2, RFD-01, D-02).
//
// Il tourne DANS la transaction d'émission de l'avoir (non scopée par forOrg) : il n'écrit que la ligne d'intention de
// remboursement (plus son événement CREATED), orgId explicite dans chaque where et chaque data, sans aucun appel réseau
// ni client Stripe (C2). Le client brut n'est pas importé : la transaction de l'appelant lui est passée.
//
// RFD-05 / C7 : une erreur SQL fait avorter TOUTE la transaction Postgres, même attrapée en JS (et Postgres transforme
// alors le COMMIT en ROLLBACK sans erreur : l'avoir disparaîtrait alors que l'appelant reçoit un DTO). Tout le corps est
// donc isolé derrière le SAVEPOINT refund_intent, défait en cas d'échec : l'avoir reste ISSUED, seule l'intention manque.
// Un échec du SAVEPOINT ou du ROLLBACK TO lui-même n'est volontairement pas attrapé : la transaction est alors morte et
// une erreur franche vaut mieux qu'un DTO qui ne correspond à aucun avoir commité.

@Injectable()
export class RefundIntentHook implements CreditNoteIssuedHook {
  private readonly logger = new Logger(RefundIntentHook.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(RefundRowsWriter) private readonly writer: RefundRowsWriter) {}

  async onIssued(tx: Prisma.TransactionClient, creditNote: InvoiceDto): Promise<void> {
    await tx.$executeRaw`SAVEPOINT refund_intent`;
    try {
      await this.writeIntent(tx, creditNote);
      await tx.$executeRaw`RELEASE SAVEPOINT refund_intent`;
    } catch {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT refund_intent`;
      // D-12 : l'identifiant de l'avoir seulement, jamais l'erreur brute ni un montant.
      this.logger.warn(`Intention de remboursement non écrite pour l'avoir ${creditNote.id}, l'avoir reste émis.`);
    }
  }

  private async writeIntent(tx: Prisma.TransactionClient, cn: InvoiceDto): Promise<void> {
    if (cn.correctedInvoiceId == null) return;
    const original = await tx.invoice.findFirst({
      where: { id: cn.correctedInvoiceId, orgId: cn.orgId },
      select: { id: true, status: true, depositPaymentId: true, paymentMethod: true },
    });
    if (original == null) return;
    const paid = await tx.payment.findMany({
      where: { orgId: cn.orgId, invoiceId: original.id, status: "PAID" },
    });
    // Un avoir porte un total négatif (lignes miroir négatées) : le montant remboursable est sa valeur absolue.
    const creditNoteCents = toCents(new Decimal(cn.ttcTotal ?? "0").abs());
    if (paid.length !== 1 || creditNoteCents <= 0) return;
    await this.writer.insertIfAbsent(tx, {
      orgId: cn.orgId,
      creditNoteId: cn.id,
      invoiceId: original.id,
      paymentId: paid[0].id,
      status: "QUEUED",
      blockReason: null,
      // D-08 : le remboursement est le montant encaissé en entier, lu sur le paiement.
      amountCents: paid[0].amountCents,
      failureCode: null,
    });
  }
}
