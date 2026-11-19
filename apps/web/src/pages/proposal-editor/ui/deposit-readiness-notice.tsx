import { AlertTriangle } from "lucide-react";
import type { ProposalDepositReadinessDto, ProposalStatus } from "@kessel/shared";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useClientOrgs } from "@/entities/client-org/api";
import { useDepositReadiness } from "@/entities/proposal/api";
import { LegalMissingList } from "@/widgets/legal-missing-list/ui/legal-missing-list";

// D-03 : avertissement NON bloquant avant l'envoi d'une proposition (UI-SPEC Surface 2).
// Il n'agit jamais sur `Envoyer`. Rien pendant le chargement ou en erreur : information d'aide.

const TITLE = "Identité légale incomplète : l'acompte ne sera pas facturé automatiquement.";
const BODY =
  "Le client peut signer et payer l'acompte normalement. Sa facture d'acompte restera en brouillon tant que ces informations manquent :";
const WARNABLE_STATUSES: readonly ProposalStatus[] = ["DRAFT", "SENT"];

/** Readiness à afficher, ou null. Même requête partagée (clé TanStack) entre la notice et la page. */
export function useDepositNoticeReadiness(proposalId: string, status: ProposalStatus): ProposalDepositReadinessDto | null {
  const { data } = useDepositReadiness(proposalId, WARNABLE_STATUSES.includes(status));
  if (!data || !data.depositPlanned || data.missing.length === 0) return null;
  return data;
}

interface DepositReadinessNoticeProps {
  proposalId: string;
  status: ProposalStatus;
  titleId: string;
}

export function DepositReadinessNotice({ proposalId, status, titleId }: DepositReadinessNoticeProps) {
  const readiness = useDepositNoticeReadiness(proposalId, status);
  if (!readiness) return null;
  return <NoticeBlock readiness={readiness} titleId={titleId} />;
}

function NoticeBlock({ readiness, titleId }: { readiness: ProposalDepositReadinessDto; titleId: string }) {
  const { isOwner } = useActiveRole();
  const { data: clientOrgs } = useClientOrgs();
  const client = readiness.clientOrgId ? (clientOrgs?.find((c) => c.id === readiness.clientOrgId) ?? null) : null;

  return (
    <div role="status" className="mx-8 mt-6 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p id={titleId} className="text-sm font-semibold">
          {TITLE}
        </p>
        <p className="mt-1 text-xs">{BODY}</p>
        <LegalMissingList missing={readiness.missing} isOwner={isOwner} client={client} />
      </div>
    </div>
  );
}
