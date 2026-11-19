import { Inject, Injectable } from "@nestjs/common";
import Decimal from "decimal.js";
import { basePrisma } from "@kessel/db";
import { InvoiceIssueService } from "@kessel/invoicing";
import {
  InvoiceSource,
  InvoiceStatus,
  computeLegalChecklist,
  computeVatTotals,
  resolveLineVatRate,
  toCents,
  type BuyerLegalIdentity,
  type DepositSnapshot,
  type SellerLegalIdentity,
} from "@kessel/shared";

// DepositInvoiceService — facture d'acompte automatique (DEP-01, D-01). Vit dans apps/api : l'orchestration
// cross-domaine paiements <-> facturation est interdite dans les packages domaine (FOUND-05, C-01).
//
// ensureForPaymentIntent est appelée à CHAQUE payment_intent.succeeded (comme markInvoicePaidForPaymentIntent) :
// rejouable, sûre à répéter. Elle ne lève jamais sur un refus métier (checklist légale) : le client qui vient
// de payer n'a pas à subir un problème d'identité de l'agence (D-02). Seules les erreurs d'infrastructure
// remontent, Stripe réessaie alors le webhook.
//
// Unicité (C-02) : garantie en base par Invoice.depositPaymentId @unique, pas par ce code. Payment.invoiceId n'est
// JAMAIS écrit ici : il désigne le règlement d'une facture (markInvoicePaid, lien de paiement public).
//
// Org lue sur le Payment (jamais les metadata Stripe), projet et client relus par { id, orgId } (T-3-03).
// basePrisma (non scopé) : l'émission s'appuie sur du SQL brut que forOrg ne scope pas (Pitfall 2).

const AMOUNT_DECIMALS = 2;
const PERCENT = 100;

// Forme d'un budgetSnapshot (Project.budgetSnapshot) : seules les lignes et le TTC nous intéressent.
interface BudgetSnapshotShape {
  ttcTotal?: string;
  lines?: { vatRate?: string }[];
}

@Injectable()
export class DepositInvoiceService {
  constructor(@Inject(InvoiceIssueService) private readonly issuer: InvoiceIssueService) {}

  async ensureForPaymentIntent(paymentIntentId: string): Promise<void> {
    const payment = await basePrisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
    });
    if (
      !payment ||
      payment.kind !== "DEPOSIT" ||
      payment.status !== "PAID" ||
      !payment.projectId ||
      !payment.paidAt
    ) {
      return;
    }

    const existing = await basePrisma.invoice.findUnique({
      where: { depositPaymentId: payment.id },
      select: { id: true },
    });
    if (existing) return;

    const { orgId, projectId, paidAt } = payment;
    const project = await basePrisma.project.findFirst({
      where: { id: projectId, orgId },
      include: { deal: { select: { clientOrgId: true } } },
    });
    if (!project) return;
    const org = await basePrisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return;
    const clientOrgId = project.deal.clientOrgId;
    const client = clientOrgId
      ? await basePrisma.clientOrg.findFirst({ where: { id: clientOrgId, orgId } })
      : null;

    // Fonction pure : ne lève pas, un manque mène à D-02 et non à une erreur (C-01).
    const missing = computeLegalChecklist(
      org as unknown as SellerLegalIdentity,
      client as unknown as BuyerLegalIdentity | null,
      { operationCategory: org.defaultOperationCategory },
    );
    if (missing.length > 0) return;

    // Taux unique (tranche tracer) : première ligne du budget, repli taux par défaut de l'org.
    const snapshot = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
    const vatRate = resolveLineVatRate(org.vatRegime, snapshot.lines?.[0]?.vatRate, org.defaultVatRate.toString());
    const collected = new Decimal(payment.amountCents).dividedBy(PERCENT);
    // Acompte TTC (snapshot récent) : HT = TTC / (1 + taux). Ancien snapshot sans ttcTotal : acompte déjà en HT.
    const unitPrice = (snapshot.ttcTotal ? collected.dividedBy(new Decimal(1).plus(vatRate)) : collected)
      .toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP)
      .toFixed(AMOUNT_DECIMALS);

    const totals = computeVatTotals([{ unitPrice, quantity: "1", vatRate }], org.vatRegime);
    const depositSnapshot: DepositSnapshot = {
      collectedAt: paidAt.toISOString(),
      collectedCents: payment.amountCents,
      gapCents: toCents(totals.ttc) - payment.amountCents,
    };
    const ratePercent = new Decimal(vatRate).times(PERCENT).toString().replace(".", ",");

    await basePrisma.$transaction(async (tx) => {
      const draft = await tx.invoice.create({
        data: {
          orgId,
          projectId,
          clientOrgId,
          status: InvoiceStatus.DRAFT,
          operationCategory: org.defaultOperationCategory,
          depositPaymentId: payment.id,
          depositSnapshot: { ...depositSnapshot },
          lines: {
            create: [
              {
                sourceType: InvoiceSource.DEPOSIT,
                description: `Acompte sur ${project.title} (TVA ${ratePercent} %)`,
                quantity: "1",
                unitPrice,
                vatRate,
                position: 0,
              },
            ],
          },
        },
        select: { id: true },
      });
      // Brouillon et émission dans la même transaction : un échec annule le brouillon et le numéro.
      await this.issuer.issueWithinTx(tx, { orgId, id: draft.id, now: new Date() });
    });
  }
}
