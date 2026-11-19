// PaymentService — domaine paiements Stripe (Phase 3, PAY-01..05).
// Wave 3 : handleWebhookEvent + createBalance + getPublicPaymentByToken implémentés (PAY-02..05).
//
// FOUND-05 : ce service importe UNIQUEMENT @kessel/db + @kessel/shared (+ node:crypto).
// L'orchestration cross-domaine (proposals → payments) est faite dans apps/api (Plan 02).
//
// T-3-card : client_secret JAMAIS loggé. STRIPE_SECRET_KEY lu uniquement depuis env (stripe.provider.ts).
// T-3-amount : amountCents calculé server-side via toCents(decimal) — jamais fourni par le client.
// T-3-resilience : Stripe call hors $transaction ; erreur Stripe → depositPending:true, aucun rollback.
// T-3-iso : org résolue UNIQUEMENT via Payment.stripePaymentIntentId (jamais metadata.orgId).
// T-3-replay : ProcessedStripeEvent.eventId @unique + forward-only status.
// T-3-enum : getPublicPaymentByToken → null retourné (anti-énumération, controller → 404).
import { randomUUID } from "node:crypto";
import { Injectable, Inject, Logger } from "@nestjs/common";
import Decimal from "decimal.js";
import { toCents } from "@kessel/shared";
import {
  STRIPE_CLIENT,
  type StripeLike,
  derivePaymentToken,
  generatePaymentToken,
  hashPaymentToken,
  isPayablePaymentIntent,
} from "./stripe.tokens";

// Chargement paresseux de basePrisma : @kessel/db/client.ts lit DATABASE_URL au chargement du
// module et lève une erreur si absent. En test, DATABASE_URL est fixé dynamiquement dans
// bootTestApp AVANT le premier appel aux méthodes async — le dynamic import() garantit que le
// module DB n'est chargé qu'à l'exécution, pas à la collecte des specs.
// Note : pas de cache module-level (_basePrisma singleton) pour éviter les problèmes d'isolation
// entre tests dans le même process vitest.
async function getBasePrisma(): Promise<typeof import("@kessel/db").basePrisma> {
  const mod = await import("@kessel/db");
  return mod.basePrisma;
}

async function getDb(): Promise<typeof import("@kessel/db").db> {
  const mod = await import("@kessel/db");
  return mod.db;
}

export interface CreateDepositArgs {
  orgId: string;
  projectId: string;
  ttcTotal: string; // Total TTC du devis, Decimal string — base de l'acompte (WR-01), toCents donne les centimes exacts
  depositPercent: number; // % acompte effectif (proposal.depositPercent ?? org.defaultDepositPercent)
}

export interface CreateDepositResult {
  paymentId: string;
  paymentToken: string;
}

export interface CreateDepositPending {
  depositPending: true;
}

export interface CreateBalanceArgs {
  orgId: string;
  projectId: string;
  balanceCents: number;
}

export interface CreateBalanceResult {
  paymentId: string;
  paymentToken: string;
}

// D-01 : durée de vie d'un lien de paiement de facture.
export const PAYMENT_LINK_TTL_DAYS = 30;
const MS_PER_DAY = 86_400_000;

export interface CreateInvoicePayLinkArgs {
  orgId: string;
  invoiceId: string;
  projectId: string | null; // null pour une facture free-line (sans projet)
  amountCents: number; // ttcTotal en centimes — calculé server-side (T-3-amount)
  tokenSecret: string; // secret HMAC du token public dérivé (D-20) — jamais loggé
  attempt: number; // nb de Payments déjà créés pour la facture (lu sous verrou) -> clé d'idempotence Stripe
  tokenKid: string; // identifiant du secret qui signe le token (PROD-02) -> Payment.tokenKid
  now: Date; // instant de création : base de l'expiration (D-01)
}

// Écrivain Payment injectable : permet à l'appelant (apps/api) de créer la ligne dans sa transaction.
export interface PaymentWriter {
  payment: { create(args: unknown): Promise<unknown> };
}

export interface CreateInvoicePayLinkResult {
  paymentId: string;
  clientSecret: string;
  paymentToken: string; // token public dérivé (D-20) — retourné au propriétaire, jamais persisté en clair
  tokenExpiresAt: Date;
}

// D-03 : lien de facture expiré ou révoqué (non payé). Aucune donnée de facture : seul l'org est exposée.
export interface ExpiredPaymentView {
  expired: true;
  orgId: string;
  orgName: string;
}

