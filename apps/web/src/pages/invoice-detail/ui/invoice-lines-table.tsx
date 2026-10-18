import type { InvoiceLineDto } from "@kessel/shared";
import { EM_DASH, formatEur } from "@/shared/lib/format-eur";
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { formatQuantity, formatVatRate, lineTotalHt } from "@/entities/invoice/model";
import { LINE_SOURCE_LABEL } from "@/entities/invoice/status";

// Lignes + panneau de totaux (D-04). Les totaux viennent du serveur ; seul le Total HT de ligne est
// calculé ici (quantité x PU, centimes entiers) pour l'affichage, sans TVA.

interface InvoiceTotals {
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
}

const NUM_CELL = "text-right tabular-nums";
const PENDING_TOTALS_NOTE = "Les totaux HT, TVA et TTC sont calculés par le serveur à l'émission.";

export function InvoiceLinesTable({ lines, totals }: { lines: readonly InvoiceLineDto[]; totals: InvoiceTotals }) {
  const sorted = [...lines].sort((a, b) => a.position - b.position);
  const hasTotals = totals.htTotal !== null;
  const show = (value: string | null) => (hasTotals ? formatEur(value) : EM_DASH);

  return (
    <div className="mb-6">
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
              <TableHead scope="col" className={`w-20 ${NUM_CELL}`}>
                TVA
              </TableHead>
              <TableHead scope="col" className={`w-32 ${NUM_CELL}`}>
                Total HT
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((line) => (
              <TableRow key={line.id}>
                <TableCell>
                  <div className="text-sm text-slate-900">{line.description}</div>
                  <div className="text-xs text-slate-500">{LINE_SOURCE_LABEL[line.sourceType]}</div>
                </TableCell>
                <TableCell className={NUM_CELL}>{formatQuantity(line.quantity)}</TableCell>
                <TableCell className={NUM_CELL}>{formatEur(line.unitPrice)}</TableCell>
                <TableCell className={NUM_CELL}>{formatVatRate(line.vatRate)}</TableCell>
                <TableCell className={NUM_CELL}>{formatEur(lineTotalHt(line.quantity, line.unitPrice))}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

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
        {!hasTotals && <p className="mt-2 text-xs text-slate-500">{PENDING_TOTALS_NOTE}</p>}
      </dl>
    </div>
  );
}
