import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import Decimal from "decimal.js";
import { basePrisma, type Prisma } from "@kessel/db";
import {
  INVOICE_ERROR_CODE,
  InvoiceDocType,
  InvoiceStatus,
  computeVatTotals,
  depositLabelLocale,
  effectiveRoutingOverride,
  parisToday,
  parisYear,
  refreshStalePrefilledDueDate,
  type DeliveryAddress,
  type DepositRef,
  type DepositEmailStatus,
  type DepositSnapshot,
  type InvoiceDto,
  type InvoiceLineDto,
  type InvoiceSource,
  type OperationCategory,
  type PdfLegalLocale,
  type PriorInvoiceRef,
  type VatTotals,
} from "@kessel/shared";
import {
  findUndeductedDeposits,
  listAvailableDeposits,
  normalizeDepositRefs,
  type OrgTransaction,
} from "./deposit-availability";
import { INVOICE_ISSUED_HOOK, type InvoiceIssuedHook } from "./invoice-issued-hook";
import {
  allocateNextNumber,
  formatInvoiceNumber,
  type InvoiceSeriesCode,
} from "./invoice-numbering";

// InvoiceIssueService — L'ÉMISSION (DRAFT -> ISSUED), le moment légal de la facturation (INV-05/06/09).
//
// INVARIANT CENTRAL : la transition alloue le numéro FA gapless (allocateNextNumber, SELECT FOR UPDATE),
// calcule la TVA UNE SEULE FOIS via computeVatTotals (réutilisé VERBATIM — arrondi par groupe audité),
// gèle l'identité vendeur/acheteur en snapshot JSONB, persiste les totaux Decimal, et flip le statut —
// le TOUT dans UNE basePrisma.$transaction. Rollback -> le numéro est relâché (N+1, jamais N+2 : le
// verrou de ligne du compteur vit dans CETTE transaction).
//
// POURQUOI basePrisma (non scopé) et non forOrg : allocateNextNumber s'appuie sur du raw SQL
// ($queryRaw/$executeRaw) que forOrg NE scope PAS (Pitfall 2). La sécurité cross-org est donc assurée
// EXPLICITEMENT : la facture est lue avec { id, orgId } et le WHERE raw du compteur inclut orgId.
//
// MONNAIE (Pitfall répété v1.1) : toute l'arithmétique passe par decimal.js. Le SEUL Number() autorisé
// porte sur vatRate (un TAUX, ex. 0.20 — jamais un montant), consommé par computeVatTotals.

// Identité vendeur figée à l'émission (source : Organization). Immuable ensuite (T-02-17).
export interface OrgIdentity {
  name: string;
  vatNumber: string | null;
  country: string;
  vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM";
  // Identité légale EN16931 : SIRET (BT-29, le SIREN BT-30 est dérivé au mapper), adresse postale
  // BT-35..40 — null si non renseignée.
  siret: string | null;
  // Option TVA sur les débits (valeur EFFECTIVE à l'émission, D-04) et adresse de routage BT-34.
  vatOnDebits: boolean;
  routingAddress: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string;
  // Langue de l'organisation (colonne `defaultLocale`), lue à l'émission pour figer `locale` dans le snapshot.
  // Absente d'un snapshot déjà émis : la langue figée y est `locale`, pas ce champ.
  defaultLocale?: string | null;
}

// Identité acheteur figée à l'émission (source : ClientOrg). Null si la facture n'a pas de client.
export interface ClientIdentity {
  name: string;
  siren: string | null;
  // Entité publique (D-08) et surcharge de routage BT-49, figées à l'émission.
  isPublicEntity: boolean;
  routingAddress: string | null;
  // Pays (BR-11, défaut FR) + adresse postale acheteur (BT-50..55).
  country: string;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  // Code service Chorus Pro, figé à l'émission (D-15).
  serviceCode: string | null;
}

// Ligne brute (Decimal = objet .toString()) — sous-ensemble nécessaire au calcul de TVA.
export type IssueLineRow = {
  id: string;
  sourceType: InvoiceSource;
  timeEntryId: string | null;
  description: string;
  quantity: { toString(): string };
  unitPrice: { toString(): string };
  vatRate: { toString(): string };
  position: number;
  // v1.3 P3 : reprise d'un acompte (facture d'acompte émise, ou paiement v1.1 sans facture).
  depositInvoiceId?: string | null;
  depositPaymentId?: string | null;
};

