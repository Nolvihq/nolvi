import { Injectable } from "@nestjs/common";
import { db } from "@kessel/db";
import { sql } from "kysely";
import Decimal from "decimal.js";
import { ORG_TIMEZONE, legacyDepositHtByRate, resolveLineVatRate, type DateWindow } from "@kessel/shared";

// LegacyDepositsReadService — encaissé des acomptes et soldes v1.1 sans facture (D-14, DEP-03, DEP-04).
//
// Un Payment DEPOSIT/BALANCE payé avant la bascule (`legacyUninvoiced`) n'a aucune facture : son HT n'existe
// dans aucun `Invoice`. Il compte dans l'encaissé au mois Paris de son encaissement, pour son HT recalculé
// depuis le `budgetSnapshot` du projet (C-04 : un snapshot sans `ttcTotal` porte des paiements en base HT).
// Un snapshot sans ligne retombe sur le taux par défaut de l'organisation (hypothèse DEP-04 à relire avec
// le comptable).
//
// ISOLATION (T-3-29) : SQL brut hors forOrg -> `p."orgId"` explicite, et la jointure sur Project est
// bornée à la même organisation. Paramètres liés par le template `sql` (T-3-30), fuseau constant.
// DATE : `paidAt` n'est écrit que pour les paiements postérieurs à la bascule ; un historique retombe sur
// `updatedAt`, comme la liste des acomptes disponibles (deposit-availability).

const AMOUNT_DECIMALS = 2;

type SnapshotLine = { qty?: string; unitPrice?: string; vatRate?: string };
type BudgetSnapshotShape = { ttcTotal?: string; lines?: SnapshotLine[] };

type LegacyPaymentRow = {
  month: string;
  amountCents: number;
  budgetSnapshot: unknown;
  vatRegime: "FRANCHISE" | "NORMAL" | "INTRACOM";
  defaultVatRate: string;
};

@Injectable()
export class LegacyDepositsReadService {
  /** HT encaissé par mois Paris (clé YYYY-MM) des paiements historiques sans facture, dans la fenêtre. */
  async collectedByMonth(orgId: string, window: DateWindow): Promise<Map<string, Decimal>> {
    const { from, to } = window;
    const { rows } = await sql<LegacyPaymentRow>`
      SELECT to_char(x.d, 'YYYY-MM') AS "month",
        x."amountCents", x."budgetSnapshot", x."vatRegime", x."defaultVatRate"
      FROM (
        SELECT (((COALESCE(p."paidAt", p."updatedAt")) AT TIME ZONE 'UTC') AT TIME ZONE ${ORG_TIMEZONE})::date AS d,
          p."amountCents", pr."budgetSnapshot", o."vatRegime"::text AS "vatRegime", o."defaultVatRate"::text AS "defaultVatRate"
        FROM "Payment" p
        JOIN "organization" o ON o."id" = p."orgId"
        LEFT JOIN "Project" pr ON pr."id" = p."projectId" AND pr."orgId" = p."orgId"
        WHERE p."orgId" = ${orgId} AND p."status" = 'PAID' AND p."legacyUninvoiced" = true
          AND p."kind" IN ('DEPOSIT', 'BALANCE')
      ) x
      WHERE x.d BETWEEN ${from}::date AND ${to}::date`.execute(db);

    const result = new Map<string, Decimal>();
    for (const row of rows) {
      const ht = this.htOf(row);
      result.set(row.month, (result.get(row.month) ?? new Decimal(0)).plus(ht));
    }
    return result;
  }

  private htOf(row: LegacyPaymentRow): Decimal {
    const snapshot = (row.budgetSnapshot ?? {}) as BudgetSnapshotShape;
    const budgetLines = (Array.isArray(snapshot.lines) ? snapshot.lines : []).map((l) => ({
      quantity: l.qty ?? "0",
      unitPrice: l.unitPrice ?? "0",
      vatRate: resolveLineVatRate(row.vatRegime, l.vatRate, row.defaultVatRate),
    }));
    const fallbackRate = resolveLineVatRate(row.vatRegime, null, row.defaultVatRate);
    const byRate = legacyDepositHtByRate({
      amountCents: row.amountCents,
      budgetLines,
      paymentsAreTtc: snapshot.ttcTotal !== undefined,
      fallbackRate,
    });
    return byRate.reduce((sum, r) => sum.plus(r.ht), new Decimal(0)).toDecimalPlaces(AMOUNT_DECIMALS);
  }
}
