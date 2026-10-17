import { Injectable } from "@nestjs/common";
import { db, forOrg } from "@kessel/db";
import { sql } from "kysely";
import { toInvoiceDto, type IssueInvoiceRow } from "@kessel/invoicing";
import type { InvoiceDto } from "@kessel/shared";

// InvoicesReadService — read-model de facturation (INV-07/10).
//
// FRONTIÈRE (FOUND-05) : vit dans apps/api (couche orchestration). `list` lit via Kysely `db` (WHERE
// orgId manuel — isolation cross-org, pattern TimeAggregateService). `getForOrg` réutilise forOrg
// (Prisma scopé) pour un fetch complet avec lignes + snapshots -> sert À LA FOIS la garde IDOR du PDF
// (T-02-20 : ownership vérifié AVANT tout getObject MinIO) et la source de rendu (toInvoiceDto verbatim).
//
// OVERDUE (INV-10) : dérivé en SQL (status = ISSUED AND dueDate < now) — jamais stocké. Une facture
// DRAFT ou sans échéance n'est jamais en retard (coalesce false).

// Élément de liste (sans les lignes — anti N+1). Montants string (Decimal-boundary), dates ISO.
export interface InvoiceListItem {
  id: string;
  status: string;
  docType: string;
  series: string;
  invoiceNumber: string | null;
  issuedAt: string | null;
  dueDate: string | null;
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
  currency: string;
  overdue: boolean;
  lastReminderAt: string | null;
  reminderCount: number;
  facturxStatus: string | null;
  facturxError: string | null; // raison du dernier échec Factur-X (D-GAP-03)
  createdAt: string;
}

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
};

function toIso(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

@Injectable()
export class InvoicesReadService {
  // INV-07/10 : liste des factures de l'org active, plus récentes d'abord, avec overdue dérivé.
  // Filtre optionnel `overdueOnly` (relances INV-10) : ne renvoie que les ISSUED en retard.
  async list(orgId: string, opts?: { overdueOnly?: boolean }): Promise<InvoiceListItem[]> {
    const overdueExpr = sql<boolean>`coalesce("Invoice"."status" = 'ISSUED' and "Invoice"."dueDate" < now(), false)`;

    let query = db
      .selectFrom("Invoice")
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
        overdueExpr.as("overdue"),
      ])
      .orderBy("Invoice.createdAt", "desc");

    if (opts?.overdueOnly) {
      query = query.where(overdueExpr, "=", true);
    }

    const rows = (await query.execute()) as ListRow[];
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

  private toItem(r: ListRow): InvoiceListItem {
    return {
      id: r.id,
      status: r.status,
      docType: r.docType,
      series: r.series,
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
    };
  }
}
