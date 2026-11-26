import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/lib/utils";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { toast } from "@/shared/ui/sonner";
import {
  useGenerateProposal,
  classifyGenerationError,
  type GenerationError,
} from "@/entities/proposal/api";
import { useDeals } from "@/entities/deal/api";
import { useTemplates } from "@/entities/template/api";
import { ORG_AI_KEY, useOrgAi } from "@/entities/org-ai/api";
import {
  aiEntryState,
  aiQuotaMessage,
  isAiDisabledForOrg,
  quotaExceededBody,
  type QuotaInfo,
} from "@/entities/org-ai/model";
import { GenerationState } from "./generation-state";

// Dialog de génération IA (04-UI-SPEC §Brief Dialog + Entry point). Largeur max-w-xl (la seule du
// produit plus large que max-w-md, justifiée par la longue saisie libre). Deux points d'entrée :
//   - depuis un deal : `lockedDeal` fourni -> ligne statique VERROUILLÉE (pas de Select).
//   - depuis la liste propositions : Select deal REQUIS (vide au départ).
//
// La génération dure plusieurs secondes : on NE FERME PAS le Dialog à la soumission. Le corps bascule
// en GenerationState (loading multi-étapes / échec+retry / IA désactivée). Succès -> ferme, toast,
// navigate vers l'éditeur Phase 3 pré-rempli + bannière IA (flag de navigation `aiGenerated`).

export interface LockedDeal {
  id: string;
  title: string;
  contactName?: string | null;
}

interface BriefDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Deal verrouillé (entrée deal-ancrée) ; absent -> Select deal requis (entrée liste).
  lockedDeal?: LockedDeal;
  // Lance le flux "proposition vierge" Phase 3 pour le deal (quand l'IA est indisponible 503).
  onWriteManually?: (dealId: string) => void;
}

const TEMPLATE_NONE = "__none__";

type Phase = "brief" | "loading" | GenerationError;