// Facture brute (avec ses lignes) renvoyée par Prisma.
export type IssueInvoiceRow = {
  id: string;
  orgId: string;
  projectId: string | null;
  clientOrgId: string | null;
  docType: string;
  series: string;
  status: string;
  invoiceNumber: string | null;
  issuedAt: Date | null;
  dueDate: Date | null;
  correctedInvoiceId: string | null;
  vatSnapshot: unknown;
  sellerSnapshot: unknown;
  buyerSnapshot: unknown;
  htTotal: { toString(): string } | null;
  vatTotal: { toString(): string } | null;
  ttcTotal: { toString(): string } | null;
  currency: string;
  facturxStatus: string | null;
  facturxError: string | null; // raison du dernier échec Factur-X, null si DONE (D-GAP-03)
  paidAt: Date | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  depositPaymentId: string | null;
  depositSnapshot: unknown;
  // Sélection d'acomptes d'un brouillon de solde (v1.3 P3), lue par la garde CR-01.
  depositSelection?: unknown;
  priorInvoiceRefs: unknown;
  depositEmailStatus: string | null;
  depositEmailAt: Date | null;
  operationCategory: string | null;
  deliveryAddress: unknown;
  commitmentNumber?: string | null;
  createdAt: Date;
  updatedAt: Date;
  lines: IssueLineRow[];
};

// D-11 : une facture dont les reprises d'acompte couvrent tout le TTC est quittée à l'émission. La ligne négative
// distingue ce cas d'une facture à 0 € sans déduction, qui garde son comportement (ISSUED).
export function isFullyCoveredByDeductions(
  lines: { quantity: { toString(): string } | string }[],
  ttcTotal: { toString(): string } | string,
): boolean {
  return (
    new Decimal(ttcTotal.toString()).isZero() &&
    lines.some((l) => new Decimal(l.quantity.toString()).isNegative())
  );
}

// Données d'émission à écrire sur la facture (status/numéro/snapshots/totaux). Purement calculées :
// aucune I/O — le numéro alloué (next) est fourni par l'appelant DANS sa transaction.
// frozenVat : totaux DÉJÀ figés, repris tels quels (avoir = négation exacte de l'original). Absent ->
// TVA recalculée via computeVatTotals (émission d'un DRAFT).
// frozenVatOnDebits : option débits figée de l'original (avoir, D-06) ; absente -> valeur effective de l'org.
// settlement : encaissement déjà reçu (facture d'acompte) — la facture naît PAID avec paidAt = date d'encaissement.
export function buildIssuanceData(params: {
  lines: IssueLineRow[];
  org: OrgIdentity;
  client: ClientIdentity | null;
  series: InvoiceSeriesCode;
  year: number;
  next: number;
  frozenVat?: VatTotals;
  frozenVatOnDebits?: boolean;
  settlement?: { paidAt: Date };
}): {
  status: string;
  paidAt?: Date;
  invoiceNumber: string;
  issuedAt: Date;
  vatSnapshot: VatTotals;
  sellerSnapshot: Omit<OrgIdentity, "defaultLocale"> & { locale: PdfLegalLocale };
  buyerSnapshot: ClientIdentity | undefined;
  htTotal: string;
  vatTotal: string;
  ttcTotal: string;
} {
  const { lines, org, client, series, year, next, frozenVat, frozenVatOnDebits, settlement } = params;

  // TVA calculée UNE SEULE FOIS (computeVatTotals verbatim), sauf snapshot figé fourni (avoir).
  // Number(vatRate) = un TAUX, pas un montant.
  const vatSnapshot =
    frozenVat ??
    computeVatTotals(
      lines.map((l) => ({
        unitPrice: l.unitPrice.toString(),
        quantity: l.quantity.toString(),
        vatRate: Number(l.vatRate.toString()),
      })),
      org.vatRegime,
    );

  // Total TVA = somme des montants par groupe (decimal.js, jamais Number sur un montant).
  const vatTotal = vatSnapshot.tva
    .reduce((acc, t) => acc.plus(new Decimal(t.amount)), new Decimal(0))
    .toFixed(2);

  return {
    status: settlement ? InvoiceStatus.PAID : InvoiceStatus.ISSUED,
    ...(settlement ? { paidAt: settlement.paidAt } : {}),
    invoiceNumber: formatInvoiceNumber(series, year, next),
    issuedAt: new Date(),
    vatSnapshot,
    sellerSnapshot: {
      name: org.name,
      vatNumber: org.vatNumber,
      country: org.country,
      vatRegime: org.vatRegime,
      siret: org.siret ?? null,
      // Valeur effective : l'option n'a de sens qu'en régime NORMAL (D-09), jamais relue après l'émission.
      vatOnDebits: frozenVatOnDebits ?? (org.vatRegime === "NORMAL" && org.vatOnDebits === true),
      // G-07-15 : une surcharge périmée n'est pas figée, le CII porte alors le SIREN nu (D-10) et le validateur
      // Factur-X ne refuse jamais le document. Pour une facture classique, la garde d'émission (R6) l'a déjà refusée.
      routingAddress: effectiveRoutingOverride(org.routingAddress, org.siret),
      legalStreet: org.legalStreet ?? null,
      legalPostalCode: org.legalPostalCode ?? null,
      legalCity: org.legalCity ?? null,
      legalCountry: org.legalCountry ?? "FR",
      // Langue du document, figée à l'émission (I18N-01, D-23) : fr ou en, jamais relue sur l'organisation ensuite.
      locale: depositLabelLocale(org.defaultLocale),
    },
    buyerSnapshot: client
      ? {
          name: client.name,
          siren: client.siren,
          isPublicEntity: client.isPublicEntity === true,
          routingAddress: effectiveRoutingOverride(client.routingAddress, client.siren),
          country: client.country ?? "FR",
          street: client.street ?? null,
          postalCode: client.postalCode ?? null,
          city: client.city ?? null,
          // D-15 : code service figé à l'émission, une édition ultérieure du client ne change pas la facture.
          // Le code reste stocké sur la fiche si le client n'est plus public (D-15), mais il ne se fige que pour
          // un acheteur public : sinon il serait imprimé et transmis sans que l'owner puisse le voir ni l'effacer.
          serviceCode: client.isPublicEntity === true ? (client.serviceCode ?? null) : null,
        }
      : undefined,
    htTotal: vatSnapshot.ht,
    vatTotal,
    ttcTotal: vatSnapshot.ttc,
  };
}

