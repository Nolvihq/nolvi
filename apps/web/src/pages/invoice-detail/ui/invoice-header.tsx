import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import { daysOverdue, deriveInvoiceDisplayStatus, formatDateParis } from "@/entities/invoice/model";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";

// Carte méta du détail facture (D-04) : client, projet, dates, relances, liens avoir <-> origine.

const EMPTY = "—";
const LINK_CLASS = "text-slate-900 underline-offset-2 hover:underline";

function reminderText(count: number, lastReminderAt: string | null): string {
  if (count === 0 || lastReminderAt === null) return "Aucune relance enregistrée.";
  return `${count} relance(s) · dernière le ${formatDateParis(lastReminderAt)}`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      {children}
    </div>
  );
}

export function InvoiceMeta({ invoice, now }: { invoice: InvoiceDetailDto; now?: Date }) {
  const display = deriveInvoiceDisplayStatus(invoice, now);
  const overdueDays = display === "OVERDUE" && invoice.dueDate ? daysOverdue(invoice.dueDate, now) : 0;
  const showReminders = display !== "DRAFT" && display !== "CREDIT_NOTE";

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Field label="Client">
          {invoice.clientOrgId ? (
            <Link to={`/organisations/${invoice.clientOrgId}`} className={`text-sm ${LINK_CLASS}`}>
              {invoice.clientName ?? EMPTY}
            </Link>
          ) : (
            <span className="text-sm text-amber-700">Aucun client</span>
          )}
        </Field>

        <Field label="Projet">
          {invoice.projectId ? (
            <Link to={`/projects/${invoice.projectId}`} className={`text-sm ${LINK_CLASS}`}>
              {invoice.projectTitle ?? EMPTY}
            </Link>
          ) : (
            <span className="text-sm text-slate-900">{EMPTY}</span>
          )}
        </Field>

        <Field label="Date d'émission">
          <span className="text-sm text-slate-900">{invoice.issuedAt ? formatDateParis(invoice.issuedAt) : EMPTY}</span>
        </Field>

        <Field label="Échéance">
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-900">{invoice.dueDate ? formatDateParis(invoice.dueDate) : EMPTY}</span>
            {display === "OVERDUE" && (
              <Badge className={INVOICE_STATUS_META.OVERDUE.badge}>{INVOICE_STATUS_META.OVERDUE.label}</Badge>
            )}
          </div>
          {overdueDays > 0 && <span className="text-xs text-red-600">{overdueDays} jour(s) de retard</span>}
          {display === "PAID" && <span className="text-xs text-green-700">Payée</span>}
          {showReminders && (
            <span className="text-xs text-slate-500">{reminderText(invoice.reminderCount, invoice.lastReminderAt)}</span>
          )}
        </Field>
      </div>

      {invoice.correctedInvoiceId && (
        <p className="mt-3 text-sm text-slate-700">
          Facture d'origine :{" "}
          <Link to={`/invoices/${invoice.correctedInvoiceId}`} className={LINK_CLASS}>
            {invoice.correctedInvoiceNumber ?? EMPTY}
          </Link>
        </p>
      )}
      {invoice.creditNoteId && (
        <p className="mt-3 text-sm text-slate-700">
          Avoir :{" "}
          <Link to={`/invoices/${invoice.creditNoteId}`} className={LINK_CLASS}>
            {invoice.creditNoteNumber ?? EMPTY}
          </Link>
        </p>
      )}
    </section>
  );
}