export interface PublicPaymentView {
  // null quand la facture est déjà payée (D-11) : aucun appel Stripe, rien à régler.
  clientSecret: string | null;
  alreadyPaid: boolean;
  // Facture liée (Phase 6) : numéro + échéance uniquement — jamais de lignes, client ni notes.
  invoice: { number: string; dueDate: string | null } | null;
  kind: string;
  amountCents: number;
  currency: string;
  orgName: string;
}

// PaymentReceivedPayload — exported so apps/api StripeWebhookController can type the result.
// FOUND-05 : ce type est défini ICI (@kessel/payments) — jamais de @nestjs/event-emitter import.
// apps/api/webhook-events.ts#PaymentReceivedEvent mirrors this shape.
export interface PaymentReceivedPayload {
  paymentId: string;
  orgId: string;
  kind: string;
  amountCents: number;
  currency: string;
  projectId?: string;
  // v1.2 INV-08 : présent quand le PaymentIntent est lié à une facture (pay-link) — permet à
  // l'orchestration apps/api de transitionner la facture ISSUED->PAID. Résolu via Payment (T-3-iso).
  invoiceId?: string;
}

export interface PaymentWebhookResult {
  event: "payment.received";
  payload: PaymentReceivedPayload;
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
    // basePrisma injected via module-level import (not DI) — same pattern as @kessel/proposals
  ) {}

  /**
   * Crée un PaymentIntent Stripe pour l'acompte et persiste le Payment row.
   *
   * Flux (PAY-01) :
   *   1. Calcule amountCents = toCents(ttcTotal × depositPercent / 100) — server-side exact (T-3-amount).
   *      Base TTC (WR-01) : la TVA des prestations est exigible à l'encaissement de l'acompte.
   *   2. Crée le PaymentIntent Stripe (appel réseau HORS $transaction — T-3-resilience).
   *   3. Persiste Payment(kind=DEPOSIT, status=PENDING, orgId, projectId, stripePaymentIntentId,
   *      amountCents, currency='EUR', paymentTokenHash).
   *   4. Retourne { paymentId, paymentToken } — le token clair n'est exposé qu'ici une seule fois.
   *
   * Résilience : si Stripe échoue, log sanitisé + retourne { depositPending: true } sans Payment row.
   * La signature/projet restent valides — aucun rollback (T-3-resilience).
   */
  async createDeposit(
    args: CreateDepositArgs,
  ): Promise<CreateDepositResult | CreateDepositPending> {
    const { orgId, projectId, ttcTotal, depositPercent } = args;

    // T-3-amount : calcul exact en centimes via decimal.js (jamais float).
    const depositAmount = new Decimal(ttcTotal).mul(depositPercent).div(100).toFixed(2);
    const amountCents = toCents(depositAmount);

    try {
      // Appel réseau Stripe HORS $transaction (PAY-01 resilience / T-3-resilience).
      const pi = await this.stripe.paymentIntents.create({
        amount: amountCents,
        currency: "eur",
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        metadata: { projectId, orgId },
      });

      const paymentToken = generatePaymentToken();
      const paymentTokenHash = hashPaymentToken(paymentToken);

      const db = await getBasePrisma();
      const payment = await db.payment.create({
        data: {
          orgId,
          projectId,
          kind: "DEPOSIT",
          status: "PENDING",
          amountCents,
          currency: "EUR",
          stripePaymentIntentId: pi.id,
          paymentTokenHash,
        } as never,
      });

      // T-3-card : client_secret JAMAIS loggé ni retourné ici.
      return { paymentId: (payment as unknown as { id: string }).id, paymentToken };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`createDeposit: Stripe error for project ${projectId} — ${message}`);
      return { depositPending: true };
    }
  }

  /**
   * Crée un PaymentIntent Stripe pour le solde (après acompte PAID) et persiste le Payment row.
   *
   * PAY-05 : appelé APRÈS le commit de la $transaction webhook (appel Stripe réseau hors tx —
   * Pitfall 4 RESEARCH.md). Génère un token de paiement public pour la page de paiement du solde.
   * T-3-card : client_secret jamais loggé.
   */
  async createBalance(args: CreateBalanceArgs): Promise<CreateBalanceResult> {
    const { orgId, projectId, balanceCents } = args;

    // Appel Stripe réseau HORS $transaction (Pitfall 4 — race condition DEPOSIT+BALANCE).
    const pi = await this.stripe.paymentIntents.create({
      amount: balanceCents,
      currency: "eur",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
      metadata: { projectId, orgId },
    });

    const paymentToken = generatePaymentToken();
    const paymentTokenHash = hashPaymentToken(paymentToken);

    const prisma = await getBasePrisma();
    const payment = await prisma.payment.create({
      data: {
        orgId,
        projectId,
        kind: "BALANCE",
        status: "PENDING",
        amountCents: balanceCents,
        currency: "EUR",
        stripePaymentIntentId: pi.id,
        paymentTokenHash,
      } as never,
    });

    return { paymentId: (payment as unknown as { id: string }).id, paymentToken };
  }

  /**
   * Crée (à la demande) un PaymentIntent Stripe pour le paiement d'une facture ÉMISE et persiste le
   * Payment row lié via invoiceId (INV-08, CONTEXT Q2 — pay-link on-demand, jamais à l'émission).
   *
   * D-20 : l'id du Payment est pré-généré pour dériver un token public STABLE (HMAC) — le même lien
   * est re-calculable à chaque appel, seul son hash est persisté.
   * Concurrence (D-20) : l'appelant l'exécute sous verrou de ligne Invoice et fournit `writer` (client de
   * sa transaction) pour que la ligne Payment soit créée dans la même transaction. La clé d'idempotence
   * Stripe porte le numéro de tentative : une clé fixe renverrait pendant 24 h un PaymentIntent annulé.
   * metadata.invoiceId/orgId = cross-check uniquement — l'autorité reste Payment.stripePaymentIntentId
   * (T-3-iso). client_secret JAMAIS loggé (T-3-card). projectId nullable : facture free-line sans projet.
   */
  async createInvoicePayLink(
    args: CreateInvoicePayLinkArgs,
    writer?: PaymentWriter,
  ): Promise<CreateInvoicePayLinkResult> {
    const { orgId, invoiceId, projectId, amountCents, tokenSecret, attempt, tokenKid, now } = args;
    const tokenExpiresAt = new Date(now.getTime() + PAYMENT_LINK_TTL_DAYS * MS_PER_DAY);

    const pi = await this.stripe.paymentIntents.create(
      {
        amount: amountCents,
        currency: "eur",
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        metadata: { invoiceId, orgId, ...(projectId ? { projectId } : {}) },
      },
      { idempotencyKey: `invoice-pay:${invoiceId}:${attempt}` },
    );
    if (!pi.client_secret) {
      throw new Error("Stripe PaymentIntent client_secret is null");
    }

    const id = randomUUID();
    const paymentToken = derivePaymentToken(tokenSecret, id);
    const paymentTokenHash = hashPaymentToken(paymentToken);

    const target = writer ?? (await getBasePrisma());
    await target.payment.create({
      data: {
        id,
        orgId,
        projectId,
        invoiceId,
        // WR-03 : règlement de facture, distinct du solde de projet (BALANCE) créé après un acompte.
        kind: "INVOICE",
        status: "PENDING",
        amountCents,
        currency: "EUR",
        stripePaymentIntentId: pi.id,
        paymentTokenHash,
        tokenKid,
        tokenExpiresAt,
      } as never,
    });

    // T-3-card : client_secret et token JAMAIS loggés.
    return { paymentId: id, clientSecret: pi.client_secret, paymentToken, tokenExpiresAt };
  }

  /**
   * Lookup public par payment token (SHA-256 hash → Payment.paymentTokenHash @unique).
   * Renvoie les données nécessaires à la page de paiement publique (client_secret + meta).
   * Token inconnu → null (anti-énumération, T-3-enum — le controller retourne 404 indifférencié).
   *
   * Phase 6 : pour un Payment lié à une facture, la facture est lue (orgId = payment.orgId, T-3-iso) :
   * absente / avoir / statut hors ISSUED-PAID / annulée par un avoir -> null (404, D-17) ; déjà payée
   * -> alreadyPaid:true sans clientSecret ni appel Stripe (D-11).
   *
   * T-3-card : client_secret re-fetchés depuis Stripe (paymentIntents.retrieve) — jamais persisté.
   * T-3-card : client_secret JAMAIS loggé.
   */
  async getPublicPaymentByToken(
    token: string,
  ): Promise<PublicPaymentView | ExpiredPaymentView | null> {
    const tokenHash = hashPaymentToken(token);

    // Kysely read — lookup O(1) par index unique (T-3-enum : findUnique, pas scan).
    const kysely = await getDb();
    const payment = await kysely
      .selectFrom("Payment")
      .where("paymentTokenHash", "=", tokenHash)
      .selectAll()
      .executeTakeFirst();

    if (!payment) return null;

    // Lookup org name pour affichage sur la page de paiement publique.
    const orgRow = await kysely
      .selectFrom("organization")
      .where("id", "=", payment.orgId)
      .select("name")
      .executeTakeFirst();

    const orgName = orgRow?.name ?? "";

    let invoiceView: PublicPaymentView["invoice"] = null;
    let invoicePaid = false;
    if (payment.invoiceId) {
      // Lecture SQL de la table Invoice (autorisée FOUND-05 : aucun import @kessel/invoicing).
      const invoice = await kysely
        .selectFrom("Invoice")
        .where("id", "=", payment.invoiceId)
        .where("orgId", "=", payment.orgId)
        .select(["status", "docType", "invoiceNumber", "dueDate"])
        .executeTakeFirst();
      if (!invoice) return null;
      if (invoice.docType === "CREDIT_NOTE") return null;
      if (invoice.status !== "ISSUED" && invoice.status !== "PAID") return null;

      // D-17 / P5 : une facture annulée par un avoir n'est plus payable.
      const creditNote = await kysely
        .selectFrom("Invoice")
        .where("correctedInvoiceId", "=", payment.invoiceId)
        .where("orgId", "=", payment.orgId)
        .select("id")
        .executeTakeFirst();
      if (creditNote) return null;

      invoicePaid = invoice.status === "PAID";
      invoiceView = {
        number: invoice.invoiceNumber ?? "",
        dueDate: invoice.dueDate ? new Date(invoice.dueDate).toISOString() : null,
      };
    }

    const base = {
      kind: payment.kind,
      amountCents: payment.amountCents,
      currency: payment.currency,
      orgName,
      invoice: invoiceView,
    };

    // D-11 : facture déjà payée -> pas de clientSecret, pas d'appel Stripe (flux acompte inchangé).
    if (payment.invoiceId && (payment.status === "PAID" || invoicePaid)) {
      return { ...base, clientSecret: null, alreadyPaid: true };
    }

    // D-03 : lien de facture révoqué ou expiré (et non payé : PAID prime, test ci-dessus) -> vue minimale,
    // contrôle AVANT tout appel Stripe (aucun clientSecret) et sans aucune donnée de facture.
    // FAILED n'est jamais le marqueur de révocation : seul tokenRevokedAt l'est.
    if (
      payment.invoiceId &&
      (payment.tokenRevokedAt != null ||
        (payment.tokenExpiresAt != null && new Date(payment.tokenExpiresAt).getTime() <= Date.now()))
    ) {
      return { expired: true, orgId: payment.orgId, orgName };
    }

    // Re-fetch client_secret depuis Stripe (T-3-card : jamais persisté en DB).
    // WR-10 : un PaymentIntent succeeded/canceled n'a plus de formulaire à présenter -> pas de secret.
    const pi = await this.stripe.paymentIntents.retrieve(payment.stripePaymentIntentId);
    if (!pi.client_secret || !isPayablePaymentIntent(pi)) return null;

    // T-3-card : client_secret JAMAIS loggé (pas de this.logger.debug/log ici).
    return { ...base, clientSecret: pi.client_secret, alreadyPaid: false };
  }

  /**
   * Traite un événement Stripe webhook (déjà vérifié HMAC par le controller).
   *
   * Idempotence (T-3-replay) : ProcessedStripeEvent.eventId @unique — rejouer le même event.id = no-op.
   * Résolution org (T-3-iso) : UNIQUEMENT via Payment.stripePaymentIntentId — JAMAIS metadata.orgId.
   * Forward-only (T-3-replay) : si status déjà PAID → aucune écriture ; FAILED n'est jamais figé face à un succès.
   * Événements traités : payment_intent.succeeded → PAID ; payment_intent.payment_failed → FAILED.
   * PAY-05 : si DEPOSIT → PAID, crée le BALANCE PaymentIntent APRÈS le commit de la $transaction.
   */
  async handleWebhookEvent(event: unknown): Promise<PaymentWebhookResult | void> {
    const ev = event as { id: string; type: string; created?: unknown; data: { object: unknown } };

    // Idempotence : si cet eventId a déjà été traité → no-op (T-3-replay).
    const prisma = await getBasePrisma();
    const existing = await prisma.processedStripeEvent.findUnique({
      where: { eventId: ev.id },
    });
    if (existing) return;

    // Ne traiter que les deux types connus.
    if (
      ev.type !== "payment_intent.succeeded" &&
      ev.type !== "payment_intent.payment_failed"
    ) {
      return;
    }

    const pi = ev.data.object as { id: string; metadata?: Record<string, string> };

    // T-3-iso : résolution org UNIQUEMENT via table Payment (JAMAIS metadata.orgId).
    const kysely = await getDb();
    const payment = await kysely
      .selectFrom("Payment")
      .where("stripePaymentIntentId", "=", pi.id)
      .selectAll()
      .executeTakeFirst();

    // PI inconnu de Kessel (pas dans notre DB) → ignorer silencieusement.
    if (!payment) return;

    // Forward-only : PAID est terminal (T-3-replay). FAILED ne bloque que les événements d'échec : un
    // décline suivi d'un retry réussi sur le même PaymentIntent doit être enregistré (CR-01).
    if (payment.status === "PAID") return;
    if (payment.status === "FAILED" && ev.type !== "payment_intent.succeeded") return;

    const newStatus = ev.type === "payment_intent.succeeded" ? "PAID" : "FAILED";

    // C-05 : date d'encaissement = event.created (reste juste après une panne d'endpoint, contrairement à
    // l'heure de réception), repli sur l'heure courante si absente. Écrite dans la transaction du passage PAID.
    const paidAt =
      newStatus === "PAID"
        ? typeof ev.created === "number" && Number.isFinite(ev.created)
          ? new Date(ev.created * 1000)
          : new Date()
        : undefined;

    // Write dans $transaction : payment.update + processedStripeEvent.create (atomique).
    await prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: paidAt ? { status: newStatus, paidAt } : { status: newStatus },
      });
      await tx.processedStripeEvent.create({
        data: { eventId: ev.id, type: ev.type },
      });
    });

    // PAY-05 : si DEPOSIT PAID → créer le BALANCE PaymentIntent APRÈS commit de la $transaction.
    // Appel Stripe réseau hors $transaction (Pitfall 4 RESEARCH.md — évite verrous + race condition).
    if (newStatus === "PAID" && payment.kind === "DEPOSIT" && payment.projectId) {
      try {
        // Lire le budgetSnapshot du projet pour calculer le solde.
        const project = await kysely
          .selectFrom("Project")
          .where("id", "=", payment.projectId)
          .select("budgetSnapshot")
          .executeTakeFirst();

        // Base du solde = TTC figé à la signature, cohérent avec l'acompte TTC (WR-01). Snapshot signé avant
        // ce changement (pas de ttcTotal) : repli sur total, base HT de l'époque où l'acompte l'était aussi.
        // Strings EUR (decimal toFixed(2)) converties en centimes (T-3-amount).
        const snapshot = project?.budgetSnapshot as { total?: string; ttcTotal?: string } | null | undefined;
        const baseTotal = snapshot?.ttcTotal ?? snapshot?.total;
        const totalCents = baseTotal ? toCents(baseTotal) : 0;
        const balanceCents = totalCents - payment.amountCents;

        if (balanceCents > 0) {
          await this.createBalance({
            orgId: payment.orgId,
            projectId: payment.projectId,
            balanceCents,
          });
        }
      } catch (err: unknown) {
        // Résilience : échec Stripe sur createBalance ne doit pas invalider le PAID du DEPOSIT.
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`handleWebhookEvent: createBalance failed for project ${payment.projectId} — ${message}`);
      }
    }

    // API-04 (FOUND-05) : retourner le payload payment.received quand newStatus === PAID.
    // Le controller (StripeWebhookController dans apps/api) émet l'event — JAMAIS depuis ce service.
    if (newStatus === "PAID") {
      return {
        event: "payment.received",
        payload: {
          paymentId: payment.id,
          orgId: payment.orgId,
          kind: payment.kind,
          amountCents: payment.amountCents,
          currency: payment.currency,
          projectId: payment.projectId ?? undefined,
          invoiceId: payment.invoiceId ?? undefined,
        },
      };
    }
  }
}