// Map facture brute -> DTO au boundary : Decimal -> string (toString brut, cohérent avec le reste du
// codebase — [01-02]), dates -> ISO, overdue DÉRIVÉ (ISSUED + dueDate < now, jamais stocké).
export function toInvoiceDto(inv: IssueInvoiceRow): InvoiceDto {
  const overdue =
    inv.status === InvoiceStatus.ISSUED &&
    inv.dueDate != null &&
    inv.dueDate.getTime() < Date.now();

  const lineDto = (l: IssueLineRow): InvoiceLineDto => ({
    id: l.id,
    sourceType: l.sourceType,
    timeEntryId: l.timeEntryId ?? null,
    description: l.description,
    quantity: l.quantity.toString(),
    unitPrice: l.unitPrice.toString(),
    vatRate: l.vatRate.toString(),
    position: l.position,
  });

  return {
    id: inv.id,
    orgId: inv.orgId,
    projectId: inv.projectId ?? null,
    clientOrgId: inv.clientOrgId ?? null,
    docType: inv.docType as InvoiceDto["docType"],
    series: inv.series as InvoiceDto["series"],
    status: inv.status as InvoiceDto["status"],
    invoiceNumber: inv.invoiceNumber ?? null,
    issuedAt: inv.issuedAt != null ? inv.issuedAt.toISOString() : null,
    dueDate: inv.dueDate != null ? inv.dueDate.toISOString() : null,
    correctedInvoiceId: inv.correctedInvoiceId ?? null,
    vatSnapshot: (inv.vatSnapshot as VatTotals | null) ?? null,
    sellerSnapshot: inv.sellerSnapshot ?? null,
    buyerSnapshot: inv.buyerSnapshot ?? null,
    htTotal: inv.htTotal != null ? inv.htTotal.toString() : null,
    vatTotal: inv.vatTotal != null ? inv.vatTotal.toString() : null,
    ttcTotal: inv.ttcTotal != null ? inv.ttcTotal.toString() : null,
    currency: inv.currency,
    facturxStatus: inv.facturxStatus ?? null,
    facturxError: inv.facturxError ?? null,
    paidAt: inv.paidAt != null ? inv.paidAt.toISOString() : null,
    lastReminderAt: inv.lastReminderAt != null ? inv.lastReminderAt.toISOString() : null,
    reminderCount: inv.reminderCount,
    depositPaymentId: inv.depositPaymentId ?? null,
    depositSnapshot: (inv.depositSnapshot as DepositSnapshot | null) ?? null,
    priorInvoiceRefs: (inv.priorInvoiceRefs as PriorInvoiceRef[] | null) ?? [],
    depositEmailStatus: (inv.depositEmailStatus as DepositEmailStatus | null) ?? null,
    depositEmailAt: inv.depositEmailAt != null ? inv.depositEmailAt.toISOString() : null,
    operationCategory: (inv.operationCategory as OperationCategory | null) ?? null,
    deliveryAddress: (inv.deliveryAddress as DeliveryAddress | null) ?? null,
    commitmentNumber: inv.commitmentNumber ?? null,
    overdue,
    lines: [...inv.lines].sort((a, b) => a.position - b.position).map(lineDto),
    createdAt: inv.createdAt.toISOString(),
    updatedAt: inv.updatedAt.toISOString(),
  };
}

