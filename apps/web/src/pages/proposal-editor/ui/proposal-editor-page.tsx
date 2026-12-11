import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Download } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { cn } from "@/shared/lib/utils";
import { useProposal } from "@/entities/proposal/api";
import { PROPOSAL_STATUS_META } from "@/entities/proposal/status";
import type { Proposal } from "@/entities/proposal/model";
import { ProposalEditor } from "@/features/proposal-editor/ui/editor";
import { AutosaveIndicator } from "@/features/proposal-editor/ui/autosave-indicator";
import { useAutosave } from "@/features/proposal-editor/lib/use-autosave";
import { useExportPdf } from "@/features/proposal-editor/lib/use-export-pdf";
import { QuoteBuilder } from "@/features/quote-builder/ui/quote-builder";
import { AiDraftBanner } from "@/features/generate-proposal/ui/ai-draft-banner";
import { SendProposalActions } from "@/features/send-proposal/ui/send-proposal-actions";
import { ProposalTimeline } from "@/features/proposal-timeline/ui/proposal-timeline";
import { DepositReadinessNotice, useDepositNoticeReadiness } from "./deposit-readiness-notice";

// Page éditeur de proposition (route /proposals/:id, 03-UI-SPEC §Proposal Editor page). Layout pleine
// largeur (WideAppShell) : header sticky (Retour + titre borderless + indicateur autosave + Exporter
// PDF) ; body two-column lg (éditeur flex-1 + quote builder w-[420px]).
//
// Le titre ET le corps alimentent le MÊME autosave (debounce 1.5s). Export PDF : flush() AVANT la
// requête (le PDF rend l'état persisté). 4 états : skeleton / erreur / chargé.

export function ProposalEditorPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const { data: proposal, isPending, isError, refetch } = useProposal(id);

  // Flag de navigation posé par le hand-off de génération IA (brief-dialog) -> affiche la bannière
  // "brouillon généré par IA". Ne gate AUCUN comportement (la proposition reste une DRAFT standard).
  const aiGenerated = (location.state as { aiGenerated?: boolean } | null)?.aiGenerated === true;

  if (isPending) return <EditorSkeleton />;
  if (isError || !proposal) return <EditorError onRetry={() => refetch()} />;

  // key=id+statut : remonte l'éditeur (content init-once) si on navigue vers une autre proposition, et le recale sur le
  // contenu du serveur quand elle se verrouille (envoi) ou se rouvre.
  return <LoadedEditor key={`${proposal.id}:${proposal.status}`} proposal={proposal} aiGenerated={aiGenerated} />;
}

function LoadedEditor({ proposal, aiGenerated }: { proposal: Proposal; aiGenerated: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const autosave = useAutosave(proposal.id);
  const [title, setTitle] = useState(proposal.title);
  const { exportPdf, isExporting } = useExportPdf(proposal.id, title, autosave.flush);
  const statusMeta = PROPOSAL_STATUS_META[proposal.status];
  // Seul un brouillon se modifie (le serveur refuse le reste en 409).
  const readOnly = proposal.status !== "DRAFT";
  // D-03 : le bouton d'envoi pointe vers l'avertissement quand il est affiché (jamais désactivé pour autant).
  const noticeTitleId = useId();
  const noticeShown = useDepositNoticeReadiness(proposal.id, proposal.status) !== null;

  // Le corps initial est lu UNE fois (ref) : on ne re-set jamais le content de Tiptap (Pitfall 2).
  const initialBody = useRef(proposal.bodyJson).current;

  const onTitleChange = (value: string) => {
    setTitle(value);
    autosave.scheduleSave({ title: value });
  };

  const onBodyChange = (bodyJson: unknown) => {
    autosave.scheduleSave({ bodyJson });
  };

  return (
    <div className="flex min-h-screen flex-col">
      {aiGenerated && <AiDraftBanner />}
      {/* Sous lg (768 px avec la sidebar), les actions passent à la ligne au lieu de sortir de la fenêtre. */}
      <header className="sticky top-12 z-20 flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-4 py-3 lg:px-8">
        <button
          type="button"
          onClick={() => navigate("/proposals")}
          className="flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("common:actions.back")}
        </button>
        <input
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          readOnly={readOnly}
          placeholder={t("proposal-editor:pages.untitled_proposal")}
          className="min-w-0 flex-1 basis-48 border-0 bg-transparent px-0 text-xl font-semibold tracking-tight text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
        />
        <Badge className={cn(statusMeta.badge)}>{statusMeta.label}</Badge>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 lg:gap-4">
          {!readOnly && <AutosaveIndicator state={autosave.state} />}
          <SendProposalActions
            proposalId={proposal.id}
            status={proposal.status}
            title={title}
            flush={autosave.flush}
            describedBy={noticeShown ? noticeTitleId : undefined}
          />
          <Button onClick={exportPdf} disabled={isExporting}>
            <Download className="mr-2 h-4 w-4" />
            {isExporting ? t("proposal-editor:export.generating") : t("proposal-editor:export.action")}
          </Button>
        </div>
      </header>

      <DepositReadinessNotice proposalId={proposal.id} status={proposal.status} titleId={noticeTitleId} />

      <div className="flex flex-col gap-8 px-8 py-8 lg:flex-row">
        <div className="min-w-0 flex-1">
          <ProposalEditor initialContent={initialBody} onChange={onBodyChange} readOnly={readOnly} />
        </div>
        <div className="flex flex-col gap-8 lg:w-[420px] lg:shrink-0">
          {/* fieldset disabled : désactive nativement tous les champs et boutons du devis. */}
          <fieldset disabled={readOnly} className="min-w-0">
            <QuoteBuilder proposal={proposal} />
          </fieldset>
          <ProposalTimeline proposalId={proposal.id} status={proposal.status} />
        </div>
      </div>
    </div>
  );
}

function EditorSkeleton() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-16 items-center gap-4 border-b border-slate-200 bg-white px-8">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-6 w-64" />
        <Skeleton className="ml-auto h-9 w-32" />
      </header>
      <div className="flex flex-col gap-8 px-8 py-8 lg:flex-row">
        <Skeleton className="h-[60vh] flex-1" />
        <Skeleton className="h-[60vh] lg:w-[420px]" />
      </div>
    </div>
  );
}

function EditorError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-center">
      <p className="text-sm font-semibold text-red-600">{t("common:states.error.heading")}</p>
      <p className="text-sm text-slate-500">{t("common:states.error.body")}</p>
      <Button variant="outline" onClick={onRetry}>
        {t("common:states.error.retry")}
      </Button>
    </div>
  );
}
