import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/shared/api/client";
import { toast } from "@/shared/ui/sonner";
import { i18n } from "@/shared/i18n";
import {
  ACCOUNT_ERROR_CODE,
  type GenerateProposalRequest,
  type ProposalDepositReadinessDto,
  type ProposalEventDto,
} from "@nolvi/shared";
import type { Proposal } from "./model";

// Couche data de l'entité Proposal (couche `entities`). Hooks TanStack Query consommant /api/proposals
// via le client typé (credentials:include). Toute mutation de ligne renvoie la ProposalDto complète
// (lignes triées + grandTotal recalculé serveur) -> on met le cache à jour avec la réponse.
//
// AUTOSAVE (useUpdateProposalSilent) : le corps/titre est passé en ARGUMENT de la mutation (jamais via
// closure de state — anti stale-closure, RESEARCH Pitfall 4). Pas de toast (silencieux) : l'indicateur
// d'autosave porte le feedback. Les actions de ligne explicites (add/delete/reorder) toastent les
// erreurs uniquement (édition optimiste, succès silencieux pour ne pas spammer).

const PROPOSALS_KEY = ["proposals"] as const;
const proposalKey = (id: string) => [...PROPOSALS_KEY, id] as const;
const proposalEventsKey = (id: string) => [...proposalKey(id), "events"] as const;
const DEPOSIT_READINESS_PATH = "deposit-readiness";
const depositReadinessKey = (id: string) => [...proposalKey(id), DEPOSIT_READINESS_PATH] as const;

export function useProposals() {
  return useQuery({
    queryKey: PROPOSALS_KEY,
    queryFn: () => api.get<Proposal[]>("/proposals"),
  });
}

export function useProposal(id: string) {
  return useQuery({
    queryKey: proposalKey(id),
    queryFn: () => api.get<Proposal>(`/proposals/${id}`),
    enabled: id !== "",
  });
}

interface CreateProposalVars {
  dealId: string;
  title: string;
  bodyJson: unknown;
}

export function useCreateProposal(onSuccess?: (proposal: Proposal) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: CreateProposalVars) => api.post<Proposal>("/proposals", vars),
    onSuccess: (proposal) => {
      queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY });
      toast.success(i18n.t("proposals:toast.created"));
      onSuccess?.(proposal);
    },
    onError: () => toast.error(i18n.t("proposals:errors.save_failed")),
  });
}

// Payload de l'autosave (titre et/ou corps). Passé en ARGUMENT (jamais via state capturé).
export interface ProposalPatch {
  title?: string;
  bodyJson?: unknown;
}

// PATCH silencieux pour l'autosave : pas de toast (l'indicateur Enregistré/Échec porte l'état).
// On rafraîchit le cache de la proposition avec la réponse (grandTotal/lines à jour) SANS invalider
// (éviter un refetch qui re-set le contenu de l'éditeur uncontrolled — Pitfall 2).
export function useUpdateProposalSilent(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ProposalPatch) => api.patch<Proposal>(`/proposals/${id}`, patch),
    onSuccess: (proposal) => {
      queryClient.setQueryData(proposalKey(id), proposal);
    },
  });
}

