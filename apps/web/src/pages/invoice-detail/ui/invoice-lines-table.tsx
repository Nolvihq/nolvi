import type { InvoiceDocType, InvoiceLineDto, InvoiceStatus } from "@kessel/shared";
import { EM_DASH, formatEur } from "@/shared/lib/format-eur";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { canEditLineVatRate, hasLegacyDeductionLines, VAT_RATE_OPTIONS } from "@/entities/invoice/compose";
import {
  formatQuantity,
  formatVatRate,
  isDepositDeductionLine,
  lineOriginLabel,
  lineTotalHt,
} from "@/entities/invoice/model";

// Lignes + panneau de totaux (D-04). Les totaux viennent du serveur ; seul le Total HT de ligne est
// calculé ici (quantité x PU, centimes entiers) pour l'affichage, sans TVA.
// Mode édition (brouillon, D-07) : TVA par ligne en Select ; l'état des taux modifiés vit dans la page.

interface InvoiceTotals {
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
}

export interface InvoiceLinesEdit {
  docType: InvoiceDocType;
  status: InvoiceStatus;
  vatRegime: string | null;
  vatEdits: Readonly<Record<string, number>>;
  onVatChange: (lineId: string, rate: number) => void;
  onVatChangeAllTime: (rate: number) => void;
}

interface InvoiceLinesTableProps {
  lines: readonly InvoiceLineDto[];
  totals: InvoiceTotals;
  /** Type du document : un avoir ne porte jamais de reprise (D-18). INVOICE par défaut. */
  docType?: InvoiceDocType;
  edit?: InvoiceLinesEdit;
  /** D-11 : net à payer nul grâce aux acomptes déduits (facture émise). */
  fullyCovered?: boolean;
  /** D-23 : note d'écart d'arrondi, sous les totaux ; absente sans écart. */
  roundingNote?: string | null;
}

const NUM_CELL = "text-right tabular-nums";
const PENDING_TOTALS_NOTE = "Les totaux HT, TVA et TTC sont calculés par le serveur à l'émission.";
const NON_NORMAL_REGIME_HELP = "Le régime de TVA de l'organisation impose un taux de 0 %.";
const BUDGET_LOCKED_HELP = "Taux des lignes budget verrouillé : des acomptes déduits en dépendent.";
const DEPOSIT_RECOMPUTED_HELP = "Les acomptes déduits sont recalculés à chaque modification du brouillon.";
const FULLY_COVERED_NOTE = "Entièrement couvert par les acomptes déduits.";
const ALL_TIME_LABEL = "Appliquer à toutes les lignes de temps";
const ALL_TIME_PLACEHOLDER = "Choisir un taux";
const MIN_TIME_LINES_FOR_BULK = 2;
const NORMAL_REGIME = "NORMAL";
const HELP_CLASS = "mt-2 text-xs text-slate-500";

/** Options de taux ; le taux courant est ajouté en tête s'il n'y figure pas. */
function rateOptions(current: number): { value: number; label: string }[] {
  const base = VAT_RATE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
  if (base.some((o) => o.value === current)) return base;
  return [{ value: current, label: formatVatRate(String(current)) }, ...base];
}

interface VatSelectProps {
  ariaLabel: string;
  current: number;
  disabled?: boolean;
  onChange: (rate: number) => void;
}

