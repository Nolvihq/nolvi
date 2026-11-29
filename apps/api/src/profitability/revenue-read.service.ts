import { Inject, Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import Decimal from "decimal.js";
import { ORG_TIMEZONE, type DateWindow, type RevenueDto, type RevenuePointDto } from "@kessel/shared";
import { isPartialMonth } from "./window";
import { LegacyDepositsReadService } from "./legacy-deposits-read.service";

// RevenueReadService — CA mensuel HT (PROFIT-02, D-07/D-08/D-09).
//
// Deux séries par mois civil Europe/Paris :
//   - facturé  : factures ISSUED/PAID par mois de `issuedAt` ; les avoirs (htTotal < 0) tombent dans
//                LEUR mois d'émission (D-09) -> un mois passé ne change jamais. Le HT d'une facture
//                d'acompte compte à son mois, celui du solde est déjà net des acomptes repris (D-12).
//                Exception (D-15, CTE legacy_addback) : le HT d'un acompte historique (sans facture) repris
//                par une ligne négative d'une facture INVOICE émise, sans avoir, postérieure à la bascule,
//                s'ajoute au mois de cette facture ; sans ligne de reprise rien n'est ajouté (le solde
//                porte déjà tout), et une facture d'avant la bascule n'entre jamais dans la série mensuelle ;
//   - encaissé : factures PAID de docType INVOICE par mois de `paidAt` (un avoir n'est jamais encaissé) ;
//                un brouillon d'acompte encaissé compte déjà, au mois de `depositSnapshot.collectedAt`
//                (D-02, D-14) : à l'émission la facture passe PAID avec ce même `paidAt`, elle sort donc de
//                la branche brouillon pour entrer dans la branche PAID, jamais dans les deux. Les acomptes
//                et soldes historiques sans facture viennent de LegacyDepositsReadService (D-14).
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
  constructor(@Inject(LegacyDepositsReadService) private readonly legacyDeposits: LegacyDepositsReadService) {}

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
      ), legacy_addback AS (
        SELECT date_trunc('month', x.d)::date AS m, SUM(x.v) AS v
        FROM (
          SELECT ((i."issuedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date AS d,
            -l."quantity" * l."unitPrice" AS v
          FROM "Invoice" i
          JOIN "InvoiceLine" l ON l."invoiceId" = i."id"
          WHERE i."orgId" = ${orgId} AND i."docType" = 'INVOICE' AND i."status" IN ('ISSUED', 'PAID')
            AND i."issuedAt" IS NOT NULL AND i."issuedBeforeDepositCutover" = false
            AND l."quantity" < 0
            AND (l."depositPaymentId" IS NOT NULL OR (l."sourceType" = 'BUDGET' AND l."depositInvoiceId" IS NULL))
            AND NOT EXISTS (
              SELECT 1 FROM "Invoice" c WHERE c."correctedInvoiceId" = i."id" AND c."orgId" = ${orgId}
            )
        ) x
        WHERE x.d BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      ), paid AS (
        SELECT date_trunc('month', x.d)::date AS m, SUM(x.v) AS v, COUNT(*) AS n
        FROM (
          SELECT (("paidAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date AS d, "htTotal" AS v
          FROM "Invoice"
          WHERE "orgId" = ${orgId} AND "status" = 'PAID' AND "docType" = 'INVOICE' AND "paidAt" IS NOT NULL
          UNION ALL
          SELECT (("depositSnapshot"->>'collectedAt')::timestamptz AT TIME ZONE ${ORG_TIMEZONE})::date AS d,
            (SELECT COALESCE(SUM(l."quantity" * l."unitPrice"), 0) FROM "InvoiceLine" l WHERE l."invoiceId" = "Invoice"."id") AS v
          FROM "Invoice"
          WHERE "orgId" = ${orgId} AND "status" = 'DRAFT' AND "docType" = 'INVOICE'
            AND "depositPaymentId" IS NOT NULL AND "depositSnapshot"->>'collectedAt' IS NOT NULL
        ) x
        WHERE x.d BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      )
      SELECT to_char(months.m, 'YYYY-MM') AS month,
        round(COALESCE(issued.v, 0) + COALESCE(legacy_addback.v, 0), 2)::text AS invoiced,
        round(COALESCE(paid.v, 0), 2)::text AS collected,
        (COALESCE(issued.n, 0) + COALESCE(paid.n, 0))::int AS documents
      FROM months
      LEFT JOIN issued USING (m)
      LEFT JOIN legacy_addback USING (m)
      LEFT JOIN paid USING (m)
      ORDER BY months.m`.execute(db);

    // Acomptes et soldes historiques sans facture : fusion TypeScript dans l'encaissé, les mois restent triés.
    const legacyCollected = await this.legacyDeposits.collectedByMonth(orgId, window);
    const points: RevenuePointDto[] = rows.map((row) => ({
      month: row.month,
      invoiced: row.invoiced,
      collected: new Decimal(row.collected).plus(legacyCollected.get(row.month) ?? 0).toFixed(AMOUNT_DECIMALS),
      partial: isPartialMonth(row.month, from, to),
    }));

    // L'état vide dépend de la présence de documents, pas des montants nets (facture + avoir = 0.00).
    const hasActivity = rows.some((row) => row.documents > 0) || legacyCollected.size > 0;

    return { from, to, points, totals: this.totals(points), hasActivity };
  }

  private totals(points: RevenuePointDto[]): RevenueDto["totals"] {
    const sum = (pick: (p: RevenuePointDto) => string): string =>
      points.reduce((acc, p) => acc.plus(pick(p)), new Decimal(0)).toFixed(AMOUNT_DECIMALS);
    return { invoiced: sum((p) => p.invoiced), collected: sum((p) => p.collected) };
  }
}
