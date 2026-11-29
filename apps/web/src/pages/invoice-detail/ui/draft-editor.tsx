import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  refreshStalePrefilledDueDate,
  type ClientOrgDto,
  type InvoiceDetailDto,
  type OperationCategory,
} from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { toast } from "@/shared/ui/sonner";
import { EU_COUNTRIES } from "@/shared/lib/countries";
import { useUpdateInvoice } from "@/entities/invoice/api";
import {
  alignFreeLineVatRates,
  changedLineVatRates,
  freeLineDraftsFromInvoice,
  freeLinesEqual,
  toFreeLineInputs,
  validateFreeLine,
  type FreeLineDraft,
  type FreeLineErrors,
} from "@/entities/invoice/compose";
import {
  deliveryAddressErrors,
  deliveryAddressFromInvoice,
  formatDateParis,
  isDeliverySectionVisible,
  toDeliveryAddressPayload,
  type DeliveryAddressDraft,
} from "@/entities/invoice/model";
import { ClientOrgEditDialog } from "@/features/client-org-edit/ui/client-org-edit-dialog";
import { FreeLinesEditor } from "@/features/invoice-free-lines/ui/free-lines-editor";
import { commitmentPatch, isCommitmentDirty } from "../lib/chorus-references";
import { OPERATION_CATEGORIES, operationCategoryLabel } from "../lib/operation-category";

// Édition d'un brouillon (D-02) : échéance + lignes libres. Les lignes BUDGET/TIME restent en
// lecture seule dans la table. Les totaux ne sont jamais calculés ici (D-04) : ils viennent du serveur.

const DATE_LENGTH = 10; // YYYY-MM-DD
const DEFAULT_CATEGORY: OperationCategory = "SERVICES";
const COMMITMENT_MAX_LENGTH = 100; // aligné sur INVOICE_COMMITMENT_MAX_LENGTH de l'API (07-14)
export const OPERATION_CATEGORY_SELECT_ID = "invoice-operation-category";
export const DRAFT_LINES_ID = "draft-lines";

interface DraftEditorProps {
  invoice: InvoiceDetailDto;
  vatEdits: Readonly<Record<string, number>>;
  defaultVat: number;
  vatLocked: boolean;
  // Drapeau serveur (D-16) : le web n'ajoute aucune règle d'exigence ou d'exemption.
  dueDateRequired: boolean;
  isDeposit: boolean;
  // Client déjà résolu par la page (aucune requête de plus) : décide si les références Chorus Pro s'affichent (D-15).
  client: ClientOrgDto | null;
}

// Aide de l'échéance (UI-SPEC S6) : exigée, ou exemptée (acompte payé, net nul). Clés littérales pour les gardes i18n.
function dueDateHelp(t: TFunction, required: boolean, isDeposit: boolean): string {
  if (required) return t("invoice-detail:draft.due_date_help");
  return isDeposit ? t("invoice-detail:draft.due_date_help_paid_deposit") : t("invoice-detail:draft.due_date_help_zero");
}

function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, DATE_LENGTH) : "";
}

