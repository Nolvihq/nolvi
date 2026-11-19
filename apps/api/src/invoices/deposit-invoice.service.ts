import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma } from "@kessel/db";
import { InvoiceIssueService } from "@kessel/invoicing";
import {
  InvoiceSource,
  InvoiceStatus,
  buildDepositInvoiceLines,
  computeLegalChecklist,
  depositRateGroups,
  formatVatRatePercent,
  resolveLineVatRate,
  type BuyerLegalIdentity,
  type DepositInvoiceBreakdown,
  type InvoiceDto,
  type MissingLegalField,
  type SellerLegalIdentity,
} from "@kessel/shared";
import { DepositDraftAlertService } from "./deposit-draft-alert.service";

// DepositInvoiceService — facture d'acompte automatique (DEP-01, D-01). Vit dans apps/api : l'orchestration
// cross-domaine paiements <-> facturation est interdite dans les packages domaine (FOUND-05, C-01).
//
// ensureForPaymentIntent est appelée à CHAQUE payment_intent.succeeded (comme markInvoicePaidForPaymentIntent) :
// rejouable, sûre à répéter. Elle ne lève jamais sur un refus métier (checklist légale) : le client qui vient
// de payer n'a pas à subir un problème d'identité de l'agence (D-02) ; l'acompte reste PAID et un brouillon
// sans numéro est créé, l'owner en est prévenu une seule fois (D-04). Seules les erreurs d'infrastructure
// remontent, Stripe réessaie alors le webhook.
//
// Un brouillon existant ne déclenche rien : l'owner l'émet par clic (D-05), jamais par un rejeu du webhook.
//
// Unicité (C-02) : garantie en base par Invoice.depositPaymentId @unique, pas par ce code. Une livraison
// concurrente perd sur l'index unique (P2002) et sort en silence. Payment.invoiceId n'est JAMAIS écrit ici :
// il désigne le règlement d'une facture (markInvoicePaid, lien de paiement public).
//
// Garde de bascule (C-03) : un Payment legacyUninvoiced (déjà PAID à la migration) ne produit jamais de facture.
//
// Org lue sur le Payment (jamais les metadata Stripe), projet et client relus par { id, orgId } (T-3-03).
// basePrisma (non scopé) : l'émission s'appuie sur du SQL brut que forOrg ne scope pas (Pitfall 2).

const UNIQUE_VIOLATION = "P2002";

// Forme d'un budgetSnapshot (Project.budgetSnapshot) : seules les lignes comptent ici.
interface BudgetSnapshotShape {
  lines?: { qty: string; unitPrice: string; vatRate?: string }[];
}

// Paiement d'acompte éligible : les champs optionnels du modèle sont déjà vérifiés.
interface EligiblePayment {
  id: string;
  orgId: string;
  projectId: string;
  paidAt: Date;
  amountCents: number;
}

interface DepositContext {
  project: { title: string; budgetSnapshot: unknown };
  org: NonNullable<Awaited<ReturnType<typeof basePrisma.organization.findUnique>>>;
  clientOrgId: string | null;
  client: unknown;
}

// Résultat de la transaction : id du brouillon, facture émise (identité complète) et champs manquants sinon.
interface CreatedDeposit {
  invoiceId: string;
  issued: InvoiceDto | null;
  missing: MissingLegalField[];
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === UNIQUE_VIOLATION;
}

@Injectable()
export class DepositInvoiceService {
  private readonly logger = new Logger(DepositInvoiceService.name);

  constructor(
    @Inject(InvoiceIssueService) private readonly issuer: InvoiceIssueService,
    @Inject(DepositDraftAlertService) private readonly alerts: DepositDraftAlertService,
  ) {}

  async ensureForPaymentIntent(paymentIntentId: string): Promise<void> {
    const payment = await this.findEligiblePayment(paymentIntentId);
    if (!payment) return;
    // Facture déjà là (brouillon ou émise) : rien à créer, et aucune alerte (D-04, D-05).
    if (await this.hasDepositInvoice(payment.id)) return;
    let created: CreatedDeposit | null;
    try {
      created = await this.createDeposit(payment);
    } catch (err: unknown) {
      // Livraison concurrente : l'index unique de depositPaymentId a départagé, l'autre transaction a gagné.
      if (isUniqueViolation(err) && (await this.hasDepositInvoice(payment.id))) return;
      throw err;
    }
    if (!created || created.issued) return;
    this.logger.warn(
      `Acompte ${payment.id} encaissé : facture d'acompte laissée en brouillon, identité légale incomplète (${created.missing.length} champ(s))`,
    );
    await this.alerts.notifyOwner(payment.orgId, created.invoiceId, created.missing);
  }

