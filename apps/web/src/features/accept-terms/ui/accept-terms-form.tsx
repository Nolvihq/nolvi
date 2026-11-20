import { useState } from "react";
import { LEGAL_DOCUMENT_SLUG, type LegalDocument, type PendingTerm } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { useAcceptLegal } from "@/entities/access/api";

// Formulaire d'acceptation bloquante des textes (RGPD-03, D-07, D-23) : une case par document en attente,
// jamais pré-cochée. Le bouton reste désactivé tant qu'une case est décochée ; la preuve de l'acceptation
// est enregistrée par l'API (POST /me/legal-acceptances).

const LINK_CLASS = "text-slate-900 underline underline-offset-2";
const ACCEPT_ERROR = "Impossible d'enregistrer votre acceptation. Réessayez.";

interface DocumentCopy {
  article: string;
  label: string;
}

const DOCUMENT_COPY: Record<LegalDocument, DocumentCopy> = {
  terms: { article: "les", label: "conditions d'utilisation" },
  privacy: { article: "la", label: "politique de confidentialité" },
};

interface AcceptTermsFormProps {
  pendingTerms: PendingTerm[];
  onSignOut: () => void;
}

export function AcceptTermsForm({ pendingTerms, onSignOut }: AcceptTermsFormProps) {
  const { mutate: accept, isPending, isError } = useAcceptLegal();
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  const allChecked = pendingTerms.every((term) => checked[term.document] === true);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!allChecked || isPending) return;
    accept(pendingTerms);
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      {pendingTerms.map((term) => {
        const copy = DOCUMENT_COPY[term.document];
        const id = `accept-${term.document}`;
        return (
          <div key={term.document} className="flex items-start gap-2">
            <Checkbox
              id={id}
              checked={checked[term.document] === true}
              onCheckedChange={(value) => setChecked((prev) => ({ ...prev, [term.document]: value }))}
              disabled={isPending}
              className="mt-1"
            />
            <label htmlFor={id} className="min-w-0 break-words text-sm text-slate-900">
              J'ai lu et j'accepte {copy.article}{" "}
              <a
                href={`/legal/${LEGAL_DOCUMENT_SLUG[term.document]}`}
                target="_blank"
                rel="noopener noreferrer"
                className={LINK_CLASS}
              >
                {copy.label}
              </a>{" "}
              (version {term.version}).
            </label>
          </div>
        );
      })}

      {isError && (
        <p role="alert" className="text-xs text-red-600">
          {ACCEPT_ERROR}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between">
        <Button type="button" variant="ghost" onClick={onSignOut} disabled={isPending}>
          Se déconnecter
        </Button>
        <Button type="submit" disabled={!allChecked || isPending} aria-busy={isPending}>
          {isPending ? "Enregistrement…" : "Accepter et continuer"}
        </Button>
      </div>
    </form>
  );
}
