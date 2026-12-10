import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { i18n } from "@/shared/i18n";
import { EM_DASH } from "@/shared/lib/format-eur";
import { Badge } from "@/shared/ui/badge";
import {
  daysOverdue,
  deriveInvoiceDisplayStatus,
  formatDateParis,
  isFullyCoveredByDeposits,
  isNothingDue,
} from "@/entities/invoice/model";
import { BankFreshnessNotice } from "@/entities/bank/ui/bank-freshness-notice";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";
import { paidNoticeText } from "@/features/invoice-mark-paid/model";
import { buyerChorusRefs } from "../lib/chorus-references";
import { operationCategoryLabel } from "../lib/operation-category";

// Carte méta du détail facture (D-04) : client, projet, dates, relances, liens avoir <-> origine.

const EMPTY = EM_DASH;
const LINK_CLASS = "text-slate-900 underline-offset-2 hover:underline";

// Valeur Chorus Pro figée (D-15) : police mono, coupure n'importe où pour un code long, jamais éditable.
function FrozenReference({ label, value }: { label: string; value: string }) {
  return (
    <Field label={label}>
      <span className="min-w-0 break-all font-mono text-xs text-slate-900">{value}</span>
    </Field>
  );
}

// Textes résolus à l'appel dans la langue active (jamais au chargement du module).
function reminderText(count: number, lastReminderAt: string | null): string {
  if (count === 0 || lastReminderAt === null) return i18n.t("invoice-detail:header.reminders_none");
  return i18n.t("invoice-detail:header.reminders_summary", { count, date: formatDateParis(lastReminderAt) });
}