  // Un Payment DEPOSIT PAID rattaché à un projet, hors bascule historique (C-03). Org lue sur le Payment.
  private async findEligiblePayment(paymentIntentId: string): Promise<EligiblePayment | null> {
    const payment = await basePrisma.payment.findUnique({ where: { stripePaymentIntentId: paymentIntentId } });
    if (
      !payment ||
      payment.kind !== "DEPOSIT" ||
      payment.status !== "PAID" ||
      !payment.projectId ||
      !payment.paidAt ||
      payment.legacyUninvoiced
    ) {
      return null;
    }
    const { id, orgId, projectId, paidAt, amountCents } = payment;
    return { id, orgId, projectId, paidAt, amountCents };
  }

  // Projet, organisation et client relus par { id, orgId } (T-3-03).
  private async loadContext(payment: EligiblePayment): Promise<DepositContext | null> {
    const { orgId, projectId } = payment;
    const project = await basePrisma.project.findFirst({
      where: { id: projectId, orgId },
      include: { deal: { select: { clientOrgId: true } } },
    });
    if (!project) return null;
    const org = await basePrisma.organization.findUnique({ where: { id: orgId } });
    if (!org) return null;
    const clientOrgId = project.deal.clientOrgId;
    const client = clientOrgId ? await basePrisma.clientOrg.findFirst({ where: { id: clientOrgId, orgId } }) : null;
    return { project, org, clientOrgId, client };
  }

  private async createDeposit(payment: EligiblePayment): Promise<CreatedDeposit | null> {
    const ctx = await this.loadContext(payment);
    if (!ctx) return null;
    const { org, clientOrgId, client } = ctx;
    // Fonction pure : ne lève pas, un manque mène à D-02 et non à une erreur (C-01).
    const missing = computeLegalChecklist(
      org as unknown as SellerLegalIdentity,
      client as unknown as BuyerLegalIdentity | null,
      { operationCategory: org.defaultOperationCategory },
    );
    const breakdown = this.computeBreakdown(ctx, payment);
    if (breakdown.lines.length === 0) return null;

    return basePrisma.$transaction(async (tx) => {
      const draft = await tx.invoice.create({
        data: {
          orgId: payment.orgId,
          projectId: payment.projectId,
          clientOrgId,
          status: InvoiceStatus.DRAFT,
          operationCategory: org.defaultOperationCategory,
          depositPaymentId: payment.id,
          depositSnapshot: {
            collectedAt: payment.paidAt.toISOString(),
            collectedCents: payment.amountCents,
            gapCents: breakdown.gapCents,
          },
          lines: {
            create: breakdown.lines.map((line, position) => ({
              sourceType: InvoiceSource.DEPOSIT,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              vatRate: line.vatRate,
              position,
            })),
          },
        },
        select: { id: true },
      });
      // D-02 : identité incomplète, le brouillon reste sans numéro (le paiement est déjà PAID).
      if (missing.length > 0) return { invoiceId: draft.id, issued: null, missing };
      // Brouillon et émission dans la même transaction : un échec annule le brouillon et le numéro.
      const issued = await this.issuer.issueWithinTx(tx, { orgId: payment.orgId, id: draft.id, now: new Date() });
      return { invoiceId: draft.id, issued, missing };
    });
  }

  // Lignes de l'acompte par taux du budget (D-23) : l'encaissé est toujours un TTC. Taux résolus par la règle du
  // régime (0 hors NORMAL), repli sur le taux de l'org sans ligne de budget. Libellé suffixé du taux en régime NORMAL.
  private computeBreakdown(ctx: DepositContext, payment: EligiblePayment): DepositInvoiceBreakdown {
    const { org, project } = ctx;
    const orgDefaultRate = org.defaultVatRate.toString();
    const snapshot = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
    const budgetLines = (snapshot.lines ?? []).map((l) => ({
      quantity: l.qty,
      unitPrice: l.unitPrice,
      vatRate: resolveLineVatRate(org.vatRegime, l.vatRate, orgDefaultRate),
    }));
    const groups = depositRateGroups(budgetLines, resolveLineVatRate(org.vatRegime, null, orgDefaultRate));
    const base = `Acompte sur ${project.title}`;
    return buildDepositInvoiceLines({
      amountCents: payment.amountCents,
      groups,
      regime: org.vatRegime,
      label: (vatRate) => (org.vatRegime === "NORMAL" ? `${base} (TVA ${formatVatRatePercent(vatRate)} %)` : base),
    });
  }

  private async hasDepositInvoice(paymentId: string): Promise<boolean> {
    const existing = await basePrisma.invoice.findUnique({
      where: { depositPaymentId: paymentId },
      select: { id: true },
    });
    return existing !== null;
  }
}
