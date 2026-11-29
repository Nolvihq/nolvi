import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { LEGAL_DOCUMENT_SLUG, type LegalDocument, type PendingTerm } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { useAcceptLegal } from "@/entities/access/api";

// Formulaire d'acceptation bloquante des textes (RGPD-03, D-07, D-23) : une case par document en attente,
// jamais pré-cochée. Le bouton reste désactivé tant qu'une case est décochée ; la preuve de l'acceptation
// est enregistrée par l'API (POST /me/legal-acceptances).

const LINK_CLASS = "text-slate-900 underline underline-offset-2";

interface AcceptLabelProps {
  document: LegalDocument;
  version: string;
}

// Une phrase par document : l'article (les / la) fait partie de la phrase, donc de la traduction.
function AcceptLabel({ document, version }: AcceptLabelProps) {
  const components = {
    doc: (
      <a
        href={`/legal/${LEGAL_DOCUMENT_SLUG[document]}`}
        target="_blank"
        rel="noopener noreferrer"
        className={LINK_CLASS}
      />
    ),
  };
  if (document === "terms") {
    return <Trans i18nKey="auth:terms.accept_terms" values={{ version }} components={components} />;
  }
  return <Trans i18nKey="auth:terms.accept_privacy" values={{ version }} components={components} />;
}

interface AcceptTermsFormProps {
  pendingTerms: PendingTerm[];
  onSignOut: () => void;
}

export function AcceptTermsForm({ pendingTerms, onSignOut }: AcceptTermsFormProps) {
  const { t } = useTranslation();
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
              <AcceptLabel document={term.document} version={term.version} />
            </label>
          </div>
        );
      })}

      {isError && (
        <p role="alert" className="text-xs text-red-600">
          {t("auth:terms.error")}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between">
        <Button type="button" variant="ghost" onClick={onSignOut} disabled={isPending}>
          {t("auth:terms.sign_out")}
        </Button>
        <Button type="submit" disabled={!allChecked || isPending} aria-busy={isPending}>
          {isPending ? t("auth:terms.saving") : t("auth:terms.submit")}
        </Button>
      </div>
    </form>
  );
}