// D-11 : le suffixe de moyen de paiement est nul quand les acomptes couvrent tout le net.
function paidText(invoice: InvoiceDetailDto): string {
  if (!invoice.paidAt) return i18n.t("invoice:status.paid");
  if (isFullyCoveredByDeposits(invoice)) {
    return i18n.t("invoice-detail:header.paid_covered", { date: formatDateParis(invoice.paidAt) });
  }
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
  const { t } = useTranslation();
  const display = deriveInvoiceDisplayStatus(invoice, now);
  const overdueDays = display === "OVERDUE" && invoice.dueDate ? daysOverdue(invoice.dueDate, now) : 0;
  // D-01, D-20 : un acompte émis dit où il est déduit ; un brouillon qui le reprend figure sous « Brouillon ».
  const showDeductedOn = invoice.isDeposit && invoice.docType === "INVOICE" && display !== "DRAFT";
  // D-11, 03 IN-09 : `isNothingDue` (TTC <= 0, tout statut) pilote le lien de paiement et les relances ; le bandeau
  // « payée » garde le prédicat plus étroit `isFullyCoveredByDeposits` (payée, TTC exactement nul, reprise d'acompte).
  // D-15 : références Chorus Pro figées à l'émission, visibles seulement pour un client public et si renseignées.
  const buyer = buyerChorusRefs(invoice.buyerSnapshot);
  const showChorusRefs = display !== "DRAFT" && buyer.isPublicEntity;
  const commitmentNumber = showChorusRefs ? invoice.commitmentNumber : null;
  const serviceCode = showChorusRefs ? buyer.serviceCode : null;
  const showReminders = display !== "DRAFT" && display !== "CREDIT_NOTE" && !isNothingDue(invoice);
  // BANK-05 : fraîcheur du relevé pour une facture émise ou payée, ni brouillon ni avoir.
  const showBank = display !== "DRAFT" && display !== "CREDIT_NOTE";

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Field label={t("invoice-detail:header.client")}>
          {invoice.clientOrgId ? (
            <Link to={`/organisations/${invoice.clientOrgId}`} className={`text-sm ${LINK_CLASS}`}>
              {invoice.clientName ?? EMPTY}
            </Link>
          ) : (
            <div className="flex flex-col gap-0.5">
              <span className="text-sm text-amber-700">{t("invoice-detail:header.no_client")}</span>
              {onAttachClient && (
                <button
                  type="button"
                  className="self-start text-xs text-slate-900 underline underline-offset-2 hover:no-underline"
                  onClick={onAttachClient}
                >
                  {t("invoice-detail:header.choose_client")}
                </button>
              )}
            </div>
          )}
        </Field>

        <Field label={t("invoice-detail:header.project")}>
          {invoice.projectId ? (
            <Link to={`/projects/${invoice.projectId}`} className={`text-sm ${LINK_CLASS}`}>
              {invoice.projectTitle ?? EMPTY}
            </Link>
          ) : (
            <span className="text-sm text-slate-900">{EMPTY}</span>
          )}
        </Field>

        <Field label={t("invoice-detail:header.issue_date")}>
          <span className="text-sm text-slate-900">{invoice.issuedAt ? formatDateParis(invoice.issuedAt) : EMPTY}</span>
        </Field>

        <Field label={t("invoice-detail:header.due_date")}>
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-900">{invoice.dueDate ? formatDateParis(invoice.dueDate) : EMPTY}</span>
            {display === "OVERDUE" && (
              <Badge className={INVOICE_STATUS_META.OVERDUE.badge}>{INVOICE_STATUS_META.OVERDUE.label}</Badge>
            )}
          </div>
          {overdueDays > 0 && (
            <span className="text-xs text-red-600">{t("invoice-detail:header.days_late", { count: overdueDays })}</span>
          )}
          {display === "PAID" && (
            <span className="text-xs text-green-700">
              {paidText(invoice)}
            </span>
          )}
          {invoice.autoEmail?.status === "SENT" && (
            <span className="text-xs text-slate-500">
              {invoice.autoEmail.at
                ? t("invoice-detail:header.sent_by_email_on", { date: formatDateParis(invoice.autoEmail.at) })
                : t("invoice-detail:header.sent_by_email")}
            </span>
          )}
          {showReminders && (
            <span className="text-xs text-slate-500">{reminderText(invoice.reminderCount, invoice.lastReminderAt)}</span>
          )}
          {showBank && <BankFreshnessNotice bank={invoice.bank} variant="meta" />}
        </Field>
      </div>

      {display !== "DRAFT" && (invoice.operationCategory || invoice.deliveryAddress) && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {invoice.operationCategory && (
            <Field label={t("invoice-detail:header.category")}>
              <span className="text-sm text-slate-900">{operationCategoryLabel(invoice.operationCategory)}</span>
            </Field>
          )}
          {invoice.deliveryAddress && (
            <Field label={t("invoice-detail:header.delivery")}>
              <span className="text-sm text-slate-900">
                {invoice.deliveryAddress.street}, {invoice.deliveryAddress.postalCode} {invoice.deliveryAddress.city},{" "}
                {invoice.deliveryAddress.country}
              </span>
            </Field>
          )}
        </div>
      )}

      {(commitmentNumber || serviceCode) && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {commitmentNumber && (
            <FrozenReference label={t("invoice-detail:header.commitment")} value={commitmentNumber} />
          )}
          {serviceCode && <FrozenReference label={t("invoice-detail:header.service_code")} value={serviceCode} />}
        </div>
      )}

      {showDeductedOn && (
        <p className="mt-4 text-sm text-slate-700">
          {invoice.citedBy.length === 0 ? (
            t("invoice-detail:header.not_deducted")
          ) : (
            <>
              {t("invoice-detail:header.deducted_on")}{" "}
              {invoice.citedBy.map((cited, index) => (
                <span key={cited.id}>
                  {index > 0 && ", "}
                  <Link to={`/invoices/${cited.id}`} className={LINK_CLASS}>
                    {cited.invoiceNumber ?? t("invoice:status.draft")}
                  </Link>
                </span>
              ))}
            </>
          )}
        </p>
      )}
      {invoice.correctedInvoiceId && (
        <p className="mt-4 text-sm text-slate-700">
          {t("invoice-detail:header.original_invoice")}{" "}
          <Link to={`/invoices/${invoice.correctedInvoiceId}`} className={LINK_CLASS}>
            {invoice.correctedInvoiceNumber ?? EMPTY}
          </Link>
        </p>
      )}
      {invoice.creditNoteId && (
        <p className="mt-4 text-sm text-slate-700">
          {t("invoice-detail:header.credit_note")}{" "}
          <Link to={`/invoices/${invoice.creditNoteId}`} className={LINK_CLASS}>
            {invoice.creditNoteNumber ?? EMPTY}
          </Link>
        </p>
      )}
    </section>
  );
}
