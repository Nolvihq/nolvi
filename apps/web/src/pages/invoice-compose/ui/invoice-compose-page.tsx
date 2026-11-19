import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { INVOICE_ERROR_CODE, type DepositRef } from "@kessel/shared";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { PageError } from "@/shared/ui/page-states";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { useClientOrgs } from "@/entities/client-org/api";
import { useAvailableDeposits, useCreateInvoice, useInvoices } from "@/entities/invoice/api";
import { AVAILABLE_DEPOSITS_KEY, INVOICES_KEY } from "@/entities/invoice/keys";
import { apiErrorCode, conflictInvoiceId, mutationErrorMessage } from "@/entities/invoice/model";
import {
  LEGAL_IDENTITY_UNAVAILABLE_MESSAGE,
  SELECTION_REQUIRED_MESSAGE,
  buildCreateInvoiceInput,
  alignFreeLineVatRates,
  canEditFreeLineVatRate,
  countIgnoredTimeEntries,
  orgDefaultVatRate,
  resolveDepositChecked,
  findBudgetInvoice,
  depositRefKey,
  hasSelection,
  isFreeLineVatRateUnknown,
  validateFreeLine,
  type ComposeSelection,
  type FreeLineDraft,
  type FreeLineErrors,
} from "@/entities/invoice/compose";
import { useOrgLegalIdentity } from "@/entities/legal/api";
import { useProject } from "@/entities/project/api";
import { FreeLinesEditor } from "@/features/invoice-free-lines/ui/free-lines-editor";
import { BudgetSection } from "./budget-section";
import { DepositsSection } from "./deposits-section";
import { TimeSection } from "./time-section";

// Page /invoices/new (D-02) : un seul écran, trois sections incluables. Le serveur reste l'autorité
// sur les totaux et sur l'éligibilité du temps (claim « bill-what-you-can »), l'UI lit le résultat réel.

const CREATE_ERROR_MESSAGE = "Impossible de créer le brouillon. Réessayez.";
const BUDGET_ALREADY_BILLED_MESSAGE = "Le budget de ce projet est déjà facturé.";
const UNAVAILABLE_DEPOSIT_MESSAGE = "Un acompte sélectionné n'est plus disponible. La liste a été actualisée.";
const DEPOSITS_NOT_LOADED_MESSAGE = "Le brouillon ne peut pas être créé tant que les acomptes ne sont pas chargés.";
const VIEW_INVOICE_LABEL = "Voir la facture";
const FOREIGN_ENTRIES_MESSAGE =
  "Certaines saisies n'appartiennent pas au projet de cette facture. Rechargez la page puis réessayez.";
const HTTP_BAD_REQUEST = 400;
const TOTALS_HELP ="Les totaux HT, TVA et TTC sont calculés par le serveur à l'émission.";

function newFreeLine(vatRate: number): FreeLineDraft {
  return { key: crypto.randomUUID(), description: "", quantity: "1", unitPrice: "", vatRate, vatTouched: false };
}

function pluralElements(count: number): string {
  return `${count} ${count === 1 ? "élément sélectionné" : "éléments sélectionnés"}`;
}

function ignoredMessage(count: number): string {
  return `Brouillon créé. ${count} saisie(s) déjà facturée(s) ailleurs ont été ignorées.`;
}

