import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@nolvi/db";
import type { CreditNoteIssuedHook } from "@nolvi/invoicing";
import { toCents, type InvoiceDto } from "@nolvi/shared";
import Decimal from "decimal.js";
import { chooseRefundSource, type RefundSource } from "./refund-source";
import { RefundRowsWriter, type RefundIntent } from "./refund-rows.writer";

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
      select: { id: true, status: true, depositPaymentId: true },
    });
    if (original == null) return;
    // L'avoir ne porte jamais depositPaymentId (C7c) : le Payment d'un acompte se retrouve par l'original.
    const depositPayment =
      original.depositPaymentId == null
        ? null
        : await tx.payment.findFirst({
            where: { id: original.depositPaymentId, orgId: cn.orgId },
            select: { id: true, status: true, amountCents: true, paidAt: true },
          });
    const paidPayments = await tx.payment.findMany({
      where: { orgId: cn.orgId, invoiceId: original.id, status: "PAID" },
      select: { id: true, amountCents: true, paidAt: true },
    });
    const source = chooseRefundSource({
      originalStatus: original.status,
      depositPayment,
      paidPayments,
      // Un avoir porte un total négatif (lignes miroir négatées) : le montant de référence est sa valeur absolue.
      creditNoteTtcCents: toCents(new Decimal(cn.ttcTotal ?? "0").abs()),
      now: new Date(),
    });
    const intent = this.toIntent(cn, original.id, source);
    if (intent == null) return;
    if (source.kind === "MANUAL" && source.code === "MULTIPLE_PAYMENTS") {
      // D-12 : l'identifiant de la facture seulement, jamais un montant ni un identifiant Stripe.
      this.logger.warn(`Plusieurs paiements encaissés sur la facture ${original.id} : remboursement à faire à la main.`);
    }
    await this.writer.insertIfAbsent(tx, intent);
  }

  // STRIPE devient QUEUED, MANUAL devient MANUAL_REQUIRED (paiement nul, code d'échec borné), NONE n'écrit rien.
  // Jamais de ligne BLOCKED ici (C2).
  private toIntent(cn: InvoiceDto, originalId: string, source: RefundSource): RefundIntent | null {
    const common = { orgId: cn.orgId, creditNoteId: cn.id, invoiceId: originalId, blockReason: null } as const;
    switch (source.kind) {
      case "STRIPE":
        return { ...common, paymentId: source.paymentId, status: "QUEUED", amountCents: source.amountCents, failureCode: null };
      case "MANUAL":
        return { ...common, paymentId: null, status: "MANUAL_REQUIRED", amountCents: source.amountCents, failureCode: source.code };
      case "NONE":
        return null;
    }
  }
}
