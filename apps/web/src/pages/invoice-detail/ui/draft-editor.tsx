import { useEffect, useState } from "react";
import type { InvoiceDetailDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { toast } from "@/shared/ui/sonner";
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
import { FreeLinesEditor } from "@/features/invoice-free-lines/ui/free-lines-editor";

// Édition d'un brouillon (D-02) : échéance + lignes libres. Les lignes BUDGET/TIME restent en
// lecture seule dans la table. Les totaux ne sont jamais calculés ici (D-04) : ils viennent du serveur.

const SAVE_OK = "Brouillon enregistré.";
const SAVE_ERROR = "Impossible d'enregistrer le brouillon. Réessayez.";
const DATE_LENGTH = 10; // YYYY-MM-DD

interface DraftEditorProps {
  invoice: InvoiceDetailDto;
  vatEdits: Readonly<Record<string, number>>;
  defaultVat: number;
  vatLocked: boolean;
}

function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, DATE_LENGTH) : "";
}

export function DraftEditor({ invoice, vatEdits, defaultVat, vatLocked }: DraftEditorProps) {
  const updateInvoice = useUpdateInvoice(invoice.id);
  const [dueDate, setDueDate] = useState(() => toDateInput(invoice.dueDate));
  const [lines, setLines] = useState<FreeLineDraft[]>(() => freeLineDraftsFromInvoice(invoice.lines));
  const [errors, setErrors] = useState<Record<string, FreeLineErrors>>({});

  // Resynchronisation sur la réponse serveur (enregistrement, refetch) : l'état initial change aussi.
  useEffect(() => {
    setDueDate(toDateInput(invoice.dueDate));
    setLines(freeLineDraftsFromInvoice(invoice.lines));
    setErrors({});
    // Dépend de `updatedAt` seul : toute réponse serveur le fait évoluer.
  }, [invoice.updatedAt]);

  // Le taux org peut arriver après le montage : seules les lignes ajoutées non touchées le suivent (WR-02, D-22).
  useEffect(() => {
    setLines((current) => alignFreeLineVatRates(current, defaultVat));
  }, [defaultVat]);

  const initialLines = freeLineDraftsFromInvoice(invoice.lines);
  const lineVatRates = changedLineVatRates(invoice.lines, vatEdits);
  const isDirty =
    dueDate !== toDateInput(invoice.dueDate) || !freeLinesEqual(lines, initialLines) || lineVatRates.length > 0;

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
    if (Object.keys(nextErrors).length > 0) return;

    updateInvoice.mutate(
      {
        dueDate: dueDate ? `${dueDate}T00:00:00.000Z` : null,
        freeLines: toFreeLineInputs(lines),
        ...(lineVatRates.length > 0 ? { lineVatRates } : {}),
      },
      {
        onSuccess: (saved) => {
          setDueDate(toDateInput(saved.dueDate));
          setLines(freeLineDraftsFromInvoice(saved.lines));
          toast.success(SAVE_OK);
        },
        onError: () => toast.error(SAVE_ERROR),
      },
    );
  };

  return (
    <section className="mb-6 rounded-lg border border-slate-200 bg-white p-4" aria-busy={updateInvoice.isPending}>
      <h2 className="mb-3 text-base font-semibold text-slate-900">Modifier le brouillon</h2>

      <div className="mb-4 flex w-56 flex-col">
        <Label htmlFor="draft-due-date" className="mb-1.5">
          Échéance
        </Label>
        <Input
          id="draft-due-date"
          type="date"
          value={dueDate}
          disabled={updateInvoice.isPending}
          onChange={(e) => setDueDate(e.target.value)}
        />
      </div>

      <FreeLinesEditor
        lines={lines}
        onChange={handleLinesChange}
        errors={errors}
        defaultVat={defaultVat}
        vatLocked={vatLocked}
        disabled={updateInvoice.isPending}
      />

      <div className="mt-4">
        <Button variant="outline" disabled={!isDirty || updateInvoice.isPending} onClick={handleSave}>
          {updateInvoice.isPending ? "Enregistrement…" : "Enregistrer les modifications"}
        </Button>
      </div>
    </section>
  );
}
