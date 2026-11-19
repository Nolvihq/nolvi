import { Inject, Injectable, Logger } from "@nestjs/common";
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
// de payer n'a pas à subir un problème d'identité de l'agence (D-02) ; l'acompte reste PAID et un brouillon
// sans numéro est créé. Seules les erreurs d'infrastructure remontent, Stripe réessaie alors le webhook.
//
// Unicité (C-02) : garantie en base par Invoice.depositPaymentId @unique, pas par ce code. Une livraison
// concurrente perd sur l'index unique (P2002) et sort en silence. Payment.invoiceId n'est JAMAIS écrit ici :
// il désigne le règlement d'une facture (markInvoicePaid, lien de paiement public).
//
// Garde de bascule (C-03) : un Payment legacyUninvoiced (déjà PAID à la migration) ne produit jamais de facture.
//
// Org lue sur le Payment (jamais les metadata Stripe), projet et client relus par { id, orgId } (T-3-03).
// basePrisma (non scopé) : l'émission s'appuie sur du SQL brut que forOrg ne scope pas (Pitfall 2).

const AMOUNT_DECIMALS = 2;
const PERCENT = 100;
const UNIQUE_VIOLATION = "P2002";

// Forme d'un budgetSnapshot (Project.budgetSnapshot) : seules les lignes et le TTC nous intéressent.
interface BudgetSnapshotShape {
  ttcTotal?: string;
  lines?: { vatRate?: string }[];
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === UNIQUE_VIOLATION;
}

@Injectable()
export class DepositInvoiceService {
  private readonly logger = new Logger(DepositInvoiceService.name);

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
    // C-03 : acompte déjà encaissé à la bascule, un événement rejoué tard ne crée jamais de facture rétroactive.
    if (payment.legacyUninvoiced) return;

    if (await this.hasDepositInvoice(payment.id)) return;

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

    const { unitPrice, ratePercent, vatRate, depositSnapshot } = this.computeDeposit(project, org, payment);

    try {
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
        // D-02 : identité incomplète, le brouillon reste sans numéro (le paiement est déjà PAID).
        if (missing.length > 0) return;
        // Brouillon et émission dans la même transaction : un échec annule le brouillon et le numéro.
        await this.issuer.issueWithinTx(tx, { orgId, id: draft.id, now: new Date() });
      });
    } catch (err: unknown) {
      // Livraison concurrente : l'index unique de depositPaymentId a départagé, l'autre transaction a gagné.
      if (isUniqueViolation(err) && (await this.hasDepositInvoice(payment.id))) return;
      throw err;
    }

    if (missing.length > 0) {
      this.logger.warn(
        `Acompte ${payment.id} encaissé : facture d'acompte laissée en brouillon, identité légale incomplète (${missing.length} champ(s))`,
      );
    }
  }

  // Montants de la facture d'acompte (tranche à taux unique) : première ligne du budget, repli taux par défaut
  // de l'org. Acompte TTC (snapshot récent) : HT = TTC / (1 + taux), ROUND_HALF_UP ; ancien snapshot sans ttcTotal :
  // acompte déjà en HT. gapCents = TTC recalculé moins encaissé (D-23).
  private computeDeposit(
    project: { budgetSnapshot: unknown },
    org: { vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM"; defaultVatRate: { toString(): string } },
    payment: { amountCents: number; paidAt: Date | null },
  ): { unitPrice: string; ratePercent: string; vatRate: number; depositSnapshot: DepositSnapshot } {
    const snapshot = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
    const vatRate = resolveLineVatRate(org.vatRegime, snapshot.lines?.[0]?.vatRate, org.defaultVatRate.toString());
    const collected = new Decimal(payment.amountCents).dividedBy(PERCENT);
    const unitPrice = (snapshot.ttcTotal ? collected.dividedBy(new Decimal(1).plus(vatRate)) : collected)
      .toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP)
      .toFixed(AMOUNT_DECIMALS);
    const totals = computeVatTotals([{ unitPrice, quantity: "1", vatRate }], org.vatRegime);
    return {
      unitPrice,
      vatRate,
      ratePercent: new Decimal(vatRate).times(PERCENT).toString().replace(".", ","),
      depositSnapshot: {
        collectedAt: (payment.paidAt as Date).toISOString(),
        collectedCents: payment.amountCents,
        gapCents: toCents(totals.ttc) - payment.amountCents,
      },
    };
  }

  private async hasDepositInvoice(paymentId: string): Promise<boolean> {
    const existing = await basePrisma.invoice.findUnique({
      where: { depositPaymentId: paymentId },
      select: { id: true },
    });
    return existing !== null;
  }
}