export function BriefDialog({
  open,
  onOpenChange,
  lockedDeal,
  onWriteManually,
}: BriefDialogProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: deals } = useDeals();
  const { data: templates } = useTemplates();
  // Historique gagné : pilote la variante du hint de calibration (graceful no-history). Signal honnête
  // disponible sans nouvel endpoint (un deal WON => au moins une proposition susceptible d'être gagnée).
  const { data: wonDeals } = useDeals("WON");
  const hasWonHistory = (wonDeals ?? []).length > 0;

  const generate = useGenerateProposal();
  const queryClient = useQueryClient();
  const { isOwner } = useIsOwner();
  const { data: orgAi } = useOrgAi();

  const [dealId, setDealId] = useState("");
  const [templateId, setTemplateId] = useState(TEMPLATE_NONE);
  const [brief, setBrief] = useState("");
  const [touched, setTouched] = useState(false);
  const [phase, setPhase] = useState<Phase>("brief");
  // Reçus du serveur pendant la vie du dialogue : le brief reste saisi, le bloc ambre s'affiche.
  const [quotaFromServer, setQuotaFromServer] = useState<QuotaInfo | null>(null);
  const [aiJustDisabled, setAiJustDisabled] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Reset à l'ouverture (le brief est préservé pendant la vie du Dialog, pas entre ouvertures).
  useEffect(() => {
    if (open) {
      setDealId(lockedDeal?.id ?? "");
      setTemplateId(TEMPLATE_NONE);
      setBrief("");
      setTouched(false);
      setPhase("brief");
      setQuotaFromServer(null);
      setAiJustDisabled(false);
    }
  }, [open, lockedDeal?.id]);

  // Quota IA atteint connu dès l'ouverture (usage déjà chargé) ; le bouton reste actif, le serveur tranche.
  const quotaInfo: QuotaInfo | null =
    quotaFromServer ??
    (aiEntryState(orgAi, isOwner) === "quota-reached" && orgAi?.usage.ai.limit != null
      ? { used: orgAi.usage.ai.used, limit: orgAi.usage.ai.limit, resetAt: orgAi.usage.resetAt }
      : null);

  const effectiveDealId = lockedDeal?.id ?? dealId;
  const dealMissing = effectiveDealId === "";
  const briefMissing = brief.trim() === "";

  const runGeneration = () => {
    setPhase("loading");
    const controller = new AbortController();
    abortRef.current = controller;
    generate.mutate(
      {
        dealId: effectiveDealId,
        templateId: templateId === TEMPLATE_NONE ? null : templateId,
        brief: brief.trim(),
        signal: controller.signal,
      },
      {
        onSuccess: (proposal) => {
          abortRef.current = null;
          onOpenChange(false);
          toast.success(t("proposals:brief.generated_toast"));
          // Flag de navigation -> l'éditeur affiche la bannière "Brouillon généré par IA".
          navigate(`/proposals/${proposal.id}`, { state: { aiGenerated: true } });
        },
        onError: (error) => {
          abortRef.current = null;
          // Annulation utilisateur (abort) : on revient au brief sans erreur (brief préservé).
          if (controller.signal.aborted) {
            setPhase("brief");
            return;
          }
          // HTTP 429 QUOTA_EXCEEDED : bloc ambre, brief conservé (le quota IA n'est jamais calculé côté web).
          const quota = quotaExceededBody(error);
          if (quota && quota.kind === "AI") {
            setQuotaFromServer({ used: quota.used, limit: quota.limit, resetAt: quota.resetAt });
            setPhase("brief");
            return;
          }
          if (isAiDisabledForOrg(error)) {
            setAiJustDisabled(true);
            void queryClient.invalidateQueries({ queryKey: ORG_AI_KEY });
            setPhase("brief");
            return;
          }
          const failure = classifyGenerationError(error);
          // Sortie mal formée : l'unité réservée est rendue côté serveur, on rafraîchit le quota affiché (D-16).
          if (failure === "malformed") void queryClient.invalidateQueries({ queryKey: ORG_AI_KEY });
          setPhase(failure);
        },
      },
    );
  };

  const submit = () => {
    setTouched(true);
    if (dealMissing || briefMissing) return;
    runGeneration();
  };

  // Annulation pendant le chargement : abort la requête, retour au brief (préservé).
  const cancelGeneration = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase("brief");
  };

  // Fermeture (Esc / overlay / ×) : pendant le chargement, abort aussi (pas de requête orpheline).
  const handleOpenChange = (next: boolean) => {
    if (!next && phase === "loading") {
      abortRef.current?.abort();
      abortRef.current = null;
    }
    onOpenChange(next);
  };

  const writeManually = () => {
    onOpenChange(false);
    if (effectiveDealId !== "") onWriteManually?.(effectiveDealId);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-xl">
        {phase === "brief" ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("proposals:brief.title")}</DialogTitle>
            </DialogHeader>

            <div className="flex flex-col gap-4">
              {aiJustDisabled && (
                <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                  {t("proposals:brief.ai_just_disabled")}
                </div>
              )}
              {quotaInfo && !aiJustDisabled && (
                <div
                  role="alert"
                  className="flex flex-col items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                >
                  <p>{aiQuotaMessage(quotaInfo)}</p>
                  {onWriteManually && effectiveDealId !== "" && (
                    <Button type="button" variant="outline" size="sm" onClick={writeManually}>
                      {t("proposals:brief.write_manually")}
                    </Button>
                  )}
                </div>
              )}
              <div className="flex flex-col">
                <Label htmlFor="brief-deal" className="mb-1.5">
                  {t("proposals:brief.deal_label")}
                </Label>
                {lockedDeal ? (
                  <div className="flex flex-col rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                    <span className="text-slate-900">{lockedDeal.title}</span>
                    {lockedDeal.contactName && (
                      <span className="text-slate-500">{lockedDeal.contactName}</span>
                    )}
                  </div>
                ) : (
                  <>
                    <Select value={dealId || undefined} onValueChange={setDealId}>
                      <SelectTrigger
                        id="brief-deal"
                        className={cn(touched && dealMissing && "border-red-400")}
                      >
                        <SelectValue placeholder={t("proposals:brief.deal_placeholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {(deals ?? []).map((deal) => (
                          <SelectItem key={deal.id} value={deal.id}>
                            {deal.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {touched && dealMissing && (
                      <p className="mt-1 text-xs text-red-600">{t("proposals:brief.deal_required")}</p>
                    )}
                  </>
                )}
              </div>

              <div className="flex flex-col">
                <Label htmlFor="brief-template" className="mb-1.5">
                  {t("proposals:brief.template_label")}
                </Label>
                <Select value={templateId} onValueChange={setTemplateId}>
                  <SelectTrigger id="brief-template">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={TEMPLATE_NONE}>{t("proposals:brief.template_none")}</SelectItem>
                    {(templates ?? []).map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col">
                <Label htmlFor="brief-text" className="mb-1.5">
                  {t("proposals:brief.text_label")}
                </Label>
                <Textarea
                  id="brief-text"
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder={t("proposals:brief.text_placeholder")}
                  className={cn(touched && briefMissing && "border-red-400")}
                />
                <p className="mt-2 text-sm text-slate-500">
                  {hasWonHistory
                    ? t("proposals:brief.calibration_with_history")
                    : t("proposals:brief.calibration_no_history")}
                </p>
                {orgAi?.modelStatus === "untested" && (
                  <p className="mt-1 text-xs text-slate-500">{t("proposals:brief.untested_model")}</p>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("proposals:brief.cancel")}
              </Button>
              <Button type="button" onClick={submit} disabled={dealMissing || briefMissing}>
                {t("proposals:brief.submit")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <GenerationState
            phase={phase}
            hasWonHistory={hasWonHistory}
            onCancel={cancelGeneration}
            onRetry={runGeneration}
            onWriteManually={writeManually}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
