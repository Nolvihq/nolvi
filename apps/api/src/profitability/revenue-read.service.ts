import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import Decimal from "decimal.js";
import { ORG_TIMEZONE, type DateWindow, type RevenueDto, type RevenuePointDto } from "@kessel/shared";
import { isPartialMonth } from "./window";

// RevenueReadService — CA mensuel HT (PROFIT-02, D-07/D-08/D-09).
//
// Deux séries par mois civil Europe/Paris :
//   - facturé  : factures ISSUED/PAID par mois de `issuedAt` ; les avoirs (htTotal < 0) tombent dans
//                LEUR mois d'émission (D-09) -> un mois passé ne change jamais ;
//   - encaissé : factures PAID de docType INVOICE par mois de `paidAt` (un avoir n'est jamais encaissé).
//
// FUSEAU : les timestamps sont TIMESTAMP(3) sans tz (UTC naïf) -> AT TIME ZONE 'UTC' puis AT TIME ZONE
// <Paris>. La conversion est calculée UNE fois dans la sous-requête interne et groupée par ordinal
// (`GROUP BY 1`) : chaque `${...}` est un paramètre lié distinct, répéter l'expression dans SELECT et
// GROUP BY ferait refuser la requête par Postgres.
//
// ISOLATION (T-04-15) : le SQL brut contourne forOrg -> `"orgId" = ${orgId}` manuel dans chaque CTE.
// Tout est lié via le template `sql` (T-04-16) ; le fuseau vient d'une constante.
// Les factures libres (sans projet) comptent dans le CA de l'organisation.

type RevenueRow = { month: string; invoiced: string; collected: string; documents: number };

const AMOUNT_DECIMALS = 2;

@Injectable()
export class RevenueReadService {
  async getRevenue(orgId: string, window: DateWindow): Promise<RevenueDto> {
    const { from, to } = window;
    const { rows } = await sql<RevenueRow>`
      WITH months AS (
        SELECT g::date AS m
        FROM generate_series(
          date_trunc('month', ${from}::date::timestamp),
          date_trunc('month', ${to}::date::timestamp),
          interval '1 month'
        ) g
      ), issued AS (
        SELECT date_trunc('month', x.d)::date AS m, SUM(x.v) AS v, COUNT(*) AS n
        FROM (
          SELECT (("issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date AS d, "htTotal" AS v
          FROM "Invoice"
          WHERE "orgId" = ${orgId} AND "status" IN ('ISSUED', 'PAID') AND "issuedAt" IS NOT NULL
        ) x
        WHERE x.d BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      ), paid AS (
        SELECT date_trunc('month', x.d)::date AS m, SUM(x.v) AS v, COUNT(*) AS n
        FROM (
          SELECT (("paidAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date AS d, "htTotal" AS v
          FROM "Invoice"
          WHERE "orgId" = ${orgId} AND "status" = 'PAID' AND "docType" = 'INVOICE' AND "paidAt" IS NOT NULL
        ) x
        WHERE x.d BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      )
      SELECT to_char(months.m, 'YYYY-MM') AS month,
        round(COALESCE(issued.v, 0), 2)::text AS invoiced,
        round(COALESCE(paid.v, 0), 2)::text AS collected,
        (COALESCE(issued.n, 0) + COALESCE(paid.n, 0))::int AS documents
      FROM months
      LEFT JOIN issued USING (m)
      LEFT JOIN paid USING (m)
      ORDER BY months.m`.execute(db);

    const points: RevenuePointDto[] = rows.map((row) => ({
      month: row.month,
      invoiced: row.invoiced,
      collected: row.collected,
      partial: isPartialMonth(row.month, from, to),
    }));

    // L'état vide dépend de la présence de documents, pas des montants nets (facture + avoir = 0.00).
    const hasActivity = rows.some((row) => row.documents > 0);

    return { from, to, points, totals: this.totals(points), hasActivity };
  }

  private totals(points: RevenuePointDto[]): RevenueDto["totals"] {
    const sum = (pick: (p: RevenuePointDto) => string): string =>
      points.reduce((acc, p) => acc.plus(pick(p)), new Decimal(0)).toFixed(AMOUNT_DECIMALS);
    return { invoiced: sum((p) => p.invoiced), collected: sum((p) => p.collected) };
  }
}
