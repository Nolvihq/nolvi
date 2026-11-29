import { useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "@/shared/i18n";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { cn } from "@/shared/lib/utils";
import { usePricingItems } from "@/entities/pricing-item/api";
import type { PricingItem } from "@/entities/pricing-item/model";
import type { QuoteLine, Proposal } from "@/entities/proposal/model";
import {
  useAddQuoteLine,
  useDeleteQuoteLine,
  useReorderQuoteLines,
  useUpdateQuoteLine,
} from "@/entities/proposal/api";
import { countLinesToReview, reviewNoticeText } from "../lib/review";
import { formatEur, formatGrandTotal, formatLineTotal } from "../lib/totals";

// Quote builder (03-UI-SPEC §Quote Builder, PROP-03). Table éditable de lignes de devis dans une card,
// colonne droite de l'éditeur. Ajout : "Depuis la grille de tarifs" (SNAPSHOT — copie name/unitPrice du
// PricingItem, AUCUNE FK envoyée) ou "Ligne libre". Édition qty/prix/description -> PATCH onBlur.
// Réordonnancement par SWAP (chevrons monter/descendre — pas de drag-and-drop au v0, YAGNI). Suppression
// inline (pas de confirm). Grand total live (autorité serveur grandTotal, optimiste pendant l'édition).
// Marqueur « à vérifier » (D-07, UI-SPEC S6) : pastille + bouton Check sur les lignes hors grille, notice de
// décompte au-dessus du tableau. Interne et non bloquant : il ne conditionne ni l'envoi, ni le PDF, ni la signature.

interface QuoteBuilderProps {
  proposal: Proposal;
}

export function QuoteBuilder({ proposal }: QuoteBuilderProps) {
  const { t } = useTranslation();
  const lines = proposal.lines;
  const addLine = useAddQuoteLine(proposal.id);
  const reorder = useReorderQuoteLines(proposal.id);
  const [pickerOpen, setPickerOpen] = useState(false);
  const reviewNotice = reviewNoticeText(countLinesToReview(lines));

  const addFreeLine = () => {
    addLine.mutate({
      // description @IsNotEmpty serveur : une ligne libre démarre avec un libellé (dans la langue active).
      description: i18n.t("proposal-editor:quote.free_line_description"),
      quantity: 1,
      unitPrice: 0,
      position: lines.length,
    });
  };

  // Snapshot depuis la grille : on copie name -> description, unitPrice -> unitPrice (Number).
  // AUCUNE référence d'item de grille n'est envoyée (le serveur n'a pas de FK ; le devis ne mute
  // jamais si la grille change — T-3-web-snapshot).
  const addFromGrid = (item: PricingItem) => {
    addLine.mutate({
      description: item.name,
      quantity: 1,
      unitPrice: Number(item.unitPrice),
      position: lines.length,
    });
    setPickerOpen(false);
  };

  // Swap de positions : déplace la ligne `index` vers `index + dir`, puis envoie l'ordre des ids.
  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= lines.length) return;
    const ids = lines.map((l) => l.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    reorder.mutate(ids);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex h-10 items-center justify-between border-b border-slate-200 px-4">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("proposal-editor:quote.title")}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {t("proposal-editor:quote.add_line")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setPickerOpen(true)}>
              {t("proposal-editor:quote.from_grid")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={addFreeLine}>{t("proposal-editor:quote.free_line")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {reviewNotice !== null && (
        <div className="border-b border-slate-200 p-3">
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{reviewNotice}</span>
          </div>
        </div>
      )}

      {lines.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-500">
          {t("proposal-editor:quote.empty")}
        </div>
      ) : (
        <div>
          {lines.map((line, index) => (
            <QuoteLineRow
              key={line.id}
              proposalId={proposal.id}
              line={line}
              isFirst={index === 0}
              isLast={index === lines.length - 1}
              onMoveUp={() => move(index, -1)}
              onMoveDown={() => move(index, 1)}
            />
          ))}
        </div>
      )}

      <div className="flex h-12 items-center justify-between border-t-2 border-slate-200 bg-slate-50 px-4">
        <span className="text-sm font-semibold text-slate-900">{t("proposal-editor:quote.total")}</span>
        <span className="text-base font-semibold tabular-nums text-slate-900">
          {/* Autorité serveur (grandTotal decimal.js) quand dispo ; optimiste si l'édition n'a pas
              encore été persistée (le cache est mis à jour avec la réponse serveur après chaque mutation). */}
          {lines.length === 0 ? formatEur(proposal.grandTotal) : formatGrandTotal(lines)}
        </span>
      </div>

      <PricingPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onPick={addFromGrid}
      />
    </div>
  );
}

interface QuoteLineRowProps {
  proposalId: string;
  line: QuoteLine;
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

// Une ligne éditable : description (input borderless) / Qté / Prix unit. / Total (read-only) / actions.
// Édition locale puis PATCH onBlur (évite un PATCH par frappe). Le total ligne est optimiste (live).
function QuoteLineRow({
  proposalId,
  line,
  isFirst,
  isLast,
  onMoveUp,
  onMoveDown,
}: QuoteLineRowProps) {
  const { t } = useTranslation();
  const update = useUpdateQuoteLine(proposalId);
  const remove = useDeleteQuoteLine(proposalId);

  const [description, setDescription] = useState(line.description);
  const [quantity, setQuantity] = useState(line.quantity);
  const [unitPrice, setUnitPrice] = useState(line.unitPrice);

  const commitDescription = () => {
    const next = description.trim();
    if (next !== "" && next !== line.description) {
      update.mutate({ lineId: line.id, patch: { description: next } });
    } else if (next === "") {
      setDescription(line.description); // description @IsNotEmpty : on restaure si vidée
    }
  };
  const commitQuantity = () => {
    if (quantity !== line.quantity && quantity !== "") {
      update.mutate({ lineId: line.id, patch: { quantity: Number(quantity) } });
    }
  };
  const commitUnitPrice = () => {
    if (unitPrice !== line.unitPrice && unitPrice !== "") {
      // Un nouveau prix vaut vérification : la levée part dans le même PATCH que le prix (UI-SPEC S6).
      const patch = line.needsReview
        ? { unitPrice: Number(unitPrice), needsReview: false as const }
        : { unitPrice: Number(unitPrice) };
      update.mutate({ lineId: line.id, patch });
    }
  };
  const markReviewed = () => update.mutate({ lineId: line.id, patch: { needsReview: false } });

  return (
    <div className="flex min-h-11 items-center gap-2 border-b border-slate-100 px-2 py-1 hover:bg-slate-50">
      <div className="flex flex-col">
        <button
          type="button"
          onClick={onMoveUp}
          disabled={isFirst}
          aria-label={t("proposal-editor:quote.move_up")}
          className="text-slate-400 hover:text-slate-700 disabled:opacity-30"
        >
          <ChevronUp className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={isLast}
          aria-label={t("proposal-editor:quote.move_down")}
          className="text-slate-400 hover:text-slate-700 disabled:opacity-30"
        >
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
      {/* La description garde au moins 8rem : faute de place (768 px), pastille et Check passent dessous. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 break-words">
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={commitDescription}
          placeholder={t("proposal-editor:quote.description_placeholder")}
          className="h-9 min-w-32 flex-1 basis-32 border-0 px-1 focus-visible:ring-1"
        />
        {line.needsReview && (
          <ReviewMarker pending={update.isPending} onMarkReviewed={markReviewed} lineId={line.id} />
        )}
      </div>
      <Input
        type="number"
        min={0}
        value={quantity}
        onChange={(e) => setQuantity(e.target.value)}
        onBlur={commitQuantity}
        className="h-9 w-16 px-1 text-right tabular-nums"
      />
      <Input
        type="number"
        min={0}
        value={unitPrice}
        onChange={(e) => setUnitPrice(e.target.value)}
        onBlur={commitUnitPrice}
        className="h-9 w-24 px-1 text-right tabular-nums"
      />
      <span className="w-24 text-right text-sm tabular-nums text-slate-900">
        {formatLineTotal(quantity || "0", unitPrice || "0")}
      </span>
      <button
        type="button"
        onClick={() => remove.mutate(line.id)}
        aria-label={t("proposal-editor:quote.remove_line")}
        className="text-slate-400 hover:text-red-600"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}

interface ReviewMarkerProps {
  lineId: string;
  pending: boolean;
  onMarkReviewed: () => void;
}

// Pastille ambre « À vérifier » (tooltip + sr-only) et bouton icône Check. Le bouton est désactivé pendant
// la mutation (pas de double clic) ; la pastille reste affichée jusqu'à la réponse serveur.
function ReviewMarker({ lineId, pending, onMarkReviewed }: ReviewMarkerProps) {
  const { t } = useTranslation();
  const reviewBadgeHint = t("proposal-editor:quote.review_hint");
  const reviewCheckLabel = t("proposal-editor:quote.review_check");
  const hintId = `review-hint-${lineId}`;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge className="shrink-0 bg-amber-100 text-amber-700" tabIndex={0} aria-describedby={hintId}>
            {t("proposal-editor:quote.review_badge")}
          </Badge>
        </TooltipTrigger>
        <TooltipContent>{reviewBadgeHint}</TooltipContent>
      </Tooltip>
      <span id={hintId} className="sr-only">
        {reviewBadgeHint}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={reviewCheckLabel}
            disabled={pending}
            onClick={onMarkReviewed}
            className="h-6 w-6 shrink-0 p-0"
          >
            <Check className="h-4 w-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{reviewCheckLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// Picker "Depuis la grille de tarifs" : Select des PricingItem -> au choix, insère un SNAPSHOT.
interface PricingPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (item: PricingItem) => void;
}

function PricingPicker({ open, onOpenChange, onPick }: PricingPickerProps) {
  const { t } = useTranslation();
  const { data: items } = usePricingItems();
  const [selectedId, setSelectedId] = useState("");

  const confirm = () => {
    const item = (items ?? []).find((i) => i.id === selectedId);
    if (item) onPick(item);
    setSelectedId("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("proposal-editor:quote.from_grid")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col">
          <Label htmlFor="pricing-item" className="mb-1.5">
            {t("proposal-editor:quote.picker_service")}
          </Label>
          <Select value={selectedId || undefined} onValueChange={setSelectedId}>
            <SelectTrigger id="pricing-item">
              <SelectValue placeholder={t("proposal-editor:quote.picker_placeholder")} />
            </SelectTrigger>
            <SelectContent>
              {(items ?? []).map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name} · {formatEur(item.unitPrice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("proposal-editor:quote.picker_cancel")}
          </Button>
          <Button onClick={confirm} disabled={selectedId === ""} className={cn()}>
            {t("proposal-editor:quote.picker_add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