export function DraftEditor({
  invoice,
  vatEdits,
  defaultVat,
  vatLocked,
  dueDateRequired,
  isDeposit,
  client,
}: DraftEditorProps) {
  const { t } = useTranslation();
  const updateInvoice = useUpdateInvoice(invoice.id);
  const [dueDate, setDueDate] = useState(() => toDateInput(invoice.dueDate));
  const [clientEditOpen, setClientEditOpen] = useState(false);
  const [commitment, setCommitment] = useState(invoice.commitmentNumber ?? "");
  const [lines, setLines] = useState<FreeLineDraft[]>(() => freeLineDraftsFromInvoice(invoice.lines));
  const [errors, setErrors] = useState<Record<string, FreeLineErrors>>({});
  const [category, setCategory] = useState<OperationCategory>(invoice.operationCategory ?? DEFAULT_CATEGORY);
  const [delivery, setDelivery] = useState<DeliveryAddressDraft>(() =>
    deliveryAddressFromInvoice(invoice.deliveryAddress),
  );
  const [deliveryErrors, setDeliveryErrors] = useState<ReturnType<typeof deliveryAddressErrors>>({});

  // Resynchronisation sur la réponse serveur (enregistrement, refetch) : l'état initial change aussi.
  useEffect(() => {
    setDueDate(toDateInput(invoice.dueDate));
    setCommitment(invoice.commitmentNumber ?? "");
    setLines(freeLineDraftsFromInvoice(invoice.lines));
    setErrors({});
    setCategory(invoice.operationCategory ?? DEFAULT_CATEGORY);
    setDelivery(deliveryAddressFromInvoice(invoice.deliveryAddress));
    setDeliveryErrors({});
    // Dépend de `updatedAt` seul : toute réponse serveur le fait évoluer.
  }, [invoice.updatedAt]);

  // Le taux org peut arriver après le montage : seules les lignes ajoutées non touchées le suivent (WR-02, D-22).
  useEffect(() => {
    setLines((current) => alignFreeLineVatRates(current, defaultVat));
  }, [defaultVat]);

  const countryOptions = EU_COUNTRIES.some((c) => c.code === delivery.country)
    ? EU_COUNTRIES
    : [...EU_COUNTRIES, { code: delivery.country, label: delivery.country }];

  const initialLines = freeLineDraftsFromInvoice(invoice.lines);
  const lineVatRates = changedLineVatRates(invoice.lines, vatEdits);
  const savedDelivery = deliveryAddressFromInvoice(invoice.deliveryAddress);
  const deliveryChanged =
    isDeliverySectionVisible(category) &&
    (["street", "postalCode", "city", "country"] as const).some((k) => delivery[k] !== savedDelivery[k]);
  const isPublicClient = client?.isPublicEntity === true;
  // WR-01 : tant que l'owner ne touche pas au préremplissage, l'émission le recalcule sur le jour d'émission (même
  // règle partagée que la garde API et la checklist) : on montre la date qui sera figée, pas seulement celle stockée.
  const issueDueDate =
    invoice.dueDate !== null && dueDate === toDateInput(invoice.dueDate)
      ? refreshStalePrefilledDueDate(new Date(invoice.createdAt), new Date(invoice.dueDate), new Date())
      : null;
  const isDirty =
    dueDate !== toDateInput(invoice.dueDate) ||
    isCommitmentDirty(isPublicClient, commitment, invoice.commitmentNumber) ||
    !freeLinesEqual(lines, initialLines) ||
    lineVatRates.length > 0 ||
    category !== (invoice.operationCategory ?? DEFAULT_CATEGORY) ||
    deliveryChanged;

  const handleLinesChange = (next: FreeLineDraft[]) => {
    setLines(next);
    setErrors({});
  };

  const handleSave = () => {
    const nextErrors: Record<string, FreeLineErrors> = {};
    for (const line of lines) {
      const lineErrors = validateFreeLine(line);
      if (Object.keys(lineErrors).length > 0) nextErrors[line.key] = lineErrors;
    }
    setErrors(nextErrors);
    const nextDeliveryErrors = isDeliverySectionVisible(category) ? deliveryAddressErrors(delivery) : {};
    setDeliveryErrors(nextDeliveryErrors);
    if (Object.keys(nextErrors).length > 0 || Object.keys(nextDeliveryErrors).length > 0) return;

    updateInvoice.mutate(
      {
        dueDate: dueDate ? `${dueDate}T00:00:00.000Z` : null,
        ...commitmentPatch(isPublicClient, commitment),
        freeLines: toFreeLineInputs(lines),
        operationCategory: category,
        deliveryAddress: toDeliveryAddressPayload(category, delivery),
        ...(lineVatRates.length > 0 ? { lineVatRates } : {}),
      },
      {
        onSuccess: (saved) => {
          setDueDate(toDateInput(saved.dueDate));
          setCommitment(saved.commitmentNumber ?? "");
          setLines(freeLineDraftsFromInvoice(saved.lines));
          toast.success(t("invoice-detail:draft.saved"));
        },
        onError: () => toast.error(t("invoice-detail:draft.save_error")),
      },
    );
  };

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4" aria-busy={updateInvoice.isPending}>
      <h2 className="mb-3 text-base font-semibold text-slate-900">{t("invoice-detail:draft.title")}</h2>

      <div className="mb-4 flex flex-col">
        <Label htmlFor={OPERATION_CATEGORY_SELECT_ID} className="mb-1.5">
          {t("invoice-detail:draft.category_label")}
        </Label>
        <Select
          value={category}
          onValueChange={(value) => setCategory(value as OperationCategory)}
          disabled={updateInvoice.isPending}
        >
          <SelectTrigger
            id={OPERATION_CATEGORY_SELECT_ID}
            className="h-10 max-w-xs"
            aria-describedby="operation-category-help"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {OPERATION_CATEGORIES.map((value) => (
              <SelectItem key={value} value={value}>
                {operationCategoryLabel(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id="operation-category-help" className="mt-1 text-xs text-slate-500">
          {t("invoice-detail:draft.category_help")}
        </p>
      </div>

      {isDeliverySectionVisible(category) && (
        <fieldset className="mb-4 flex flex-col gap-3" disabled={updateInvoice.isPending}>
          <legend className="text-sm font-semibold text-slate-900">{t("invoice-detail:draft.delivery_legend")}</legend>
          <p className="text-xs text-slate-500">
            {t("invoice-detail:draft.delivery_help")}
          </p>
          <div className="flex flex-col">
            <Label htmlFor="delivery-street" className="mb-1.5">
              {t("invoice-detail:draft.street")}
            </Label>
            <Input
              id="delivery-street"
              value={delivery.street}
              aria-invalid={deliveryErrors.address ? "true" : undefined}
              aria-describedby={deliveryErrors.address ? "delivery-address-error" : undefined}
              onChange={(e) => setDelivery({ ...delivery, street: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col">
              <Label htmlFor="delivery-postal-code" className="mb-1.5">
                {t("invoice-detail:draft.postal_code")}
              </Label>
              <Input
                id="delivery-postal-code"
                value={delivery.postalCode}
                aria-invalid={deliveryErrors.address ? "true" : undefined}
                aria-describedby={deliveryErrors.address ? "delivery-address-error" : undefined}
                onChange={(e) => setDelivery({ ...delivery, postalCode: e.target.value })}
              />
            </div>
            <div className="flex flex-col">
              <Label htmlFor="delivery-city" className="mb-1.5">
                {t("invoice-detail:draft.city")}
              </Label>
              <Input
                id="delivery-city"
                value={delivery.city}
                aria-invalid={deliveryErrors.address ? "true" : undefined}
                aria-describedby={deliveryErrors.address ? "delivery-address-error" : undefined}
                onChange={(e) => setDelivery({ ...delivery, city: e.target.value })}
              />
            </div>
          </div>
          {deliveryErrors.address && (
            <p id="delivery-address-error" role="alert" className="text-xs text-red-600">
              {deliveryErrors.address}
            </p>
          )}
          <div className="flex flex-col">
            <Label htmlFor="delivery-country" className="mb-1.5">
              {t("invoice-detail:draft.country")}
            </Label>
            <Select value={delivery.country} onValueChange={(value) => setDelivery({ ...delivery, country: value })}>
              <SelectTrigger
                id="delivery-country"
                className="max-w-xs"
                aria-invalid={deliveryErrors.country ? "true" : undefined}
                aria-describedby={deliveryErrors.country ? "delivery-country-error" : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {countryOptions.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.code} · {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {deliveryErrors.country && (
              <p id="delivery-country-error" role="alert" className="mt-1 text-xs text-red-600">
                {deliveryErrors.country}
              </p>
            )}
          </div>
        </fieldset>
      )}

      <div className="mb-4 flex w-56 flex-col">
        <Label htmlFor="draft-due-date" className="mb-1.5">
          {t("invoice-detail:draft.due_date")}
        </Label>
        <Input
          id="draft-due-date"
          type="date"
          value={dueDate}
          required={dueDateRequired}
          aria-required={dueDateRequired ? "true" : undefined}
          aria-describedby={issueDueDate ? "draft-due-date-help draft-due-date-refresh" : "draft-due-date-help"}
          disabled={updateInvoice.isPending}
          onChange={(e) => setDueDate(e.target.value)}
        />
        <p id="draft-due-date-help" className="mt-1 text-xs text-slate-500">
          {dueDateHelp(t, dueDateRequired, isDeposit)}
        </p>
        {issueDueDate && (
          <p id="draft-due-date-refresh" className="mt-1 text-xs text-slate-500">
            {t("invoice-detail:draft.due_date_refresh", { date: formatDateParis(issueDueDate.toISOString()) })}
          </p>
        )}
      </div>

      {isPublicClient && (
        <div className="mb-4 flex w-full max-w-xs flex-col">
          <Label htmlFor="draft-commitment-number" className="mb-1.5">
            {t("invoice-detail:draft.commitment_label")}
          </Label>
          <Input
            id="draft-commitment-number"
            className="font-mono"
            maxLength={COMMITMENT_MAX_LENGTH}
            value={commitment}
            aria-describedby="draft-commitment-number-help"
            disabled={updateInvoice.isPending}
            onChange={(e) => setCommitment(e.target.value)}
          />
          <p id="draft-commitment-number-help" className="mt-1 text-xs text-slate-500">
            {t("invoice-detail:draft.commitment_help")}
          </p>
        </div>
      )}

      {isPublicClient && client && (
        <div className="mb-4 flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-semibold text-slate-900">{t("invoice-detail:draft.service_code_label")}</span>
          {client.serviceCode ? (
            <span className="min-w-0 break-all font-mono text-xs text-slate-900">{client.serviceCode}</span>
          ) : (
            <span className="text-xs text-slate-400">{t("einvoicing:public.not_set")}</span>
          )}
          <p className="text-xs text-slate-500">{t("invoice-detail:draft.service_code_help")}</p>
          <button
            type="button"
            className="self-start text-xs text-slate-900 underline underline-offset-2 hover:no-underline"
            onClick={() => setClientEditOpen(true)}
          >
            {t("legal:missing.edit_client")}
          </button>
          <ClientOrgEditDialog open={clientEditOpen} onOpenChange={setClientEditOpen} clientOrg={client} />
        </div>
      )}

      {/* Cible du bouton « Modifier les lignes » de la checklist (focusTargetId("lines")). */}
      <div id={DRAFT_LINES_ID} tabIndex={-1}>
        <FreeLinesEditor
          lines={lines}
          onChange={handleLinesChange}
          errors={errors}
          defaultVat={defaultVat}
          vatLocked={vatLocked}
          disabled={updateInvoice.isPending}
        />
      </div>

      <div className="mt-4">
        <Button variant="outline" disabled={!isDirty || updateInvoice.isPending} onClick={handleSave}>
          {updateInvoice.isPending ? t("invoice-detail:draft.saving") : t("invoice-detail:draft.save")}
        </Button>
      </div>
    </section>
  );
}
