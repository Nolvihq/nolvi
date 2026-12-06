import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { parisToday, refreshStalePrefilledDueDate, type InvoiceDetailDto, type MissingLegalField } from "@nolvi/shared";
import { Link, useLocation, useParams } from "react-router-dom";
import { AlertTriangle, ChevronLeft, X } from "lucide-react";
import { ApiError } from "@/shared/api/client";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { Badge } from "@/shared/ui/badge";
import { PageError } from "@/shared/ui/page-states";
import { Skeleton } from "@/shared/ui/skeleton";
import { useInvoice } from "@/entities/invoice/api";
import { canEditFreeLineVatRate, canEditLineVatRate, orgDefaultVatRate, hasLegacyDeductionLines } from "@/entities/invoice/compose";
import {
  canCorrectDepositRate,
  computeLegalChecklist,
  deriveInvoiceDisplayStatus,
  focusTargetId,
  invoiceActionFlags,
  invoiceTitle,
  isFullyCoveredByDeposits,
  roundingGapNote,
  type FocusTarget,
  type InvoiceActionFlags,
} from "@/entities/invoice/model";
import { INVOICE_STATUS_META } from "@/entities/invoice/status";
import { useOrgLegalIdentity, type OrgLegalIdentity } from "@/entities/legal/api";
import { useClientOrgs } from "@/entities/client-org/api";
import type { ClientOrg } from "@/entities/client-org/model";
import { AttachClientDialog } from "@/features/invoice-issue/ui/attach-client-dialog";
import { DeliveryNotice } from "./delivery-notice";
import { DepositLockNotice } from "./deposit-lock-notice";
import { DepositRateEditor } from "./deposit-rate-editor";
import { DraftEditor } from "./draft-editor";
import { FacturxStatusCard } from "./facturx-status";
import { InvoiceActions } from "./invoice-actions";
import { InvoiceMeta } from "./invoice-header";
import { InvoiceLinesTable } from "./invoice-lines-table";
import { LegalChecklist } from "./legal-checklist";
import { PublicBuyerNotice } from "./public-buyer-notice";
import { RefundCard } from "./refund-card";
import { RefundPointer } from "./refund-pointer";
import { TransmissionCard } from "./transmission-card";

// Page /invoices/:id (D-04) : tout le cycle de vie se pilote ici. Émission / suppression : checklist légale
// + InvoiceActions ; avoir / lien / relance (plan 11) s'ajoutent dans InvoiceActions.

const DEPOSIT_BADGE_CLASS = "bg-slate-100 text-slate-700";

interface IgnoredNoticeProps {
  count: number;
  onDismiss: () => void;
}

function IgnoredNotice({ count, onDismiss }: IgnoredNoticeProps) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="mb-6 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="flex-1">{t("invoice-detail:page.ignored", { count })}</p>
      <button type="button" aria-label={t("common:actions.close")} className="shrink-0" onClick={onDismiss}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function BackLink() {
  const { t } = useTranslation();
  return (
    <Link to="/invoices" className="mb-4 inline-flex items-center text-sm text-slate-500 hover:text-slate-900">
      <ChevronLeft className="h-4 w-4" />
      {t("invoice-detail:page.back")}
    </Link>
  );
}

// Checklist d'un brouillon : même règle partagée que la garde d'émission de l'API (D-06, D-08).
// Les drapeaux (transmissionRulesApply, dueDateRequired) viennent du serveur : le web n'ajoute aucune règle.
// U-08 : la clé operationCategory n'est passée que hors acompte, pour qu'un brouillon d'acompte n'ait pas d'item fantôme.
export function computeDraftChecklist(
  invoice: InvoiceDetailDto,
  legal: OrgLegalIdentity | null,
  client: ClientOrg | null,
  isDeposit: boolean,
  now: Date,
): MissingLegalField[] {
  // WR-01 : même échéance que celle figée à l'émission (un préremplissage périmé suit le jour d'émission).
  const refreshedDueDate =
    invoice.dueDate === null
      ? null
      : refreshStalePrefilledDueDate(new Date(invoice.createdAt), new Date(invoice.dueDate), now);
  return computeLegalChecklist(
    legal,
    client,
    {
      lineCount: invoice.lines.length,
      dueDate: refreshedDueDate?.toISOString() ?? invoice.dueDate,
      requireDueDate: invoice.dueDateRequired,
      ...(isDeposit ? {} : { operationCategory: invoice.operationCategory }),
    },
    { transmissionRules: invoice.transmissionRulesApply, today: parisToday(now) },
  );
}

