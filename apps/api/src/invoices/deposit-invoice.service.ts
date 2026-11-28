import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma } from "@kessel/db";
import { InvoiceIssueService } from "@kessel/invoicing";
import {
  InvoiceSource,
  InvoiceStatus,
  buildDepositInvoiceLines,
  computeLegalChecklist,
  depositLabelLocale,
  depositLineLabel,
  depositRateGroups,
  resolveLineVatRate,
  withoutStaleRoutingRule,
  type BudgetVatLineInput,
  type BuyerLegalIdentity,
  type DepositInvoiceBreakdown,
  type InvoiceDto,
  type MissingLegalField,
  type SellerLegalIdentity,
} from "@kessel/shared";
import { DepositDraftAlertService } from "./deposit-draft-alert.service";
import { InvoiceEmailService } from "./invoice-email.service";
import { InvoiceFinalizationService } from "./invoice-finalization.service";
import { InvoicesReadService } from "./invoices-read.service";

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
// Livraison (D-19, C-01) : PDF, Factur-X puis email au contact du deal, APRÈS le commit de l'émission, hors de
// toute transaction. Rien de ce qui suit ne lève : l'acompte est encaissé, Stripe n'a pas à rejouer pour un email.
// Une réservation atomique (updateMany) empêche le double envoi entre livraisons parallèles ; une réservation
// plus vieille que DEPOSIT_DELIVERY_CLAIM_MS (crash entre commit et envoi) est reprise au rejeu suivant.
//
// Org lue sur le Payment (jamais les metadata Stripe), projet et client relus par { id, orgId } (T-3-03).
// basePrisma (non scopé) : l'émission s'appuie sur du SQL brut que forOrg ne scope pas (Pitfall 2).

const UNIQUE_VIOLATION = "P2002";
/** Durée pendant laquelle une livraison réservée est considérée en cours ; au-delà, un rejeu la reprend. */
export const DEPOSIT_DELIVERY_CLAIM_MS = 600_000;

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

// Facture d'acompte déjà créée : de quoi décider s'il reste une livraison à faire.
interface ExistingDeposit {
  id: string;
  status: string;
  depositEmailStatus: string | null;
}

