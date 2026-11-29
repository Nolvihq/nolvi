import { Inject, Injectable } from "@nestjs/common";
import { I18nService } from "nestjs-i18n";
import { db } from "@kessel/db";
import { sql } from "kysely";
import { ORG_TIMEZONE, type DateWindow } from "@kessel/shared";
import type { ApiLocale } from "../i18n/locale";
import { formatDecimalFr, neutralizeFormula, toExcelFrCsv } from "./csv";

// ExportsService — exports CSV comptables (PROFIT-04, D-15/D-16/D-17/D-18), format Excel FR
// (BOM, ';', CRLF, virgule décimale, JJ/MM/AAAA). Hypothèse A2 : ce format est accepté par Pennylane.
//
// ISOLATION (T-04-21) : SQL brut hors forOrg -> `"orgId" = ${orgId}` manuel, jointures contraintes au même orgId.
// FORMULES (T-04-19) : neutralizeFormula sur les colonnes TEXTE uniquement ; les montants (avoirs négatifs)
// restent numériques. Les dates sont formatées en SQL (to_char), jamais via un Date JS (Pitfall 4).
// SALAIRES (T-04-20) : colonnes sélectionnées explicitement, jamais le coût interne.
// LANGUE (I18N-01, A-B26) : en-têtes et libellés de statut viennent du catalogue `exports.json`, dans la langue
// passée par l'appelant (celle de la requête web) ; français par défaut. Le format Excel FR reste le même.
// INJECTION (T-06-155) : les en-têtes sont du texte de catalogue de confiance, l'échappement des cellules ne change pas.

const INVOICE_HEADER_KEYS = [
  "number",
  "type",
  "issue_date",
  "client",
  "amount_excl_vat",
  "vat",
  "total_incl_vat",
  "status",
  "corrected_invoice",
].map((name) => `exports.csv.invoice.${name}`);

const TIME_HEADER_KEYS = [
  "date",
  "member",
  "project",
  "task",
  "duration_hours",
  "hourly_rate",
  "amount",
  "billable",
  "billing_status",
].map((name) => `exports.csv.time.${name}`);

const INVOICE_STATUS_KEYS: Record<string, string> = {
  ISSUED: "exports.status.invoice.ISSUED",
  PAID: "exports.status.invoice.PAID",
};

type BillingStatus = "invoiced" | "draft" | "not_invoiced";

type InvoiceExportRow = {
  invoiceNumber: string | null;
  series: string;
  issued_fr: string | null;
  client: string;
  ht: string | null;
  vat: string | null;
  ttc: string | null;
  status: string;
  corrected_number: string | null;
};

type TimeExportRow = {
  date_fr: string;
  member: string;
  project: string;
  task: string;
  hours: string;
  rate: string;
  amount: string;
  billable: boolean;
  billing_status: BillingStatus;
};

const amountFr = (v: string | null): string => (v === null ? "" : formatDecimalFr(v));

@Injectable()
export class ExportsService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {}

  private translator(lang: ApiLocale): (key: string) => string {
    return (key) => String(this.i18n.translate(key, { lang }));
  }

  /** Factures ISSUED/PAID + avoirs émis dans la fenêtre (date Paris). DRAFT exclus : pas de numéro légal. */
  async exportInvoices(orgId: string, window: DateWindow, lang: ApiLocale = "fr"): Promise<Buffer> {
    const { from, to } = window;
    const { rows } = await sql<InvoiceExportRow>`
      SELECT i."invoiceNumber",
        i."series"::text AS series,
        to_char((i."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE}, 'DD/MM/YYYY') AS issued_fr,
        COALESCE(i."buyerSnapshot"->>'name', c."name", '') AS client,
        i."htTotal"::text AS ht,
        i."vatTotal"::text AS vat,
        i."ttcTotal"::text AS ttc,
        i."status"::text AS status,
        orig."invoiceNumber" AS corrected_number
      FROM "Invoice" i
      LEFT JOIN "ClientOrg" c ON c."id" = i."clientOrgId" AND c."orgId" = i."orgId"
      LEFT JOIN "Invoice" orig ON orig."id" = i."correctedInvoiceId" AND orig."orgId" = i."orgId"
      WHERE i."orgId" = ${orgId}
        AND i."status" IN ('ISSUED','PAID')
        AND i."issuedAt" IS NOT NULL
        AND ((i."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date BETWEEN ${from}::date AND ${to}::date
      ORDER BY i."issuedAt", i."invoiceNumber"`.execute(db);

    const t = this.translator(lang);
    const data = rows.map((r) => [
      neutralizeFormula(r.invoiceNumber ?? ""),
      r.series,
      r.issued_fr ?? "",
      neutralizeFormula(r.client),
      amountFr(r.ht),
      amountFr(r.vat),
      amountFr(r.ttc),
      INVOICE_STATUS_KEYS[r.status] ? t(INVOICE_STATUS_KEYS[r.status]) : r.status,
      neutralizeFormula(r.corrected_number ?? ""),
    ]);
    return toExcelFrCsv(INVOICE_HEADER_KEYS.map(t), data);
  }

  /**
   * Saisies de temps de la fenêtre, hors REJECTED (D-04). Aucune colonne de coût interne (D-18).
   * Réconciliation comptable : Montant = Durée (h) affichée (arrondie à 2 décimales) x Taux horaire, soit
   * Durée x Taux = Montant sur chaque ligne (ex. 20 min à 80 €/h -> 0,33 h -> 26,40 et non 26,67).
   */
  async exportTimeEntries(orgId: string, window: DateWindow, lang: ApiLocale = "fr"): Promise<Buffer> {
    const { from, to } = window;
    const { rows } = await sql<TimeExportRow>`
      SELECT to_char(te."date", 'DD/MM/YYYY') AS date_fr,
        COALESCE(u."name", te."userId") AS member,
        p."title" AS project,
        COALESCE(t."title", '') AS task,
        round(te."durationMinutes"::numeric / 60, 2)::text AS hours,
        te."hourlyRate"::text AS rate,
        round(round(te."durationMinutes"::numeric / 60, 2) * te."hourlyRate", 2)::text AS amount,
        te."billable" AS billable,
        CASE WHEN inv."status" IN ('ISSUED', 'PAID') THEN 'invoiced'
             WHEN inv."status" = 'DRAFT' THEN 'draft'
             ELSE 'not_invoiced' END AS billing_status
      FROM "TimeEntry" te
      JOIN "Project" p ON p."id" = te."projectId" AND p."orgId" = te."orgId"
      LEFT JOIN "Task" t ON t."id" = te."taskId" AND t."projectId" = te."projectId"
      LEFT JOIN "user" u ON u."id" = te."userId"
      LEFT JOIN "Invoice" inv ON inv."id" = te."invoiceId" AND inv."orgId" = te."orgId"
      WHERE te."orgId" = ${orgId}
        AND te."status" <> 'REJECTED'
        AND te."date" BETWEEN ${from}::date AND ${to}::date
      ORDER BY te."date", te."createdAt"`.execute(db);

    const t = this.translator(lang);
    const data = rows.map((r) => [
      r.date_fr,
      neutralizeFormula(r.member),
      neutralizeFormula(r.project),
      neutralizeFormula(r.task),
      formatDecimalFr(r.hours),
      formatDecimalFr(r.rate),
      formatDecimalFr(r.amount),
      t(r.billable ? "exports.csv.yes" : "exports.csv.no"),
      t(`exports.status.billing.${r.billing_status}`),
    ]);
    return toExcelFrCsv(TIME_HEADER_KEYS.map(t), data);
  }
}
