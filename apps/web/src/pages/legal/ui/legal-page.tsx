import { useEffect } from "react";
import { AlertTriangle } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useLegalDocument, type LegalSlug } from "@/entities/legal-docs/api";
import { useSession } from "@/shared/lib/use-session";
import { PageError } from "@/shared/ui/page-states";
import { Skeleton } from "@/shared/ui/skeleton";
import { LegalMarkdown } from "./legal-markdown";
import { ProcessorsTable } from "./processors-table";

// Pages PUBLIQUES des textes légaux /legal/cgu et /legal/confidentialite (04-UI-SPEC Surface 10,
// RGPD-03, D-22 à D-24). Montées hors de tout shell : ni session ni cookie requis. Le titre, la version
// et le Markdown viennent de l'API ; le web n'écrit aucune durée de conservation.

const TITLES: Record<LegalSlug, string> = {
  cgu: "Conditions d'utilisation",
  confidentialite: "Politique de confidentialité",
};

const TEMPLATE_NOTICE =
  "Texte modèle fourni par Kessel. Il doit être relu par un juriste avant tout usage : il ne constitue pas un avis juridique et ne garantit aucune conformité.";

const FOOTER_LINK = "inline-flex min-h-6 items-center text-xs text-slate-900 underline underline-offset-2";

// Navigation entre les deux textes et retour : vers l'application avec une session, vers la connexion sinon.
function LegalFooter() {
  const { data: session, isPending } = useSession();

  return (
    <nav aria-label="Textes légaux" className="mt-6 flex flex-wrap gap-x-4 gap-y-2">
      <Link to="/legal/cgu" className={FOOTER_LINK}>
        {TITLES.cgu}
      </Link>
      <Link to="/legal/confidentialite" className={FOOTER_LINK}>
        {TITLES.confidentialite}
      </Link>
      {!isPending && (
        <Link to={session ? "/" : "/login"} className={FOOTER_LINK}>
          {session ? "Retour à l'application" : "Retour à la connexion"}
        </Link>
      )}
    </nav>
  );
}

function LegalSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden="true">
      <Skeleton className="h-7 w-64" />
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}

export function LegalPage({ slug }: { slug: LegalSlug }) {
  const query = useLegalDocument(slug);
  const doc = query.data;
  const { hash } = useLocation();
  const hasDocument = doc !== undefined;

  // Le bloc sous-traitants n'existe qu'après le chargement : l'ancre #sous-traitants est atteinte une
  // fois le document rendu (le navigateur ne peut pas défiler vers un élément absent au premier rendu).
  useEffect(() => {
    if (hasDocument && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hasDocument, hash]);

  return (
    <div className="min-h-screen bg-slate-50">
      <main className="mx-auto max-w-3xl px-4 py-12">
        <div className="rounded-lg border border-slate-200 bg-white p-8">
          {query.isPending && <LegalSkeleton />}
          {query.isError && (
            <PageError
              heading="Impossible de charger ce texte."
              body="Réessayez dans un instant."
              onRetry={() => void query.refetch()}
            />
          )}
          {doc && (
            <>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">{TITLES[slug]}</h1>
              <p className="mb-6 mt-1 text-xs text-slate-500">Version {doc.version}</p>
              {doc.isTemplate && (
                <div
                  role="status"
                  className="mb-6 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <p>{TEMPLATE_NOTICE}</p>
                </div>
              )}
              <LegalMarkdown markdown={doc.markdown} />
              {doc.processors !== null && <ProcessorsTable processors={doc.processors} />}
            </>
          )}
        </div>
        <LegalFooter />
      </main>
    </div>
  );
}