@Injectable()
export class InvoiceIssueService {
  // Couture e-invoicing (D-07) : facultative, les specs et usages qui construisent le service sans argument restent valides.
  constructor(@Optional() @Inject(INVOICE_ISSUED_HOOK) private readonly issuedHook?: InvoiceIssuedHook) {}

  // INV-05/06 — émet une facture DRAFT : alloue le numéro FA, gèle TVA + identités, persiste les totaux,
  // flip ISSUED. UNE basePrisma.$transaction (rollback-safe). Cross-org : { id, orgId } explicite (404).
  async issueInvoice(orgId: string, id: string, now: Date = new Date()): Promise<InvoiceDto> {
    return basePrisma.$transaction((tx) => this.issueWithinTx(tx, { orgId, id, now }));
  }

  // Corps de l'émission, exécuté dans la transaction de l'appelant. Point UNIQUE du calcul de l'année
  // légale (Europe/Paris, PROD-07). Appelée aussi par la facturation récurrente (phase 5) dans sa
  // propre transaction.
  async issueWithinTx(
    tx: Prisma.TransactionClient,
    args: { orgId: string; id: string; now: Date },
  ): Promise<InvoiceDto> {
    const { orgId, id, now } = args;
    // Verrou de ligne sur la facture : deux émissions concurrentes du même brouillon consommeraient deux
    // numéros (la seconde relirait DRAFT avant le commit de la première). orgId explicite (Pitfall 2).
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${id} AND "orgId" = ${orgId} FOR UPDATE`;
    // Fetch scopé EXPLICITEMENT par { id, orgId } (forOrg ne scope pas la tx raw — Pitfall 2, T-02-19).
    const inv = (await tx.invoice.findFirst({
      where: { id, orgId },
      include: { lines: true },
    })) as unknown as IssueInvoiceRow | null;
    if (!inv) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "domain.invoicing.not_found",
      });
    }
    // Immuabilité (T-02-18) : seule une facture DRAFT est émissible. Déjà ISSUED/PAID -> 403.
    if (inv.status !== InvoiceStatus.DRAFT) {
      throw new ForbiddenException({
        message: "Facture déjà émise (immuable).",
        i18nKey: "domain.issue.already_issued",
      });
    }

    // 03 IN-06 : verrou consultatif par projet, tenu jusqu'à la fin de la transaction, AVANT les lectures D-22 et CR-01.
    // L'acompte automatique (webhook) et le solde passent tous deux par ici : un acompte validé pendant qu'un solde
    // s'émet est soit vu par les gardes ci-dessous, soit émis après le solde, jamais entre la lecture et le commit.
    // La clé est un paramètre lié, jamais du SQL concaténé. Facture sans projet ou avoir : rien à garder.
    if (inv.docType === InvoiceDocType.INVOICE && inv.projectId != null) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`deposit-guard:${inv.projectId}`}))`;
    }

