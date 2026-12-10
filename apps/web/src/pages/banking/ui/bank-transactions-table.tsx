import { useTranslation } from "react-i18next";
import { BankMatchKind, BankTransactionStatus, type BankTransactionDto } from "@nolvi/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { EM_DASH, formatDate, formatEur } from "@/shared/lib/format";
import {
  choicesForCurrency,
  formatAmount,
  formatGap,
  matchLabelKey,
  statusLabelKey,
  type InvoiceChoice,
} from "@/entities/bank/model";

// Liste des crédits reçus (présentationnelle) : aucune requête, tout vient des props. Le serveur reste l'autorité :
// les boutons masqués à un non-owner ne sont qu'un confort d'interface. Les textes du fichier bancaire (payeur,
// libellé) sont rendus comme enfants React, jamais comme HTML.

export interface BankTransactionsTableProps {
  items: readonly BankTransactionDto[];
  selection: ReadonlySet<string>;
  canAct: boolean;
  /** Crédits dont une action est en cours : leurs contrôles sont désactivés. */
  pendingIds: ReadonlySet<string>;
  /** Refus du serveur par crédit, déjà traduit. */
  rowErrors: Readonly<Record<string, string>>;
  /** Factures ouvertes de l'organisation ; null tant qu'elles se chargent. */
  invoiceChoices: readonly InvoiceChoice[] | null;
  /** Facture choisie par ligne, en attente de confirmation : le choix seul ne paie rien. */
  chosenInvoices: Readonly<Record<string, string>>;
  /** Aucun relevé jamais importé : la liste vide invite à en importer un. */
  neverImported: boolean;
  onImport: () => void;
  onToggle: (id: string) => void;
  onConfirm: (id: string) => void;
  onIgnore: (id: string) => void;
  onChooseInvoice: (id: string, invoiceId: string) => void;
  /** Appelé à l'ouverture d'un sélecteur de facture : la page charge alors les factures. */
  onChooserOpen: () => void;
}

const ISO_DAY_LENGTH = 10;
const UNSELECTED = "";

function isCheckable(item: BankTransactionDto): boolean {
  return (
    item.status === BankTransactionStatus.SUGGESTED &&
    item.matchKind === BankMatchKind.SAFE &&
    item.confirmable
  );
}

function isOpen(item: BankTransactionDto): boolean {
  return item.status === BankTransactionStatus.SUGGESTED || item.status === BankTransactionStatus.UNMATCHED;
}

function statusBadge(item: BankTransactionDto): { key: string; className: string } {
  if (item.status === BankTransactionStatus.SUGGESTED && item.matchKind !== null) {
    return {
      key: matchLabelKey(item.matchKind),
      className: item.matchKind === BankMatchKind.SAFE ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700",
    };
  }
  const className =
    item.status === BankTransactionStatus.CONFIRMED ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-700";
  return { key: statusLabelKey(item.status), className };
}

