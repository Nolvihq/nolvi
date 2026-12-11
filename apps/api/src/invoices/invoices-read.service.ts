import { Inject, Injectable } from "@nestjs/common";
import { db, forOrg } from "@nolvi/db";
import Decimal from "decimal.js";
import { sql } from "kysely";
import { toInvoiceDto, type IssueInvoiceRow } from "@nolvi/invoicing";
import { TransmissionReadService } from "../einvoicing/transmission-read.service";
import { TransmissionRulesService } from "../einvoicing/transmission-rules.service";
import { chooseRefundSource, type RefundSource } from "../refunds/refund-source";
import { isDueDateRequired } from "./draft-issuance-facts";
import {
  InvoiceDocType,
  InvoiceStatus,
  type BillableTimeListDto,
  type DepositEmailStatus,
  type DepositSnapshot,
  type InvoiceDetailDto,
  type InvoiceBankInfoDto,
  type InvoiceDto,
  type InvoiceListItemDto,
  type InvoicePaymentMethod,
  type RefundPlanDto,
  type RefundStatus,
  parisToday,
  toCents,
} from "@nolvi/shared";

// InvoicesReadService — read-model de facturation (INV-07/10, INVUI-01/03).
//
// FRONTIÈRE (FOUND-05) : vit dans apps/api (couche orchestration). `list` lit via Kysely `db` (WHERE
// orgId manuel — isolation cross-org, pattern TimeAggregateService). `getForOrg` réutilise forOrg
// (Prisma scopé) pour un fetch complet avec lignes + snapshots -> sert À LA FOIS la garde IDOR du PDF
// (T-02-20 : ownership vérifié AVANT tout getObject MinIO) et la source de rendu (toInvoiceDto verbatim).
//
// OVERDUE (INV-10) : dérivé en SQL (status = ISSUED AND dueDate < now) — jamais stocké. Une facture
// DRAFT ou sans échéance n'est jamais en retard (coalesce false).

// Pool de temps facturable : borne anti-DoS (T-6-19).
const BILLABLE_TIME_LIMIT = 1000;

// Crédits bancaires qui comptent comme « virement reçu, à valider » (BANK-05). Seule une proposition attend : un crédit
// devient CONFIRMED dans la transaction qui passe la facture à PAYÉE (irréversible), donc jamais sur une facture émise.
const PENDING_TRANSFER_STATUSES = ["SUGGESTED"] as const;

const CENTS_PER_UNIT = 100;
const AMOUNT_DECIMALS = 2;

type ListRow = {
  id: string;
  status: string;
  docType: string;
  series: string;
  invoiceNumber: string | null;
  issuedAt: Date | string | null;
  dueDate: Date | string | null;
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
  currency: string;
  overdue: boolean;
  lastReminderAt: Date | string | null;
  reminderCount: number;
  facturxStatus: string | null;
  facturxError: string | null;
  createdAt: Date | string;
  clientOrgId: string | null;
  clientName: string | null;
  projectId: string | null;
  projectTitle: string | null;
  correctedInvoiceId: string | null;
  hasCreditNote: boolean;
  hasBudgetLines: boolean;
  bankTransferPending: boolean;
  depositPaymentId: string | null;
  // Résumé de transmission PA (jointure gauche) : tous nuls si la facture n'a pas de transmission.
  transmissionStatus: string | null;
  transmissionLifecycleCode: string | null;
  transmissionReasonCode: string | null;
  connectionStatus: string | null;
};

type BillableTimeRow = {
  id: string;
  date: string;
  durationMinutes: number;
  description: string | null;
  hourly_rate: string;
  amount_ht: string;
  user_name: string | null;
  task_title: string | null;
};