    const org = (await tx.organization.findUnique({
      where: { id: orgId },
    })) as unknown as OrgIdentity | null;
    if (!org) {
      throw new NotFoundException({
        message: "Organisation introuvable.",
        i18nKey: "domain.invoicing.organization_not_found",
      });
    }

    const client = inv.clientOrgId
      ? ((await tx.clientOrg.findFirst({
          where: { id: inv.clientOrgId, orgId },
        })) as unknown as ClientIdentity | null)
      : null;

    // D-22 : tant qu'un acompte du projet est en brouillon, aucune facture du projet ne s'émet : sinon l'acompte,
    // numéroté après elle, ne pourrait plus être repris. Refus AVANT le numéro (T-3-16).
    if (inv.docType === InvoiceDocType.INVOICE && inv.depositPaymentId == null && inv.projectId != null) {
      const pending = await tx.invoice.findFirst({
        where: {
          orgId,
          projectId: inv.projectId,
          status: InvoiceStatus.DRAFT,
          depositPaymentId: { not: null },
        },
        select: { id: true },
      });
      if (pending) {
        throw new ConflictException({
          message: "Un acompte du projet est encore en brouillon.",
          i18nKey: "domain.issue.deposit_draft_pending",
          code: INVOICE_ERROR_CODE.DEPOSIT_DRAFT_PENDING,
          depositInvoiceId: pending.id,
        });
      }
    }

    // CR-01 : un solde ne s'émet pas en laissant de côté un acompte disponible du projet : le client paierait deux
    // fois et la facture numérotée est immuable (D-07). Refus AVANT le numéro ; jamais de reprise ajoutée ici, l'owner
    // doit voir le nouveau montant. Même condition que D-22 ; la garde ne vise que le solde (BUDGET positif, D-09).
    if (inv.docType === InvoiceDocType.INVOICE && inv.depositPaymentId == null && inv.projectId != null) {
      // tx non scopée par forOrg : orgId est explicite dans chaque where de findUndeductedDeposits (T-3-44).
      const undeducted = await findUndeductedDeposits(tx as unknown as OrgTransaction, orgId, {
        id: inv.id,
        projectId: inv.projectId,
        depositSelection: inv.depositSelection,
        lines: inv.lines,
      });
      if (undeducted.length > 0) {
        // WR-05 : le corps ne renvoie que des références que le PATCH acceptera. Un acompte cité par ce brouillon
        // reste proposable grâce à l'exclusion de ses propres reprises ; orgId explicite (T-3-44).
        const proposable = new Set(
          (
            await listAvailableDeposits(tx as unknown as OrgTransaction, orgId, inv.projectId, {
              excludeInvoiceId: inv.id,
            })
          ).map(({ ref }) => `${ref.kind}:${ref.id}`),
        );
        const depositRefs = this.completeDepositRefs(
          inv,
          undeducted.map(({ dto }) => dto.ref),
        ).filter((ref) => proposable.has(`${ref.kind}:${ref.id}`));
        throw new ConflictException({
          message: "Un acompte du projet n'est pas déduit de ce solde.",
          i18nKey: "domain.issue.deposit_available_unselected",
          code: INVOICE_ERROR_CODE.DEPOSIT_AVAILABLE_UNSELECTED,
          undeducted: undeducted.map(({ dto }) => ({
            ref: dto.ref,
            invoiceNumber: dto.invoiceNumber,
            collectedAt: dto.collectedAt,
          })),
          depositRefs,
        });
      }
    }

    // Numéro alloué UNIQUEMENT ici, DANS la tx (rollback -> relâché). Année = année Paris de `now`.
    const year = parisYear(now);
    const series = inv.series as InvoiceSeriesCode;
    const next = await allocateNextNumber(tx, orgId, year, series);

    // Facture d'acompte : déjà encaissée, elle naît PAID à la date d'encaissement figée et attend son email.
    const deposit =
      inv.depositPaymentId != null ? (inv.depositSnapshot as DepositSnapshot | null) : null;
    const settlement = deposit ? { paidAt: new Date(deposit.collectedAt) } : undefined;