export function InvoiceComposePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const projectId = searchParams.get("projectId") ?? "";
  const queryClientOrgId = searchParams.get("clientOrgId");

  const { data: project, isPending: projectPending, isError: projectError, refetch } = useProject(projectId);
  const { data: clients = [] } = useClientOrgs();
  const { data: legal, isError: legalError } = useOrgLegalIdentity();
  const createInvoice = useCreateInvoice();
  const queryClient = useQueryClient();
  const { data: projectInvoices } = useInvoices(projectId ? { projectId } : undefined);
  const existingBudgetInvoice = projectId ? findBudgetInvoice(projectInvoices ?? []) : null;
  const {
    data: availableDeposits = [],
    isPending: depositsPending,
    isError: depositsError,
    refetch: refetchDeposits,
  } = useAvailableDeposits(projectId !== "" ? projectId : null);

  const defaultVat = orgDefaultVatRate(legal);
  const freeLineVatLocked = !canEditFreeLineVatRate(legal);
  const hasProject = projectId !== "";

  const [chosenClientId, setChosenClientId] = useState("");
  const [includeBudget, setIncludeBudget] = useState(false);
  const [includeTime, setIncludeTime] = useState(true);
  const [selectedTimeIds, setSelectedTimeIds] = useState<string[]>([]);
  const [freeLines, setFreeLines] = useState<FreeLineDraft[]>(() => (hasProject ? [] : [newFreeLine(defaultVat)]));
  const [freeLineErrors, setFreeLineErrors] = useState<Record<string, FreeLineErrors>>({});
  const [submitted, setSubmitted] = useState(false);
  // D-09 : une case touchée ne suit plus le budget ; Map recréée à chaque changement, jamais mutée.
  const [touchedDeposits, setTouchedDeposits] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const vatRateUnknown = isFreeLineVatRateUnknown(legal, freeLines);

  // D-09 : budget déjà facturé → la case est verrouillée, on ne l'envoie jamais.
  const budgetLocked = existingBudgetInvoice !== null;
  useEffect(() => {
    if (budgetLocked) setIncludeBudget(false);
  }, [budgetLocked]);

  // Le taux org arrive de façon asynchrone ; toute ligne dont le champ TVA n'a pas été touché le suit,
  // description saisie ou non (WR-02, D-22).
  useEffect(() => {
    setFreeLines((lines) => alignFreeLineVatRates(lines, defaultVat));
  }, [defaultVat]);

  const knownClientId = queryClientOrgId ?? project?.clientOrgId ?? null;
  const effectiveClientId = knownClientId ?? (chosenClientId !== "" ? chosenClientId : null);
  const clientName = clients.find((c) => c.id === effectiveClientId)?.name ?? null;
  const budgetLines = project?.budgetSnapshot?.lines ?? [];

  const depositsBlocking = hasProject && (depositsPending || depositsError);
  const depositRefs: DepositRef[] = hasProject
    ? availableDeposits
        .filter((deposit) => resolveDepositChecked(deposit.ref, includeBudget, touchedDeposits))
        .map((deposit) => deposit.ref)
    : [];

  const handleDepositToggle = (ref: DepositRef, checked: boolean) => {
    setTouchedDeposits((previous) => new Map(previous).set(depositRefKey(ref), checked));
  };

  const selection: ComposeSelection = {
    projectId: hasProject ? projectId : null,
    clientOrgId: effectiveClientId,
    includeBudget: hasProject && includeBudget,
    timeEntryIds: hasProject && includeTime ? selectedTimeIds : [],
    freeLines,
    depositRefs,
  };
  const selectedCount =
    (selection.includeBudget ? budgetLines.length : 0) + selection.timeEntryIds.length + freeLines.length;
  const showSelectionError = submitted && !hasSelection(selection);

  const handleFreeLinesChange = (next: FreeLineDraft[]) => {
    setFreeLines(next);
    setFreeLineErrors({});
  };

  const handleCancel = () => {
    if (location.key !== "default") navigate(-1);
    else navigate("/invoices");
  };

  const handleSubmit = () => {
    setSubmitted(true);
    if (vatRateUnknown) return;
    const errors: Record<string, FreeLineErrors> = {};
    for (const line of freeLines) {
      const lineErrors = validateFreeLine(line);
      if (Object.keys(lineErrors).length > 0) errors[line.key] = lineErrors;
    }
    setFreeLineErrors(errors);
    if (Object.keys(errors).length > 0 || !hasSelection(selection)) return;

    const sentTimeIds = selection.timeEntryIds;
    createInvoice.mutate(buildCreateInvoiceInput(selection), {
      onSuccess: (created) => {
        const ignored = countIgnoredTimeEntries(sentTimeIds, created);
        toast.success(ignored === 0 ? "Brouillon créé." : ignoredMessage(ignored));
        navigate(`/invoices/${created.id}`, { state: { ignoredCount: ignored } });
      },
      onError: (error) => {
        const code = apiErrorCode(error);
        if (code === INVOICE_ERROR_CODE.BUDGET_ALREADY_BILLED) {
          setIncludeBudget(false);
          void queryClient.invalidateQueries({ queryKey: INVOICES_KEY });
          const existingId = conflictInvoiceId(error);
          toast.error(
            BUDGET_ALREADY_BILLED_MESSAGE,
            existingId
              ? { action: { label: VIEW_INVOICE_LABEL, onClick: () => navigate(`/invoices/${existingId}`) } }
              : undefined,
          );
          return;
        }
        if (code === INVOICE_ERROR_CODE.DEPOSIT_UNAVAILABLE) {
          void queryClient.invalidateQueries({ queryKey: AVAILABLE_DEPOSITS_KEY });
          toast.error(UNAVAILABLE_DEPOSIT_MESSAGE);
          return;
        }
        toast.error(
          mutationErrorMessage(error, { [HTTP_BAD_REQUEST]: FOREIGN_ENTRIES_MESSAGE }, CREATE_ERROR_MESSAGE),
        );
      },
    });
  };

  if (hasProject && projectError) {
    return <PageError onRetry={() => refetch()} heading="Impossible de charger le projet." />;
  }

  const contextParts = [
    clientName ? `Client : ${clientName}` : null,
    project ? `Projet : ${project.title}` : null,
  ].filter((part): part is string => part !== null);

  return (
    <div>
      <h1 className="mb-1 text-xl font-semibold text-slate-900">Nouvelle facture</h1>
      {contextParts.length > 0 && <p className="mb-6 text-xs text-slate-500">{contextParts.join(" · ")}</p>}

      {knownClientId === null && (
        <div className="mb-6 flex w-72 flex-col">
          <Label htmlFor="compose-client" className="mb-1.5">
            Client
          </Label>
          <Select value={chosenClientId} onValueChange={setChosenClientId}>
            <SelectTrigger id="compose-client">
              <SelectValue placeholder="Choisir un client" />
            </SelectTrigger>
            <SelectContent>
              {clients.map((client) => (
                <SelectItem key={client.id} value={client.id}>
                  {client.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {hasProject && projectPending ? (
        <Skeleton className="mb-6 h-24 w-full" />
      ) : (
        hasProject && (
          <>
            <BudgetSection
              lines={budgetLines}
              included={includeBudget}
              onIncludedChange={setIncludeBudget}
              existingBudgetInvoice={existingBudgetInvoice}
              hasAvailableDeposits={availableDeposits.length > 0}
            />
            <DepositsSection
              deposits={availableDeposits}
              isPending={depositsPending}
              isError={depositsError}
              onRetry={() => void refetchDeposits()}
              includeBudget={includeBudget}
              touched={touchedDeposits}
              onToggle={handleDepositToggle}
              disabled={createInvoice.isPending}
            />
            <TimeSection
              projectId={projectId}
              included={includeTime}
              onIncludedChange={setIncludeTime}
              selectedIds={selectedTimeIds}
              onSelectedChange={setSelectedTimeIds}
            />
          </>
        )
      )}

      <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-base font-semibold text-slate-900">Lignes libres</h2>
        <FreeLinesEditor
          lines={freeLines}
          onChange={handleFreeLinesChange}
          errors={freeLineErrors}
          defaultVat={defaultVat}
          vatLocked={freeLineVatLocked}
          disabled={createInvoice.isPending}
        />
      </section>

      <div className="sticky bottom-0 border-t border-slate-200 bg-white px-4 py-2" aria-busy={createInvoice.isPending}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-slate-700">{pluralElements(selectedCount)}</p>
            <p className="text-xs text-slate-500">{TOTALS_HELP}</p>
            {showSelectionError && <p className="text-xs text-red-600">{SELECTION_REQUIRED_MESSAGE}</p>}
            {hasProject && depositsError && (
              <p role="alert" className="text-xs text-red-600">
                {DEPOSITS_NOT_LOADED_MESSAGE}
              </p>
            )}
            {vatRateUnknown && legalError && (
              <p role="alert" className="text-xs text-red-600">
                {LEGAL_IDENTITY_UNAVAILABLE_MESSAGE}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={createInvoice.isPending} onClick={handleCancel}>
              Annuler la création
            </Button>
            <Button
              disabled={createInvoice.isPending || (hasProject && projectPending) || depositsBlocking || vatRateUnknown}
              onClick={handleSubmit}
            >
              {createInvoice.isPending ? "Création…" : "Créer le brouillon"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