export function useDeleteProposal(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<void>(`/proposals/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY });
      toast.success(i18n.t("proposals:toast.deleted"));
      onSuccess?.();
    },
    onError: () => toast.error(i18n.t("proposals:errors.delete_failed")),
  });
}

// === Génération IA (POST /api/proposals/generate, Plan 04-02/03) ===
// Le serveur a déjà persisté une Proposal DRAFT (corps + lignes) -> on reçoit une ProposalDto standard.
// Trois classes d'échec distinctes pour l'UI (04-UI-SPEC, 05-UI-SPEC S5) :
//   - 503 -> IA non configurée : pas de retry utile. 503 + AI_PROVIDER_UNAVAILABLE (limite de débit, panne ou délai
//     du fournisseur) : défaillance transitoire, même état « failed » réessayable qu'une erreur générique.
//   - 502 + code MODEL_OUTPUT_MALFORMED -> sortie du modèle inexploitable après le réessai serveur (D-16) :
//     l'essai n'est pas décompté du quota.
//   - autre -> échec générique (fournisseur/réseau/IDOR) : retry possible, jamais de détail serveur leaké.
// La classification lit le statut et le code, jamais le message du serveur.
// L'annulation passe par un AbortController (signal) : l'UI abort -> la requête in-flight est coupée,
// le brief reste préservé côté Dialog (state local, pas dans cette mutation).

export type GenerationError = "ai-disabled" | "malformed" | "failed";

const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;

function hasErrorCode(error: ApiError, code: string): boolean {
  return typeof error.body === "object" && error.body !== null && (error.body as { code?: unknown }).code === code;
}

export function classifyGenerationError(error: unknown): GenerationError {
  if (!(error instanceof ApiError)) return "failed";
  if (error.status === HTTP_SERVICE_UNAVAILABLE) {
    return hasErrorCode(error, ACCOUNT_ERROR_CODE.AI_PROVIDER_UNAVAILABLE) ? "failed" : "ai-disabled";
  }
  if (error.status === HTTP_BAD_GATEWAY && hasErrorCode(error, ACCOUNT_ERROR_CODE.MODEL_OUTPUT_MALFORMED)) return "malformed";
  return "failed";
}

export interface GenerateProposalVars extends GenerateProposalRequest {
  signal?: AbortSignal;
}

export function useGenerateProposal() {
  const queryClient = useQueryClient();
  return useMutation<Proposal, unknown, GenerateProposalVars>({
    mutationFn: ({ signal, ...body }: GenerateProposalVars) =>
      api.post<Proposal>("/proposals/generate", body, signal),
    onSuccess: () => {
      // La nouvelle DRAFT générée apparaît dans la liste -> invalider (pas de toast ici :
      // le hand-off vers l'éditeur déclenche le toast de succès, l'erreur est inline dans le Dialog).
      queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY });
    },
  });
}

// === Quote lines (snapshot, nested sous proposal) ===
// Chaque mutation renvoie la ProposalDto complète -> on remplace le cache de la proposition avec
// la réponse (lignes triées + grandTotal recalculé serveur = autorité). onError -> toast.

interface AddQuoteLineVars {
  description: string;
  quantity: number;
  unitPrice: number;
  position: number;
}

export function useAddQuoteLine(proposalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (line: AddQuoteLineVars) =>
      api.post<Proposal>(`/proposals/${proposalId}/lines`, line),
    onSuccess: (proposal) => queryClient.setQueryData(proposalKey(proposalId), proposal),
    onError: () => toast.error(i18n.t("proposals:errors.save_failed")),
  });
}

interface UpdateQuoteLineVars {
  lineId: string;
  // needsReview n'est jamais envoyé à vrai : le web ne fait que lever le marqueur (D-07).
  patch: { description?: string; quantity?: number; unitPrice?: number; needsReview?: false };
}

// Vrai quand le PATCH ne porte que la levée du marqueur « à vérifier » (bouton Check, UI-SPEC S6).
function isReviewOnlyPatch(patch: UpdateQuoteLineVars["patch"]): boolean {
  const keys = Object.keys(patch);
  return keys.length === 1 && keys[0] === "needsReview";
}

export function useUpdateQuoteLine(proposalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ lineId, patch }: UpdateQuoteLineVars) =>
      api.patch<Proposal>(`/proposals/${proposalId}/lines/${lineId}`, patch),
    onSuccess: (proposal) => queryClient.setQueryData(proposalKey(proposalId), proposal),
    onError: (_error, { patch }) =>
      toast.error(
        isReviewOnlyPatch(patch)
          ? i18n.t("proposals:errors.review_save_failed")
          : i18n.t("proposals:errors.save_failed"),
      ),
  });
}

export function useDeleteQuoteLine(proposalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (lineId: string) =>
      api.del<Proposal>(`/proposals/${proposalId}/lines/${lineId}`),
    onSuccess: (proposal) => queryClient.setQueryData(proposalKey(proposalId), proposal),
    onError: () => toast.error(i18n.t("proposals:errors.delete_failed")),
  });
}

export function useReorderQuoteLines(proposalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (orderedIds: string[]) =>
      api.patch<Proposal>(`/proposals/${proposalId}/lines/reorder`, { orderedIds }),
    onSuccess: (proposal) => queryClient.setQueryData(proposalKey(proposalId), proposal),
    onError: () => toast.error(i18n.t("proposals:errors.save_failed")),
  });
}

// === Livraison & suivi (Phase 5, DELIV-01/02/03) ===
//
// Le DASHBOARD consomme trois endpoints authentifiés (credentials:include via le client) :
//   - POST /api/proposals/:id/send -> { token, status, url } : génère le lien public (status DRAFT->SENT),
//     idempotent (re-send renvoie url=null, le lien existant reste valide). L'appelant copie l'url dans le
//     presse-papiers et toaste (le hook n'affiche AUCUN toast : la copie clipboard + son fallback vivent
//     dans la feature, qui distingue succès clipboard / fallback). On invalide la proposition + sa timeline.
//   - GET  /api/proposals/:id/events -> ProposalEventDto[] : timeline (SENT/OPENED/VIEWED). Refetch on focus.
//   - GET  /api/proposals/:id/signed-pdf -> blob : re-download du PDF signé, visible quand SIGNED.

export interface SendProposalResult {
  token: string | null;
  status: string;
  url: string | null;
}

// Mutation Envoyer : invalide la proposition (status -> SENT) + sa timeline. PAS de toast ici (la feature
// porte le feedback "Lien copié" / le fallback clipboard). Erreur -> remontée à l'appelant via onError.
export function useSendProposal(id: string) {
  const queryClient = useQueryClient();
  return useMutation<SendProposalResult, unknown, void>({
    mutationFn: () => api.post<SendProposalResult>(`/proposals/${id}/send`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: proposalKey(id) });
      queryClient.invalidateQueries({ queryKey: proposalEventsKey(id) });
    },
  });
}

// Rouvre une proposition envoyée : elle redevient un brouillon et son lien client est annulé par le serveur.
export function useReopenProposal(id: string) {
  const queryClient = useQueryClient();
  return useMutation<{ status: string }, unknown, void>({
    mutationFn: () => api.post<{ status: string }>(`/proposals/${id}/reopen`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY }),
    onError: () => {
      toast.error(i18n.t("proposal-editor:reopen.error"));
      // Signée entre-temps, par exemple : l'écran reprend l'état du serveur.
      void queryClient.invalidateQueries({ queryKey: proposalKey(id) });
    },
  });
}

// Timeline (DELIV-02) : passive, ne bloque jamais l'éditeur. Refetch au focus pour capter les
// ouvertures/vues du client. `enabled` permet à l'appelant de ne charger que SENT/SIGNED si voulu.
export function useProposalEvents(id: string, enabled = true) {
  return useQuery({
    queryKey: proposalEventsKey(id),
    queryFn: () => api.get<ProposalEventDto[]>(`/proposals/${id}/events`),
    enabled: enabled && id !== "",
    refetchOnWindowFocus: true,
  });
}

// D-03 : avertissement avant envoi, jamais bloquant. Sous proposalKey(id) : invalidé avec la proposition
// (donc après un envoi) ; l'appelant l'active seulement tant que la proposition est modifiable.
export function useDepositReadiness(id: string, enabled = true) {
  return useQuery({
    queryKey: depositReadinessKey(id),
    queryFn: () => api.get<ProposalDepositReadinessDto>(`/proposals/${id}/${DEPOSIT_READINESS_PATH}`),
    enabled: enabled && id !== "",
  });
}

// Télécharge le PDF signé via le cookie de session (T-5-web-auth : aucun token côté web).
// Distinct de l'export PDF (brouillon non signé) — fichier "<titre>-signee.pdf". Throw en cas d'échec
// (l'appelant toaste). Le slug est calculé côté feature (réutilise la même logique que l'export).
export async function downloadSignedPdf(id: string, filename: string): Promise<void> {
  const blob = await api.getBlob(`/proposals/${id}/signed-pdf`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