export function BankTransactionsTable(props: BankTransactionsTableProps) {
  const { t } = useTranslation();
  const { items, canAct, rowErrors } = props;

  if (items.length === 0 && props.neverImported) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
        <p className="text-sm font-medium text-slate-900">{t("banking:table.first_use_title")}</p>
        <p className="max-w-md text-sm text-slate-500">{t("banking:table.first_use_body")}</p>
        {canAct && <Button onClick={props.onImport}>{t("banking:page.import_button")}</Button>}
      </div>
    );
  }
  if (items.length === 0) {
    return <p className="px-4 py-12 text-center text-sm text-slate-500">{t("banking:table.empty")}</p>;
  }

  const columnCount = 7 + (canAct ? 2 : 0);

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            {canAct && <TableHead scope="col" className="w-10" />}
            <TableHead scope="col">{t("banking:table.date")}</TableHead>
            <TableHead scope="col" className="text-right">
              {t("banking:table.amount")}
            </TableHead>
            <TableHead scope="col">{t("banking:table.payer")}</TableHead>
            <TableHead scope="col">{t("banking:table.label")}</TableHead>
            <TableHead scope="col">{t("banking:table.status")}</TableHead>
            <TableHead scope="col">{t("banking:table.invoice")}</TableHead>
            <TableHead scope="col" className="text-right">
              {t("banking:table.gap")}
            </TableHead>
            {canAct && <TableHead scope="col">{t("banking:table.actions")}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <BankRows key={item.id} item={item} columnCount={columnCount} error={rowErrors[item.id]} {...props} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

interface BankRowsProps extends BankTransactionsTableProps {
  item: BankTransactionDto;
  columnCount: number;
  error: string | undefined;
}

function BankRows({
  item,
  columnCount,
  error,
  selection,
  canAct,
  pendingIds,
  invoiceChoices,
  chosenInvoices,
  onToggle,
  onConfirm,
  onIgnore,
  onChooseInvoice,
  onChooserOpen,
}: BankRowsProps) {
  const { t } = useTranslation();
  const pending = pendingIds.has(item.id);
  const badge = statusBadge(item);
  const payer = item.payerName ?? t("banking:table.unknown_payer");
  const gap = formatGap(item.gap, item.currency);
  const chosenInvoiceId = chosenInvoices[item.id];
  // Le bouton existe pour la correspondance proposée, ou dès qu'une facture est choisie à la main.
  const canValidate = chosenInvoiceId !== undefined || (item.status === BankTransactionStatus.SUGGESTED && item.confirmable);
  const rowChoices = invoiceChoices === null ? [] : choicesForCurrency(invoiceChoices, item.currency);

  return (
    <>
      <TableRow className="h-11 hover:bg-slate-50">
        {canAct && (
          <TableCell>
            {isCheckable(item) && (
              <Checkbox
                checked={selection.has(item.id)}
                disabled={pending}
                aria-label={t("banking:table.select_row", { payer })}
                onCheckedChange={() => onToggle(item.id)}
              />
            )}
          </TableCell>
        )}
        <TableCell className="whitespace-nowrap text-slate-500">
          {formatDate(item.valueDate.slice(0, ISO_DAY_LENGTH))}
        </TableCell>
        <TableCell className="text-right font-semibold tabular-nums">{formatAmount(item.amount, item.currency)}</TableCell>
        <TableCell className={item.payerName === null ? "text-slate-400" : undefined}>{payer}</TableCell>
        <TableCell className="max-w-xs truncate text-slate-500" title={item.label}>
          {item.label}
        </TableCell>
        <TableCell>
          <Badge className={badge.className}>{t(badge.key)}</Badge>
        </TableCell>
        <TableCell>
          {item.invoice === null ? (
            <span className="text-slate-400">{EM_DASH}</span>
          ) : (
            <div className="flex flex-col">
              <span className="font-medium">{item.invoice.invoiceNumber ?? EM_DASH}</span>
              <span className="text-xs text-slate-500">{item.invoice.clientName ?? EM_DASH}</span>
              {item.invoiceSettled && <span className="text-xs text-amber-700">{t("banking:table.settled")}</span>}
            </div>
          )}
        </TableCell>
        <TableCell className="text-right tabular-nums">
          {gap ?? <span className="text-slate-400">{EM_DASH}</span>}
        </TableCell>
        {canAct && (
          <TableCell>
            {isOpen(item) && (
              <div className="flex flex-wrap items-center gap-2">
                {canValidate && (
                  <Button size="sm" disabled={pending} onClick={() => onConfirm(item.id)}>
                    {t("banking:table.validate")}
                  </Button>
                )}
                <Select
                  value={chosenInvoiceId ?? UNSELECTED}
                  disabled={pending}
                  onValueChange={(invoiceId) => onChooseInvoice(item.id, invoiceId)}
                  onOpenChange={(open) => {
                    if (open) onChooserOpen();
                  }}
                >
                  <SelectTrigger className="h-9 w-48 text-xs" aria-label={t("banking:table.choose_invoice")}>
                    <SelectValue placeholder={t("banking:table.choose_invoice")} />
                  </SelectTrigger>
                  <SelectContent>
                    {invoiceChoices === null && (
                      <SelectItem value="loading" disabled>
                        {t("banking:table.loading_invoices")}
                      </SelectItem>
                    )}
                    {invoiceChoices !== null && rowChoices.length === 0 && (
                      <SelectItem value="none" disabled>
                        {t("banking:table.no_open_invoice")}
                      </SelectItem>
                    )}
                    {rowChoices.map((choice) => (
                      <SelectItem key={choice.id} value={choice.id}>
                        {choice.invoiceNumber} · {choice.clientName ?? EM_DASH} · {formatEur(choice.ttcTotal)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="outline" size="sm" disabled={pending} onClick={() => onIgnore(item.id)}>
                  {t("banking:table.ignore")}
                </Button>
              </div>
            )}
          </TableCell>
        )}
      </TableRow>
      {error !== undefined && (
        <TableRow>
          <TableCell colSpan={columnCount} className="pb-2 pt-0 text-xs text-red-600" role="alert">
            {error}
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