    const built = buildIssuanceData({ lines: inv.lines, org, client, series, year, next, settlement });
    // D-11 : reprises couvrant tout le TTC -> la facture naît PAID, paidAt = émission (jamais en retard).
    const coveredByDeductions =
      inv.depositPaymentId == null && isFullyCoveredByDeductions(inv.lines, built.ttcTotal);
    const issued = coveredByDeductions
      ? { ...built, status: InvoiceStatus.PAID, paidAt: now }
      : built;
    // WR-01 : un préremplissage D-16 resté intact et périmé suit le jour d'émission, sinon la facture naît en retard.
    const refreshedDueDate = settlement ? null : refreshStalePrefilledDueDate(inv.createdAt, inv.dueDate, now);
    const data = refreshedDueDate ? { ...issued, dueDate: refreshedDueDate } : issued;
    // D-07 : références des acomptes figées une fois pour toutes, dans le même update.
    const priorInvoiceRefs = await this.collectPriorInvoiceRefs(tx, orgId, inv.lines);
    // 03 IN-03 : les colonnes d'acompte et d'engagement sont contrôlées par le compilateur (une clé mal écrite
    // échoue à tsc : l'objet est typé, chaque clé est affectée une à une). Le reste de l'émission
    // (buildIssuanceData) garde son typage propre ; l'ensemble est converti au seul site d'appel, car les contrats
    // de @kessel/shared sont des interfaces sans signature d'index et ne passent pas pour du JSON Prisma.
    const issuedColumns: Prisma.InvoiceUncheckedUpdateInput = {};
    // D-15 : un n° d'engagement saisi pour un client public puis laissé là après un changement de client
    // n'a pas de sens sur la facture d'un acheteur privé (BT-13, PDF) : il n'est pas figé.
    if (client?.isPublicEntity !== true && inv.commitmentNumber != null) {
      issuedColumns.commitmentNumber = null;
    }
    if (settlement) {
      issuedColumns.depositEmailStatus = "PENDING";
    }
    if (priorInvoiceRefs.length > 0) {
      issuedColumns.priorInvoiceRefs = priorInvoiceRefs as unknown as Prisma.InputJsonValue;
    }
    const updated = (await tx.invoice.update({
      where: { id },
      data: { ...data, ...issuedColumns } as unknown as Prisma.InvoiceUncheckedUpdateInput,
      include: { lines: true },
    })) as unknown as IssueInvoiceRow;

    const dto = toInvoiceDto(updated);
    // D-07 : la transmission naît dans CETTE transaction (une ligne d'outbox, aucun réseau). Une erreur annule l'émission.
    await this.issuedHook?.onIssued(tx, dto);
    return dto;
  }

  // Sélection complète à renvoyer pour corriger le brouillon : sélection actuelle, acomptes cités par une ligne,
  // acomptes manquants, dédoublonnés par kind:id.
  private completeDepositRefs(inv: IssueInvoiceRow, missing: DepositRef[]): DepositRef[] {
    const cited: DepositRef[] = inv.lines.flatMap((l): DepositRef[] =>
      l.depositInvoiceId
        ? [{ kind: "INVOICE", id: l.depositInvoiceId }]
        : l.depositPaymentId
          ? [{ kind: "PAYMENT", id: l.depositPaymentId }]
          : [],
    );
    const all = [...(normalizeDepositRefs(inv.depositSelection) ?? []), ...cited, ...missing];
    return [...new Map(all.map((ref) => [`${ref.kind}:${ref.id}`, ref])).values()];
  }

  // D-07 : une entrée par facture d'acompte NUMÉROTÉE citée par les lignes (dédoublonnée entre taux), triée par
  // date d'émission (jour Paris) puis numéro. Un acompte historique (depositPaymentId) n'a pas de facture : aucune entrée.
  // orgId explicite : lecture par la transaction non scopée (Pitfall 2, T-3-15).
  private async collectPriorInvoiceRefs(
    tx: Prisma.TransactionClient,
    orgId: string,
    lines: IssueLineRow[],
  ): Promise<PriorInvoiceRef[]> {
    const ids = [...new Set(lines.map((l) => l.depositInvoiceId).filter((v): v is string => v != null))];
    if (ids.length === 0) return [];
    const cited = await tx.invoice.findMany({
      where: { orgId, id: { in: ids }, invoiceNumber: { not: null }, issuedAt: { not: null } },
      select: { invoiceNumber: true, issuedAt: true },
    });
    return cited
      .map((c) => ({ number: c.invoiceNumber as string, issuedAt: parisToday(c.issuedAt as Date) }))
      .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt) || a.number.localeCompare(b.number));
  }
}
