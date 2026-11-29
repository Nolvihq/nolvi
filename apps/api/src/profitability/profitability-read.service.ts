import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import type { ProjectProfitabilityDto } from "@kessel/shared";
import { computeMargins } from "./margins";

// ProfitabilityReadService — read-model de rentabilité par projet (PROFIT-01, D-03..D-06).
//
// FRONTIÈRE (FOUND-05) : vit dans apps/api (orchestration), lecture cross-domaine via Kysely `db` —
// AUCUN import de @kessel/timetrack / @kessel/invoicing. Indépendant de TimeAggregateService (autre
// filtre de statut, autre base de coût, consommateurs Phase 1/2 à ne pas casser).
//
// UNE SEULE requête (T-04-13) : temps (CTE t) et factures (CTE i) sont pré-agrégés par projectId puis
// LEFT JOIN sur Project. Jamais Project x TimeEntry x Invoice avant le GROUP BY (fan-out : chaque
// facture multiplierait chaque saisie).
//
// ISOLATION (T-04-10) : le SQL brut contourne forOrg -> `"orgId" = ${orgId}` MANUEL dans chaque CTE
// et dans le SELECT principal. Tous les paramètres sont liés via le template `sql` (T-04-11).
//
// MONTANTS : calculés en numeric Postgres, arrondis à 2 décimales et renvoyés en string (jamais
// Number()). Seules les minutes (entiers sûrs) passent par Number().
//
// RÈGLES : D-04 tous statuts sauf REJECTED ; D-05 factures ISSUED/PAID, les avoirs (htTotal < 0, même
// projectId) se déduisent seuls ; D-06 coût inconnu jamais traité comme 0 (cf. computeMargins).
// Les factures libres (projectId null) sont exclues. Fenêtre : cumul depuis l'origine.
//
// ACOMPTES (D-13, D-15) : le HT d'une facture d'acompte et le HT net d'un solde s'additionnent tels quels,
// un avoir de solde laisse au projet le HT des acomptes. Seul le HT d'un acompte historique (sans facture)
// repris par une ligne négative d'une facture INVOICE émise, sans avoir, est rajouté (CTE legacy_addback,
// groupée par projectId pour ne pas multiplier les lignes) : sans reprise le solde porte déjà tout. Pas de
// filtre de bascule ici : la rentabilité est un cumul, une facture d'avant la bascule y compte aussi.

type ProfitabilityRow = {
  id: string;
  title: string;
  status: string;
  budgeted: string | null;
  minutes: string;
  uncosted_minutes: string;
  cost: string;
  time_value: string;
  invoiced: string;
};

@Injectable()
export class ProfitabilityReadService {
  async listProjects(orgId: string): Promise<ProjectProfitabilityDto[]> {
    return this.query(orgId, null);
  }

  async getProject(orgId: string, projectId: string): Promise<ProjectProfitabilityDto | null> {
    const rows = await this.query(orgId, projectId);
    return rows[0] ?? null;
  }

  private async query(orgId: string, projectId: string | null): Promise<ProjectProfitabilityDto[]> {
    // Fragment conditionnel via `sql` (paramètre lié, jamais de concaténation de chaîne).
    const projectFilter = projectId === null ? sql`` : sql`AND p."id" = ${projectId}`;
    const { rows } = await sql<ProfitabilityRow>`
      WITH t AS (
        SELECT "projectId",
          COALESCE(SUM("durationMinutes"), 0) AS minutes,
          COALESCE(SUM("durationMinutes") FILTER (WHERE "costRate" IS NULL), 0) AS uncosted_minutes,
          COALESCE(SUM(("durationMinutes"::numeric / 60) * "costRate"), 0) AS cost,
          COALESCE(SUM(("durationMinutes"::numeric / 60) * "hourlyRate"), 0) AS time_value
        FROM "TimeEntry"
        WHERE "orgId" = ${orgId} AND "status" <> 'REJECTED'
        GROUP BY "projectId"
      ), i AS (
        SELECT "projectId", SUM("htTotal") AS invoiced
        FROM "Invoice"
        WHERE "orgId" = ${orgId} AND "projectId" IS NOT NULL AND "status" IN ('ISSUED', 'PAID')
        GROUP BY "projectId"
      ), legacy_addback AS (
        SELECT inv."projectId", SUM(-l."quantity" * l."unitPrice") AS amount
        FROM "Invoice" inv
        JOIN "InvoiceLine" l ON l."invoiceId" = inv."id"
        WHERE inv."orgId" = ${orgId} AND inv."projectId" IS NOT NULL AND inv."docType" = 'INVOICE'
          AND inv."status" IN ('ISSUED', 'PAID')
          AND l."quantity" < 0
          AND (l."depositPaymentId" IS NOT NULL OR (l."sourceType" = 'BUDGET' AND l."depositInvoiceId" IS NULL))
          AND NOT EXISTS (
            SELECT 1 FROM "Invoice" c WHERE c."correctedInvoiceId" = inv."id" AND c."orgId" = ${orgId}
          )
        GROUP BY inv."projectId"
      )
      SELECT p."id", p."title", p."status",
        round(NULLIF(p."budgetSnapshot"->>'total', '')::numeric, 2)::text AS budgeted,
        COALESCE(t.minutes, 0)::text AS minutes,
        COALESCE(t.uncosted_minutes, 0)::text AS uncosted_minutes,
        round(COALESCE(t.cost, 0), 2)::text AS cost,
        round(COALESCE(t.time_value, 0), 2)::text AS time_value,
        round(COALESCE(i.invoiced, 0) + COALESCE(legacy_addback.amount, 0), 2)::text AS invoiced
      FROM "Project" p
      LEFT JOIN t ON t."projectId" = p."id"
      LEFT JOIN i ON i."projectId" = p."id"
      LEFT JOIN legacy_addback ON legacy_addback."projectId" = p."id"
      WHERE p."orgId" = ${orgId} ${projectFilter}
      ORDER BY p."createdAt" DESC`.execute(db);

    return rows.map((row) => this.toDto(row));
  }

  private toDto(row: ProfitabilityRow): ProjectProfitabilityDto {
    const minutes = Number(row.minutes);
    const uncostedMinutes = Number(row.uncosted_minutes);
    return {
      projectId: row.id,
      title: row.title,
      status: row.status,
      budgeted: row.budgeted,
      minutes,
      uncostedMinutes,
      timeValue: row.time_value,
      invoiced: row.invoiced,
      ...computeMargins({ budgeted: row.budgeted, invoiced: row.invoiced, cost: row.cost, minutes, uncostedMinutes }),
    };
  }
}