export function InvoiceDetailPage() {
  const { t } = useTranslation();
  const { id = "" } = useParams<{ id: string }>();
  const location = useLocation();
  const { data: invoice, isPending, error, refetch } = useInvoice(id);
  const { role, isOwner } = useActiveRole();
  const { data: legal } = useOrgLegalIdentity();
  const { data: clients } = useClientOrgs();
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  // Taux de TVA modifiés par ligne (D-07), remontés ici pour la table et le DraftEditor.
  const [vatEdits, setVatEdits] = useState<Record<string, number>>({});

  // Réinitialisé à chaque réponse serveur (enregistrement, refetch).
  useEffect(() => {
    setVatEdits({});
  }, [invoice?.updatedAt]);

  const ignoredCount = (location.state as { ignoredCount?: number } | null)?.ignoredCount ?? 0;

  if (isPending) {
    return (
      <div>
        <Skeleton className="mb-4 h-4 w-24" />
        <Skeleton className="mb-6 h-8 w-72" />
        <Skeleton className="mb-6 h-24 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error instanceof ApiError && error.status === 404) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-sm font-semibold text-slate-900">{t("invoice-detail:page.not_found_title")}</p>
        <p className="text-sm text-slate-500">{t("invoice-detail:page.not_found_body")}</p>
        <Link to="/invoices" className="text-sm text-slate-900 underline-offset-2 hover:underline">
          {t("invoice-detail:page.not_found_back")}
        </Link>
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <PageError
        onRetry={() => refetch()}
        heading={t("invoice-detail:page.load_error")}
        retryLabel={t("invoice-detail:page.retry_load")}
      />
    );
  }

  const isDraft = invoice.status === "DRAFT" && invoice.docType !== "CREDIT_NOTE";
  const client = clients?.find((c) => c.id === invoice.clientOrgId) ?? null;
  const isDeposit = invoice.isDeposit && invoice.docType === "INVOICE";
  // U-08 : la catégorie d'un brouillon d'acompte n'est pas modifiable (D-06), elle n'entre pas dans la checklist.
  const missing = isDraft
    ? computeDraftChecklist(invoice, legal ?? null, client, isDeposit, new Date())
    : computeLegalChecklist(legal ?? null, client);
  // Fail-closed : tant que l'identité vendeur ou la liste des clients n'est pas chargée (ou en erreur),
  // l'émission reste bloquée. Le serveur reste l'autorité (garde d'identité légale, 400).
  const legalReady = legal !== undefined && clients !== undefined;
  const baseFlags = invoiceActionFlags(
    { ...invoice, hasCreditNote: invoice.creditNoteId !== null, isDeposit, citedCount: invoice.citedBy.length },
    role,
    missing,
  );
  const flags: InvoiceActionFlags =
    legalReady || !baseFlags.issueEnabled
      ? baseFlags
      : { ...baseFlags, issueEnabled: false, issueDisabledReason: "legal" };
  const statusMeta = INVOICE_STATUS_META[deriveInvoiceDisplayStatus(invoice)];
  const rateEditable = canCorrectDepositRate(invoice, role, legal?.vatRegime ?? null);

  const onFocusTarget = (target: FocusTarget) => {
    const el = document.getElementById(focusTargetId(target));
    el?.focus();
    el?.scrollIntoView({ block: "center" });
  };
  const onVatChange = (lineId: string, rate: number) => setVatEdits((prev) => ({ ...prev, [lineId]: rate }));
  const onVatChangeAllTime = (rate: number) => {
    const hasDeduction = hasLegacyDeductionLines(invoice.lines, invoice.docType);
    const timeIds = invoice.lines
      .filter(
        (l) => l.sourceType === "TIME" && canEditLineVatRate(l, invoice.docType, invoice.status, "NORMAL", hasDeduction),
      )
      .map((l) => l.id);
    setVatEdits((prev) => ({ ...prev, ...Object.fromEntries(timeIds.map((lineId) => [lineId, rate])) }));
  };
  const linesEdit = flags.canEditDraft
    ? {
        docType: invoice.docType,
        status: invoice.status,
        vatRegime: legal?.vatRegime ?? null,
        vatEdits,
        onVatChange,
        onVatChangeAllTime,
      }
    : undefined;

  return (
    <div>
      <BackLink />

      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">{invoiceTitle(invoice)}</h1>
          <div className="flex items-center gap-2">
            <Badge className={statusMeta.badge}>{statusMeta.label}</Badge>
            {isDeposit && <Badge className={DEPOSIT_BADGE_CLASS}>{t("invoice-detail:page.deposit_badge")}</Badge>}
          </div>
        </div>
        <InvoiceActions invoice={invoice} flags={flags} client={client} isOwner={isOwner} />
      </header>

      {ignoredCount > 0 && !noticeDismissed && (
        <IgnoredNotice count={ignoredCount} onDismiss={() => setNoticeDismissed(true)} />
      )}

      <InvoiceMeta invoice={invoice} onAttachClient={flags.canAttachClient ? () => setAttachOpen(true) : undefined} />

      <TransmissionCard invoice={invoice} flags={flags} isOwner={isOwner} client={client} />

      <RefundPointer invoice={invoice} />

      {invoice.docType === "CREDIT_NOTE" && (
        <RefundCard
          creditNoteId={invoice.id}
          creditNoteNumber={invoice.invoiceNumber ?? ""}
          creditNoteIssuedAt={invoice.issuedAt}
          enabled={invoice.status !== "DRAFT"}
          isOwner={isOwner}
        />
      )}

      {isDraft && isDeposit && <DepositLockNotice collectedAt={invoice.collectedAt} rateEditable={rateEditable} />}
      {rateEditable && <DepositRateEditor invoiceId={invoice.id} lines={invoice.lines} />}
      {isDeposit && !isDraft && <DeliveryNotice autoEmail={invoice.autoEmail} />}

      {isDraft && <PublicBuyerNotice mode={invoice.publicRoutingMode} />}

      {isDraft && legalReady && (
        <LegalChecklist
          missing={missing}
          isOwner={isOwner}
          client={client}
          onAttachClient={() => setAttachOpen(true)}
          onFocusTarget={flags.canEditDraft ? onFocusTarget : undefined}
        />
      )}
      {isDraft && !legalReady && <Skeleton className="mb-6 h-24 w-full" />}

      <InvoiceLinesTable
        lines={invoice.lines}
        totals={invoice}
        docType={invoice.docType}
        edit={linesEdit}
        fullyCovered={isFullyCoveredByDeposits(invoice)}
        roundingNote={roundingGapNote(invoice.roundingGapCents, invoice.collectedAmountTtc)}
      />

      {flags.canEditDraft && (
        <DraftEditor
          invoice={invoice}
          vatEdits={vatEdits}
          defaultVat={orgDefaultVatRate(legal)}
          vatLocked={!canEditFreeLineVatRate(legal)}
          dueDateRequired={invoice.dueDateRequired}
          isDeposit={isDeposit}
          client={client}
        />
      )}

      <FacturxStatusCard invoice={invoice} isOwner={isOwner} />

      {flags.canAttachClient && <AttachClientDialog invoiceId={invoice.id} open={attachOpen} onOpenChange={setAttachOpen} />}
    </div>
  );
}