function toIso(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

// WR-01 / WR-02 : définition UNIQUE du retard côté serveur (liste et relance). ISSUED, échéance dont le jour
// calendaire Paris est strictement antérieur à aujourd'hui (Paris) — dueDate est stocké en UTC —, et non
// annulée par un avoir. Miroir de isOverdue côté web (apps/web/src/entities/invoice/model.ts).
const overdueExpr = sql<boolean>`coalesce("Invoice"."status" = 'ISSUED'
  and ("Invoice"."dueDate" at time zone 'UTC' at time zone 'Europe/Paris')::date
    < (now() at time zone 'Europe/Paris')::date
  and not exists (select 1 from "Invoice" cn where cn."correctedInvoiceId" = "Invoice"."id" and cn."orgId" = "Invoice"."orgId"), false)`;

@Injectable()
export class InvoicesReadService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(TransmissionRulesService) private readonly transmissionRules: TransmissionRulesService) {}

  // INV-10 : la facture est-elle en retard maintenant (même règle que le filtre de liste) ? Org explicite.
  async isOverdue(orgId: string, id: string): Promise<boolean> {
    const row = await db
      .selectFrom("Invoice")
      .where("Invoice.id", "=", id)
      .where("Invoice.orgId", "=", orgId)
      .select(overdueExpr.as("overdue"))
      .executeTakeFirst();
    return row?.overdue === true;
  }

  // INV-07/10 : liste des factures de l'org active, plus récentes d'abord, avec overdue dérivé.
  // Filtre optionnel `overdueOnly` (relances INV-10) : ne renvoie que les ISSUED en retard.
  // Filtre optionnel `projectId` (section Factures du projet, D-14).
  // Jointures ClientOrg/Project avec égalité orgId obligatoire (T-6-16) : un clientOrgId étranger -> nom null.
  async list(
    orgId: string,
    opts?: { overdueOnly?: boolean; projectId?: string },
  ): Promise<InvoiceListItemDto[]> {
    const hasCreditNoteExpr = sql<boolean>`exists (select 1 from "Invoice" cn where cn."correctedInvoiceId" = "Invoice"."id" and cn."orgId" = "Invoice"."orgId")`;

    // D-09 : au moins une ligne BUDGET (InvoiceLine est scopée via son parent, déjà filtré par orgId).
    const hasBudgetLinesExpr = sql<boolean>`exists (select 1 from "InvoiceLine" il where il."invoiceId" = "Invoice"."id" and il."sourceType" = 'BUDGET')`;

    // v1.4 P5 : un crédit SUGGESTED de la même org pointe sur une facture encore émise.
    const bankTransferPendingExpr = sql<boolean>`("Invoice"."status" = 'ISSUED'
      and exists (select 1 from "BankTransaction" bt where bt."invoiceId" = "Invoice"."id" and bt."orgId" = "Invoice"."orgId" and bt."status" = 'SUGGESTED'))`;

    let query = db
      .selectFrom("Invoice")
      .leftJoin("ClientOrg", (j) =>
        j.onRef("ClientOrg.id", "=", "Invoice.clientOrgId").onRef("ClientOrg.orgId", "=", "Invoice.orgId"),
      )
      .leftJoin("Project", (j) =>
        j.onRef("Project.id", "=", "Invoice.projectId").onRef("Project.orgId", "=", "Invoice.orgId"),
      )
      // v1.3 P6 : résumé de transmission, jointures à égalité d'orgId (une transmission par facture, une connexion par org).
      .leftJoin("InvoiceTransmission", (j) =>
        j.onRef("InvoiceTransmission.invoiceId", "=", "Invoice.id").onRef("InvoiceTransmission.orgId", "=", "Invoice.orgId"),
      )
      .leftJoin("EInvoiceConnection", (j) => j.onRef("EInvoiceConnection.orgId", "=", "Invoice.orgId"))
      .where("Invoice.orgId", "=", orgId) // ISOLATION org (T-02-01) — WHERE orgId manuel (lecture Kysely)
      .select([
        "Invoice.id",
        "Invoice.status",
        "Invoice.docType",
        "Invoice.series",
        "Invoice.invoiceNumber",
        "Invoice.issuedAt",
        "Invoice.dueDate",
        "Invoice.htTotal",
        "Invoice.vatTotal",
        "Invoice.ttcTotal",
        "Invoice.currency",
        "Invoice.lastReminderAt",
        "Invoice.reminderCount",
        "Invoice.facturxStatus",
        "Invoice.facturxError",
        "Invoice.createdAt",
        "Invoice.clientOrgId",
        "ClientOrg.name as clientName",
        "Invoice.projectId",
        "Project.title as projectTitle",
        "Invoice.correctedInvoiceId",
        "Invoice.depositPaymentId",
        "InvoiceTransmission.status as transmissionStatus",
        "InvoiceTransmission.lifecycleCode as transmissionLifecycleCode",
        "InvoiceTransmission.reasonCode as transmissionReasonCode",
        "EInvoiceConnection.status as connectionStatus",
        hasCreditNoteExpr.as("hasCreditNote"),
        hasBudgetLinesExpr.as("hasBudgetLines"),
        bankTransferPendingExpr.as("bankTransferPending"),
        overdueExpr.as("overdue"),
      ])
      .orderBy("Invoice.createdAt", "desc");

    if (opts?.overdueOnly) {
      query = query.where(overdueExpr, "=", true);
    }
    if (opts?.projectId) {
      query = query.where("Invoice.projectId", "=", opts.projectId);
    }

    const rows = (await query.execute()) as unknown as ListRow[];
    return rows.map((r) => this.toItem(r));
  }

  // Fetch complet scopé org (IDOR-safe, T-02-20) : null si la facture n'appartient pas à l'org.
  // Réutilisé par la garde du endpoint PDF (ownership AVANT getObject) ET comme source de rendu.
  async getForOrg(orgId: string, id: string): Promise<InvoiceDto | null> {
    const row = (await forOrg(orgId).invoice.findFirst({
      where: { id },
      include: { lines: true },
    })) as unknown as IssueInvoiceRow | null;
    if (!row) return null;
    return toInvoiceDto(row);
  }

  // INVUI-01/03 : détail = DTO complet + libellés résolus + avoir lié. Chaque lecture annexe est scopée
  // orgId (T-6-15/16). null si la facture n'appartient pas à l'org (-> 404 côté contrôleur).
  async getDetail(orgId: string, id: string): Promise<InvoiceDetailDto | null> {
    const base = await this.getForOrg(orgId, id);
    if (!base) return null;

    const [client, project, original, creditNote, paid, citedBy, paidPayments, depositPayment, refund, statement, pendingCredit] = await Promise.all([
      base.clientOrgId
        ? db
            .selectFrom("ClientOrg")
            .select(["name", "country", "isPublicEntity"])
            .where("id", "=", base.clientOrgId)
            .where("orgId", "=", orgId)
            .executeTakeFirst()
        : undefined,
      base.projectId
        ? db
            .selectFrom("Project")
            .select("title")
            .where("id", "=", base.projectId)
            .where("orgId", "=", orgId)
            .executeTakeFirst()
        : undefined,
      base.correctedInvoiceId
        ? db
            .selectFrom("Invoice")
            .select("invoiceNumber")
            .where("id", "=", base.correctedInvoiceId)
            .where("orgId", "=", orgId)
            .executeTakeFirst()
        : undefined,
      db
        .selectFrom("Invoice")
        .select(["id", "invoiceNumber"])
        .where("correctedInvoiceId", "=", id)
        .where("orgId", "=", orgId)
        .orderBy("createdAt", "desc")
        .limit(1)
        .executeTakeFirst(),
      // D-13 : moyen du paiement manuel (NULL = Stripe, non payée ou historique).
      db
        .selectFrom("Invoice")
        .select("paymentMethod")
        .where("id", "=", id)
        .where("orgId", "=", orgId)
        .executeTakeFirst(),
      this.listCitedBy(orgId, id),
      // v1.4 P2 : règlements PAID de la facture, source du plan de remboursement (lecture seule, aucun appel Stripe).
      db
        .selectFrom("Payment")
        .select(["id", "amountCents", "paidAt", "status"])
        .where("invoiceId", "=", id)
        .where("orgId", "=", orgId)
        .where("status", "=", "PAID")
        .execute(),
      base.depositPaymentId
        ? db
            .selectFrom("Payment")
            .select(["id", "amountCents", "paidAt", "status"])
            .where("id", "=", base.depositPaymentId)
            .where("orgId", "=", orgId)
            .executeTakeFirst()
        : undefined,
      db
        .selectFrom("Refund")
        .select("status")
        .where("invoiceId", "=", id)
        .where("orgId", "=", orgId)
        .orderBy("createdAt", "desc")
        .limit(1)
        .executeTakeFirst(),
      // v1.4 P5 : fraîcheur des relevés de l'org = le compte le moins à jour (minimum, par compte, de la fin de période
      // la plus récente), pour qu'un compte à jour ne masque pas un compte en retard. Les relevés sans compte (CSV)
      // forment un seul groupe. Formaté en SQL : le pilote lit une colonne date en heure locale, un toISOString()
      // reculerait d'un jour sous un fuseau à l'est de UTC.
      db
        .selectFrom(
          db
            .selectFrom("BankStatementImport")
            .select(sql<Date>`max("periodTo")`.as("latest"))
            .where("orgId", "=", orgId)
            .groupBy("accountLabel")
            .as("per_account"),
        )
        .select(sql<string | null>`to_char(min("latest"), 'YYYY-MM-DD')`.as("statementUpTo"))
        .executeTakeFirst(),
      // Un crédit SUGGESTED de l'org pointe sur cette facture (la clé étrangère ne contrôle pas l'org).
      db
        .selectFrom("BankTransaction")
        .select("id")
        .where("invoiceId", "=", id)
        .where("orgId", "=", orgId)
        .where("status", "in", PENDING_TRANSFER_STATUSES)
        .limit(1)
        .executeTakeFirst(),
    ]);

    const flags = await this.transmissionRules.flagsFor(
      orgId,
      client ? { country: client.country ?? null, isPublicEntity: client.isPublicEntity === true } : null,
    );
    const dueDateRequired = await this.isDueDateRequiredFor(orgId, base);

    const isDeposit = base.depositPaymentId != null;
    const snapshot: DepositSnapshot | null = isDeposit ? base.depositSnapshot : null;

    return {
      ...base,
      clientName: client?.name ?? null,
      projectTitle: project?.title ?? null,
      correctedInvoiceNumber: original?.invoiceNumber ?? null,
      creditNoteId: creditNote?.id ?? null,
      creditNoteNumber: creditNote?.invoiceNumber ?? null,
      paymentMethod: (paid?.paymentMethod ?? null) as InvoicePaymentMethod | null,
      isDeposit,
      transmissionRulesApply: flags.transmissionRulesApply,
      dueDateRequired,
      publicRoutingMode: flags.publicRoutingMode,
      collectedAt: snapshot?.collectedAt ?? null,
      collectedAmountTtc: snapshot
        ? new Decimal(snapshot.collectedCents).div(CENTS_PER_UNIT).toFixed(AMOUNT_DECIMALS)
        : null,
      roundingGapCents: snapshot && snapshot.gapCents !== 0 ? snapshot.gapCents : null,
      citedBy,
      autoEmail:
        base.depositEmailStatus == null
          ? null
          : { status: base.depositEmailStatus as DepositEmailStatus, at: base.depositEmailAt },
      refundPlan: creditNote == null ? this.refundPlanFor(base, paidPayments, depositPayment ?? null) : null,
      creditNoteRefund: refund ? { status: refund.status as RefundStatus } : null,
      bank: this.bankInfoFor(base, statement?.statementUpTo ?? null, pendingCredit != null),
    };
  }

  // BANK-05 : état bancaire calculé par le serveur. Virement en attente seulement tant que la facture est émise (une
  // facture payée n'attend plus rien). Relevé antérieur à l'échéance : comparaison de jours calendaires `YYYY-MM-DD`
  // (jour de l'échéance à l'heure de Paris, dueDate étant stocké en UTC). Sans relevé ou sans échéance : pas d'avertissement.
  private bankInfoFor(base: InvoiceDto, statementUpTo: string | null, hasPendingCredit: boolean): InvoiceBankInfoDto {
    const dueDay = base.dueDate ? parisToday(new Date(base.dueDate)) : null;
    return {
      statementUpTo,
      transferPending: hasPendingCredit && base.status === InvoiceStatus.ISSUED,
      statementBeforeDueDate: statementUpTo !== null && dueDay !== null && statementUpTo < dueDay,
    };
  }

  // D-01, C6 : ce que l'avoir fera de l'argent, déduit de la base seule (même règle que le crochet d'avoir, 02-03).
  // Un avoir complet reprend le TTC de l'original en négatif (lignes miroir négatées) : sa valeur absolue est le TTC de
  // l'original. Null hors facture émise ou payée, et pour un avoir.
  private refundPlanFor(
    base: InvoiceDto,
    paidPayments: readonly { id: string; amountCents: number; paidAt: Date | null; status: string }[],
    depositPayment: { id: string; amountCents: number; paidAt: Date | null; status: string } | null,
  ): RefundPlanDto | null {
    if (base.docType === InvoiceDocType.CREDIT_NOTE) return null;
    if (base.status !== InvoiceStatus.ISSUED && base.status !== InvoiceStatus.PAID) return null;
    const creditNoteTtcCents = toCents(new Decimal(base.ttcTotal ?? "0").abs());
    const source: RefundSource = chooseRefundSource({
      originalStatus: base.status,
      depositPayment,
      paidPayments,
      creditNoteTtcCents,
      now: new Date(),
    });
    if (source.kind === "NONE") return { kind: "NONE", amountCents: null, amountDiffers: false };
    return { kind: source.kind, amountCents: source.amountCents, amountDiffers: source.amountCents !== creditNoteTtcCents };
  }

  // D-16 : échéance exigée seulement sur un brouillon de facture ; un avoir ou un document émis n'a plus à la saisir.
  // Même fonction que la garde d'émission (exemptions acompte et net nul décidées une seule fois côté serveur).
  private async isDueDateRequiredFor(orgId: string, base: InvoiceDto): Promise<boolean> {
    if (base.status !== InvoiceStatus.DRAFT || base.docType !== InvoiceDocType.INVOICE) return false;
    const org = await forOrg(orgId).organization.findUnique({ where: { id: orgId }, select: { vatRegime: true } });
    return isDueDateRequired(base, (org?.vatRegime ?? "NORMAL") as "FRANCHISE" | "NORMAL" | "INTRACOM");
  }

  // D-20 : factures qui reprennent cet acompte tant que la reprise est ACTIVE (INVOICE DRAFT/ISSUED/PAID sans avoir),
  // même définition que l'avoir d'un acompte. InvoiceLine n'a pas d'orgId : Invoice.orgId explicite dans la jointure
  // (T-3-27). Une ligne par taux possible : ids distincts.
  private async listCitedBy(orgId: string, depositInvoiceId: string): Promise<{ id: string; invoiceNumber: string | null }[]> {
    const rows = await db
      .selectFrom("InvoiceLine")
      .innerJoin("Invoice", "Invoice.id", "InvoiceLine.invoiceId")
      .where("Invoice.orgId", "=", orgId)
      .where("InvoiceLine.depositInvoiceId", "=", depositInvoiceId)
      .where("Invoice.docType", "=", InvoiceDocType.INVOICE)
      .where("Invoice.status", "in", [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED, InvoiceStatus.PAID])
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("Invoice as cn")
              .select("cn.id")
              .whereRef("cn.correctedInvoiceId", "=", "Invoice.id")
              .whereRef("cn.orgId", "=", "Invoice.orgId"),
          ),
        ),
      )
      .select(["Invoice.id", "Invoice.invoiceNumber", "Invoice.createdAt"])
      .distinct()
      .orderBy("Invoice.createdAt", "asc")
      .orderBy("Invoice.id", "asc")
      .execute();
    return rows.map((r) => ({ id: r.id, invoiceNumber: r.invoiceNumber ?? null }));
  }

  // INVUI-01/D-18 : pool de temps facturable d'un projet (APPROVED + billable + non facturé), toute l'org.
  // SQL brut : orgId manuel sur TimeEntry et Project (T-6-17), colonnes énumérées (jamais le coût interne),
  // paramètres liés (T-6-18). Montant indicatif = quantité arrondie à 4 décimales (comme createDraft).
  async listBillableTime(
    orgId: string,
    q: { projectId: string; from?: string; to?: string },
  ): Promise<BillableTimeListDto> {
    const conditions = [
      sql`te."orgId" = ${orgId}`,
      sql`te."projectId" = ${q.projectId}`,
      sql`te."status" = 'APPROVED'`,
      sql`te."billable" = true`,
      sql`te."invoicedAt" IS NULL`,
    ];
    if (q.from) conditions.push(sql`te."date" >= ${q.from}::date`);
    if (q.to) conditions.push(sql`te."date" <= ${q.to}::date`);

    const { rows } = await sql<BillableTimeRow>`
      SELECT te."id", to_char(te."date", 'YYYY-MM-DD') AS date,
        te."durationMinutes", te."description",
        te."hourlyRate"::text AS hourly_rate,
        round(round(te."durationMinutes"::numeric / 60, 4) * te."hourlyRate", 2)::text AS amount_ht,
        u."name" AS user_name, t."title" AS task_title
      FROM "TimeEntry" te
      JOIN "Project" p ON p."id" = te."projectId" AND p."orgId" = te."orgId"
      LEFT JOIN "Task" t ON t."id" = te."taskId" AND t."projectId" = te."projectId"
      LEFT JOIN "user" u ON u."id" = te."userId"
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY te."date", te."createdAt"
      LIMIT ${sql.lit(BILLABLE_TIME_LIMIT + 1)}`.execute(db);

    // WR-11 : une ligne de plus que la borne signale la troncature sans compter tout le pool.
    const truncated = rows.length > BILLABLE_TIME_LIMIT;
    const items = rows.slice(0, BILLABLE_TIME_LIMIT).map((r) => ({
      id: r.id,
      date: r.date,
      durationMinutes: r.durationMinutes,
      description: r.description ?? null,
      hourlyRate: r.hourly_rate,
      amountHt: r.amount_ht,
      userName: r.user_name ?? null,
      taskTitle: r.task_title ?? null,
    }));

    return { items, truncated };
  }

  // FX-03 : état de génération Factur-X. Écriture forOrg-scopée (Prisma) ; le statut n'est PAS un champ
  // légal figé (snapshots/totaux/numéro restent immuables), il suit le cycle best-effort du service Python.
  // `error` = raison lisible persistée avec FAILED (D-GAP-03), null avec DONE/PENDING.
  async setFacturxStatus(
    orgId: string,
    id: string,
    status: "PENDING" | "FAILED" | "DONE",
    error: string | null,
  ): Promise<void> {
    await forOrg(orgId).invoice.update({
      where: { id },
      data: { facturxStatus: status, facturxError: error } as never,
    });
  }

  private toItem(r: ListRow): InvoiceListItemDto {
    return {
      id: r.id,
      status: r.status as InvoiceListItemDto["status"],
      docType: r.docType as InvoiceListItemDto["docType"],
      series: r.series as InvoiceListItemDto["series"],
      invoiceNumber: r.invoiceNumber ?? null,
      issuedAt: toIso(r.issuedAt),
      dueDate: toIso(r.dueDate),
      htTotal: r.htTotal ?? null,
      vatTotal: r.vatTotal ?? null,
      ttcTotal: r.ttcTotal ?? null,
      currency: r.currency,
      overdue: r.overdue,
      lastReminderAt: toIso(r.lastReminderAt),
      reminderCount: r.reminderCount,
      facturxStatus: r.facturxStatus ?? null,
      facturxError: r.facturxError ?? null,
      createdAt: toIso(r.createdAt) ?? new Date(0).toISOString(),
      clientOrgId: r.clientOrgId ?? null,
      clientName: r.clientName ?? null,
      projectId: r.projectId ?? null,
      projectTitle: r.projectTitle ?? null,
      correctedInvoiceId: r.correctedInvoiceId ?? null,
      hasCreditNote: r.hasCreditNote === true,
      hasBudgetLines: r.hasBudgetLines === true,
      bankTransferPending: r.bankTransferPending === true,
      isDeposit: r.depositPaymentId != null,
      transmission:
        r.transmissionStatus == null
          ? null
          : TransmissionReadService.toBadge(
              {
                status: r.transmissionStatus,
                lifecycleCode: r.transmissionLifecycleCode,
                reasonCode: r.transmissionReasonCode,
              },
              r.connectionStatus,
            ),
    };
  }
}