function VatSelect({ ariaLabel, current, disabled = false, onChange }: VatSelectProps) {
  return (
    <Select value={String(current)} disabled={disabled} onValueChange={(value) => onChange(Number(value))}>
      <SelectTrigger aria-label={ariaLabel} className="ml-auto h-9 w-24">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {rateOptions(current).map((option) => (
          <SelectItem key={option.value} value={String(option.value)}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function AllTimeVatSelect({ onChange }: { onChange: (rate: number) => void }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <span className="text-sm text-slate-500">{ALL_TIME_LABEL}</span>
      <Select value="" onValueChange={(value) => onChange(Number(value))}>
        <SelectTrigger aria-label={ALL_TIME_LABEL} className="h-9 w-40">
          <SelectValue placeholder={ALL_TIME_PLACEHOLDER} />
        </SelectTrigger>
        <SelectContent>
          {VAT_RATE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={String(option.value)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function InvoiceLinesTable({
  lines,
  totals,
  docType: documentType,
  edit,
  fullyCovered = false,
  roundingNote = null,
}: InvoiceLinesTableProps) {
  const sorted = [...lines].sort((a, b) => a.position - b.position);
  const hasTotals = totals.htTotal !== null;
  const show = (value: string | null) => (hasTotals ? formatEur(value) : EM_DASH);

  const docType = edit?.docType ?? documentType ?? "INVOICE";
  const hasDeduction = edit ? hasLegacyDeductionLines(lines, edit.docType) : false;
  // Éditable par type de ligne et statut, indépendamment du régime (le régime pilote Select actif / désactivé).
  const isRateEditable = (line: InvoiceLineDto): boolean =>
    edit !== undefined && canEditLineVatRate(line, edit.docType, edit.status, NORMAL_REGIME, hasDeduction);
  const isNormalRegime = edit?.vatRegime === NORMAL_REGIME;
  const editableTimeCount = sorted.filter((l) => l.sourceType === "TIME" && isRateEditable(l)).length;
  const showBulk = edit !== undefined && isNormalRegime && editableTimeCount >= MIN_TIME_LINES_FOR_BULK;
  const showNonNormalHelp = edit !== undefined && !isNormalRegime && sorted.some(isRateEditable);
  const showBudgetLockedHelp = edit !== undefined && isNormalRegime && hasDeduction;
  const showRecomputedHelp =
    edit !== undefined && lines.some((l) => l.sourceType === "DEPOSIT" && isDepositDeductionLine(l, docType));

  const renderVat = (line: InvoiceLineDto) => {
    if (!edit || !isRateEditable(line)) return formatVatRate(line.vatRate);
    const label = `TVA de la ligne « ${line.description} »`;
    if (!isNormalRegime) {
      return <VatSelect ariaLabel={label} current={0} disabled onChange={() => undefined} />;
    }
    const current = edit.vatEdits[line.id] ?? Number(line.vatRate);
    return <VatSelect ariaLabel={label} current={current} onChange={(rate) => edit.onVatChange(line.id, rate)} />;
  };

  return (
    <div className="mb-6">
      {showBulk && edit && <AllTimeVatSelect onChange={edit.onVatChangeAllTime} />}
      <TableContainer className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Description</TableHead>
              <TableHead scope="col" className={`w-24 ${NUM_CELL}`}>
                Qté
              </TableHead>
              <TableHead scope="col" className={`w-28 ${NUM_CELL}`}>
                PU HT
              </TableHead>
              <TableHead scope="col" className={`${edit ? "w-28" : "w-20"} ${NUM_CELL}`}>
                TVA
              </TableHead>
              <TableHead scope="col" className={`w-32 ${NUM_CELL}`}>
                Total HT
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((line) => (
              <TableRow key={line.id} className={isDepositDeductionLine(line, docType) ? "bg-slate-50" : undefined}>
                <TableCell>
                  <div className="whitespace-normal break-words text-sm text-slate-900">{line.description}</div>
                  <div className="text-xs text-slate-500">{lineOriginLabel(line, docType)}</div>
                </TableCell>
                <TableCell className={NUM_CELL}>{formatQuantity(line.quantity)}</TableCell>
                <TableCell className={NUM_CELL}>{formatEur(line.unitPrice)}</TableCell>
                <TableCell className={NUM_CELL}>{renderVat(line)}</TableCell>
                <TableCell className={NUM_CELL}>{formatEur(lineTotalHt(line.quantity, line.unitPrice))}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {showNonNormalHelp && <p className={HELP_CLASS}>{NON_NORMAL_REGIME_HELP}</p>}
      {showBudgetLockedHelp && <p className={HELP_CLASS}>{BUDGET_LOCKED_HELP}</p>}
      {showRecomputedHelp && <p className={HELP_CLASS}>{DEPOSIT_RECOMPUTED_HELP}</p>}

      <dl className="ml-auto mt-4 w-72 text-sm">
        <div className="flex justify-between py-1">
          <dt className="text-slate-500">Total HT</dt>
          <dd className="tabular-nums text-slate-900">{show(totals.htTotal)}</dd>
        </div>
        <div className="flex justify-between py-1">
          <dt className="text-slate-500">TVA</dt>
          <dd className="tabular-nums text-slate-900">{show(totals.vatTotal)}</dd>
        </div>
        <div className="mt-1 flex justify-between border-t border-slate-200 pt-2">
          <dt className="font-semibold text-slate-900">Total TTC</dt>
          <dd className="font-semibold tabular-nums text-slate-900">{show(totals.ttcTotal)}</dd>
        </div>
        {fullyCovered && <p className="mt-2 text-xs text-slate-500">{FULLY_COVERED_NOTE}</p>}
        {!hasTotals && <p className="mt-2 text-xs text-slate-500">{PENDING_TOTALS_NOTE}</p>}
      </dl>
      {roundingNote && <p className="mt-2 text-right text-xs text-slate-500">{roundingNote}</p>}
    </div>
  );
}