// Résultat de la transaction : id du brouillon, facture émise (identité complète) et champs manquants sinon.
// `rateFallback` : budget illisible, brouillon au taux par défaut de l'org (celui de la ligne unique), jamais émis
// automatiquement ; l'owner en est prévenu par l'alerte du brouillon (G-03-10). Null sinon.
interface CreatedDeposit {
  invoiceId: string;
  issued: InvoiceDto | null;
  missing: MissingLegalField[];
  rateFallback: { vatRate: number } | null;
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
    @Inject(InvoiceFinalizationService) private readonly finalization: InvoiceFinalizationService,
    @Inject(InvoiceEmailService) private readonly email: InvoiceEmailService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
  ) {}

  async ensureForPaymentIntent(paymentIntentId: string): Promise<void> {
    const payment = await this.findEligiblePayment(paymentIntentId);
    if (!payment) return;
    // Facture déjà là : rien à créer, aucune alerte (D-04). Un acompte émis resté PENDING reprend sa livraison.
    const existing = await this.findDepositInvoice(payment.id);
    if (existing) return this.resumeDelivery(payment.orgId, existing);
    let created: CreatedDeposit | null;
    try {
      created = await this.createDeposit(payment);
    } catch (err: unknown) {
      // Livraison concurrente : l'index unique de depositPaymentId a départagé, l'autre transaction a gagné.
      const winner = isUniqueViolation(err) ? await this.findDepositInvoice(payment.id) : null;
      if (!winner) throw err;
      return this.resumeDelivery(payment.orgId, winner);
    }
    if (!created) return;
    if (created.issued) return this.deliverIssued(payment.orgId, created.issued, { documentsReady: false });
    if (created.rateFallback) {
      this.logger.warn(`Acompte ${payment.id} encaissé : facture d'acompte laissée en brouillon, taux à vérifier avant émission`);
    }
    if (created.missing.length > 0) {
      this.logger.warn(
        `Acompte ${payment.id} encaissé : facture d'acompte laissée en brouillon, identité légale incomplète (${created.missing.length} champ(s))`,
      );
    }
    // D-04, G-03-10 : une seule alerte, à la création du brouillon, pour l'identité et/ou le taux deviné.
    await this.alerts.notifyOwner(payment.orgId, created.invoiceId, created.missing, created.rateFallback);
  }

  // Livraison d'une facture d'acompte émise. `documentsReady` : le PDF et le Factur-X viennent d'être produits
  // par l'appelant (émission par clic), sinon ils sont générés ici. Ne lève jamais.
  async deliverIssued(orgId: string, invoice: InvoiceDto, opts: { documentsReady: boolean }): Promise<void> {
    try {
      if (!(await this.claimDelivery(orgId, invoice.id))) return;
      const ready = opts.documentsReady ? invoice : await this.finalization.completeIssued(orgId, invoice);
      await this.email.sendDepositInvoiceAutomatically(orgId, ready);
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Livraison de la facture d'acompte ${invoice.id} en échec (${type})`);
      // 03 WR-02 : sans cette écriture le statut resterait PENDING et l'owner ne verrait rien sur la fiche.
      await this.email.recordFailedDelivery(orgId, invoice.id);
    }
  }

  // Réservation atomique (T-3-25) : un seul appelant obtient la livraison. Statut PENDING sans réservation, ou
  // réservation périmée (crash avant l'envoi).
  private async claimDelivery(orgId: string, invoiceId: string): Promise<boolean> {
    const now = Date.now();
    const { count } = await basePrisma.invoice.updateMany({
      where: {
        id: invoiceId,
        orgId,
        depositEmailStatus: "PENDING",
        OR: [{ depositEmailAt: null }, { depositEmailAt: { lt: new Date(now - DEPOSIT_DELIVERY_CLAIM_MS) } }],
      },
      data: { depositEmailAt: new Date(now) },
    });
    return count > 0;
  }

  // Reprise après crash entre commit et envoi : acompte émis (PAID) dont l'email est resté PENDING.
  private async resumeDelivery(orgId: string, existing: ExistingDeposit): Promise<void> {
    if (existing.status !== InvoiceStatus.PAID || existing.depositEmailStatus !== "PENDING") return;
    try {
      const invoice = await this.invoicesRead.getForOrg(orgId, existing.id);
      if (invoice) await this.deliverIssued(orgId, invoice, { documentsReady: false });
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Reprise de la livraison de la facture d'acompte ${existing.id} en échec (${type})`);
    }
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
    if (!ctx) {
      this.logger.error(
        `Acompte ${payment.id} encaissé : projet ou organisation du paiement introuvable, aucune facture d'acompte créée`,
      );
      return null;
    }
    const { org, clientOrgId, client } = ctx;
    // Fonction pure : ne lève pas, un manque mène à D-02 et non à une erreur (C-01).
    // Les lignes org et client entières portent vatRegime et routingAddress. Seule l'adresse de routage (R6) n'est pas
    // une condition d'émission de l'acompte automatique : sinon une surcharge périmée le ferait basculer en brouillon
    // D-02 (G-07-15, T-07-02). Elle n'est pas figée à l'émission (effectiveRoutingOverride dans buildIssuanceData), le
    // CII porte alors le SIREN nu. Le numéro de TVA d'un vendeur NORMAL (R5, BR-S-02) reste exigé : son manque mène à D-02.
    const missing = computeLegalChecklist(
      withoutStaleRoutingRule(org as unknown as SellerLegalIdentity),
      client ? withoutStaleRoutingRule(client as unknown as BuyerLegalIdentity) : null,
      { operationCategory: org.defaultOperationCategory },
    );
    const { breakdown, fallback } = this.breakdownOrFallback(ctx, payment);
    // Repli : la ligne unique du breakdown porte le taux par défaut de l'org. Hors régime NORMAL, le taux vaut 0 dans
    // les deux calculs : rien n'est deviné, ni marqué, ni signalé, et la facture s'émet d'office (WR-09).
    const isRateGuessed = fallback && org.vatRegime === "NORMAL";
    const rateFallback = isRateGuessed ? { vatRate: Number(breakdown.lines[0]?.vatRate) } : null;
    if (breakdown.lines.length === 0) {
      this.logger.error(
        `Acompte ${payment.id} encaissé : aucune ligne de facture d'acompte calculée (montant nul ou négatif), aucune facture créée`,
      );
      return null;
    }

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
            ...(isRateGuessed ? { rateFallback: true } : {}),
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
      // Repli : un taux deviné ne s'émet pas, l'owner le voit et émet par clic (D-05).
      if (missing.length > 0 || isRateGuessed) return { invoiceId: draft.id, issued: null, missing, rateFallback };
      // Brouillon et émission dans la même transaction : un échec annule le brouillon et le numéro.
      const issued = await this.issuer.issueWithinTx(tx, { orgId: payment.orgId, id: draft.id, now: new Date() });
      return { invoiceId: draft.id, issued, missing, rateFallback };
    });
  }

  // Un budget illisible (WR-01) ne fait jamais répondre 500 au webhook : repli sur une liste de lignes vide, soit un
  // groupe au taux par défaut de l'org. Le log ne porte que l'id du paiement et la classe d'erreur (T-3-46).
  private breakdownOrFallback(
    ctx: DepositContext,
    payment: EligiblePayment,
  ): { breakdown: DepositInvoiceBreakdown; fallback: boolean } {
    try {
      return { breakdown: this.computeBreakdown(ctx, payment, this.mapBudgetLines(ctx)), fallback: false };
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.error(
        `Acompte ${payment.id} encaissé : budget du projet illisible (${type}), brouillon au taux par défaut de l'organisation à vérifier avant émission`,
      );
      return { breakdown: this.computeBreakdown(ctx, payment, []), fallback: true };
    }
  }

  // Lignes du budgetSnapshot : quantité, prix et taux résolu par la règle du régime (0 hors NORMAL).
  private mapBudgetLines({ org, project }: DepositContext): BudgetVatLineInput[] {
    const orgDefaultRate = org.defaultVatRate.toString();
    const snapshot = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
    return (snapshot.lines ?? []).map((l) => ({
      quantity: l.qty,
      unitPrice: l.unitPrice,
      vatRate: resolveLineVatRate(org.vatRegime, l.vatRate, orgDefaultRate),
    }));
  }

  // Lignes de l'acompte par taux du budget (D-23) : l'encaissé est toujours un TTC. Repli sur le taux de l'org sans
  // ligne de budget. Libellé suffixé du taux en régime NORMAL.
  private computeBreakdown(
    ctx: DepositContext,
    payment: EligiblePayment,
    budgetLines: BudgetVatLineInput[],
  ): DepositInvoiceBreakdown {
    const { org, project } = ctx;
    const orgDefaultRate = org.defaultVatRate.toString();
    const groups = depositRateGroups(budgetLines, resolveLineVatRate(org.vatRegime, null, orgDefaultRate));
    return buildDepositInvoiceLines({
      amountCents: payment.amountCents,
      groups,
      regime: org.vatRegime,
      label: (vatRate) => depositLineLabel(project.title, org.vatRegime, vatRate, depositLabelLocale(org.defaultLocale)),
    });
  }

  private async findDepositInvoice(paymentId: string): Promise<ExistingDeposit | null> {
    return basePrisma.invoice.findUnique({
      where: { depositPaymentId: paymentId },
      select: { id: true, status: true, depositEmailStatus: true },
    });
  }
}
