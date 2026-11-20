import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Badge } from "@/shared/ui/badge";
import {
  daysOverdue,
  deriveInvoiceDisplayStatus,
  formatDateParis,
  isFullyCoveredByDeposits,
  OPERATION_CATEGORY_LABEL,
} from "@/entities/invoice/model";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";
import { paidNoticeText } from "@/features/invoice-mark-paid/model";

// Carte méta du détail facture (D-04) : client, projet, dates, relances, liens avoir <-> origine.

const EMPTY = "—";
const LINK_CLASS = "text-slate-900 underline-offset-2 hover:underline";

function reminderText(count: number, lastReminderAt: string | null): string {
  if (count === 0 || lastReminderAt === null) return "Aucune relance enregistrée.";
  return `${count} relance(s) · dernière le ${formatDateParis(lastReminderAt)}`;
}

const COVERED_SUFFIX = "Couverte par les acomptes";
const NOT_DEDUCTED_TEXT = "Pas encore déduit sur une facture.";
const DRAFT_LABEL = "Brouillon";

// D-11 : le suffixe de moyen de paiement est nul quand les acomptes couvrent tout le net.
function paidText(invoice: InvoiceDetailDto): string {
  if (!invoice.paidAt) return "Payée";
  if (isFullyCoveredByDeposits(invoice)) return `Payée le ${formatDateParis(invoice.paidAt)} · ${COVERED_SUFFIX}`;
  return paidNoticeText(invoice.paidAt, invoice.paymentMethod);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      {children}
    </div>
  );
}

interface InvoiceMetaProps {
  invoice: InvoiceDetailDto;
  now?: Date;
  /** Fourni sur un brouillon éditable : propose « Choisir un client » quand aucun client n'est rattaché. */
  onAttachClient?: () => void;
}

export function InvoiceMeta({ invoice, now, onAttachClient }: InvoiceMetaProps) {
  const display = deriveInvoiceDisplayStatus(invoice, now);
  const overdueDays = display === "OVERDUE" && invoice.dueDate ? daysOverdue(invoice.dueDate, now) : 0;
  // D-01, D-20 : un acompte émis dit où il est déduit ; un brouillon qui le reprend figure sous « Brouillon ».
  const showDeductedOn = invoice.isDeposit && invoice.docType === "INVOICE" && display !== "DRAFT";
  // D-11 : un solde couvert par les acomptes n'a ni lien de paiement ni relance.
  const showReminders = display !== "DRAFT" && display !== "CREDIT_NOTE" && !isFullyCoveredByDeposits(invoice);

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Field label="Client">
          {invoice.clientOrgId ? (
            <Link to={`/organisations/${invoice.clientOrgId}`} className={`text-sm ${LINK_CLASS}`}>
              {invoice.clientName ?? EMPTY}
            </Link>
          ) : (
            <div className="flex flex-col gap-0.5">
              <span className="text-sm text-amber-700">Aucun client</span>
              {onAttachClient && (
                <button
                  type="button"
                  className="self-start text-xs text-slate-900 underline underline-offset-2 hover:no-underline"
                  onClick={onAttachClient}
                >
                  Choisir un client
                </button>
              )}
            </div>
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
          {display === "PAID" && (
            <span className="text-xs text-green-700">
              {paidText(invoice)}
            </span>
          )}
          {invoice.autoEmail?.status === "SENT" && (
            <span className="text-xs text-slate-500">
              {invoice.autoEmail.at ? `Envoyée par email le ${formatDateParis(invoice.autoEmail.at)}` : "Envoyée par email"}
            </span>
          )}
          {showReminders && (
            <span className="text-xs text-slate-500">{reminderText(invoice.reminderCount, invoice.lastReminderAt)}</span>
          )}
        </Field>
      </div>

      {display !== "DRAFT" && (invoice.operationCategory || invoice.deliveryAddress) && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {invoice.operationCategory && (
            <Field label="Catégorie">
              <span className="text-sm text-slate-900">{OPERATION_CATEGORY_LABEL[invoice.operationCategory]}</span>
            </Field>
          )}
          {invoice.deliveryAddress && (
            <Field label="Livraison">
              <span className="text-sm text-slate-900">
                {invoice.deliveryAddress.street}, {invoice.deliveryAddress.postalCode} {invoice.deliveryAddress.city},{" "}
                {invoice.deliveryAddress.country}
              </span>
            </Field>
          )}
        </div>
      )}

      {showDeductedOn && (
        <p className="mt-4 text-sm text-slate-700">
          {invoice.citedBy.length === 0 ? (
            NOT_DEDUCTED_TEXT
          ) : (
            <>
              Déduit sur :{" "}
              {invoice.citedBy.map((cited, index) => (
                <span key={cited.id}>
                  {index > 0 && ", "}
                  <Link to={`/invoices/${cited.id}`} className={LINK_CLASS}>
                    {cited.invoiceNumber ?? DRAFT_LABEL}
                  </Link>
                </span>
              ))}
            </>
          )}
        </p>
      )}
      {invoice.correctedInvoiceId && (
        <p className="mt-4 text-sm text-slate-700">
          Facture d'origine :{" "}
          <Link to={`/invoices/${invoice.correctedInvoiceId}`} className={LINK_CLASS}>
            {invoice.correctedInvoiceNumber ?? EMPTY}
          </Link>
        </p>
      )}
      {invoice.creditNoteId && (
        <p className="mt-4 text-sm text-slate-700">
          Avoir :{" "}
          <Link to={`/invoices/${invoice.creditNoteId}`} className={LINK_CLASS}>
            {invoice.creditNoteNumber ?? EMPTY}
          </Link>
        </p>
      )}
    </section>
  );
}
