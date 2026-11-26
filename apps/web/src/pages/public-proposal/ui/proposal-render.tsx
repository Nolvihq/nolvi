import { useEffect } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { PROPOSAL_EXTENSIONS } from "@kessel/shared";
import { Download } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { formatEur } from "@/shared/lib/format";
import { toAppLanguage } from "@/shared/i18n";
import { downloadUnsignedPdf, type PublicProposal, type VatTotalsDto } from "../api";

// Rendu LECTURE SEULE de la proposition côté client public (DELIV-01). FIDÉLITÉ : on rend le bodyJson
// avec la MÊME liste PROPOSAL_EXTENSIONS (@kessel/shared) que l'éditeur opérateur (Phase 3) et que le
// generateHTML serveur du PDF -> le client voit EXACTEMENT ce que l'opérateur a écrit. On réutilise
// @tiptap/react en mode `editable: false` (déjà dep web) : aucune toolbar, aucun autosave, aucune
// affordance d'édition — c'est un document rendu, pas l'éditeur.
//
// Devis : table tabular-nums, montants selon la langue active (format.ts), total bold. DEVIS OMIS si 0 ligne (règle Phase 3 — pas de
// table vide ni de 0,00 €). Les liens du corps ouvrent dans un nouvel onglet (rel noopener noreferrer).

interface ProposalRenderProps {
  proposal: PublicProposal;
  token: string;
}

export function ProposalRender({ proposal, token }: ProposalRenderProps) {
  const { t } = useTranslation();
  const hasLines = proposal.lines.length > 0;

  return (
    <div>
      <ReadOnlyBody bodyJson={proposal.bodyJson} />

      {hasLines && <QuoteTable lines={proposal.lines} grandTotal={proposal.grandTotal} />}

      {hasLines && <VatTotalsBlock vatTotals={proposal.vatTotals} />}

      <div className="mt-8">
        <Button variant="outline" onClick={() => downloadUnsignedPdf(token)}>
          <Download className="mr-2 h-4 w-4" />
          {t("public-proposal:render.download_pdf")}
        </Button>
      </div>
    </div>
  );
}

interface QuoteTableProps {
  lines: PublicProposal["lines"];
  grandTotal: string;
}

// Colonnes chiffrées : marge gauche et pas de retour à la ligne, sinon la quantité se colle au prix
// unitaire et « 1 » + « 777,00 € » se lit « 1 777,00 € ».
const NUMERIC_CELL = "pl-4 text-right tabular-nums whitespace-nowrap";

export function QuoteTable({ lines, grandTotal }: QuoteTableProps) {
  const { t } = useTranslation();
  return (
    <section className="mt-10">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {t("public-proposal:render.quote_heading")}
      </h2>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <th className="py-2 text-left font-semibold">{t("public-proposal:render.col_description")}</th>
            <th className={`py-2 font-semibold ${NUMERIC_CELL}`}>{t("public-proposal:render.col_quantity")}</th>
            <th className={`py-2 font-semibold ${NUMERIC_CELL}`}>{t("public-proposal:render.col_unit_price")}</th>
            <th className={`py-2 font-semibold ${NUMERIC_CELL}`}>{t("public-proposal:render.col_total")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} className="border-b border-slate-100">
              <td className="py-2 text-slate-900">{line.description}</td>
              <td className={`py-2 text-slate-600 ${NUMERIC_CELL}`}>{line.quantity}</td>
              <td className={`py-2 text-slate-600 ${NUMERIC_CELL}`}>{formatEur(line.unitPrice)}</td>
              <td className={`py-2 text-slate-900 ${NUMERIC_CELL}`}>{formatEur(line.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3} className="py-3 pr-4 text-right text-sm font-semibold text-slate-900">
              {t("public-proposal:render.total")}
            </td>
            <td className={`py-3 text-sm font-semibold text-slate-900 ${NUMERIC_CELL}`}>
              {formatEur(grandTotal)}
            </td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

// Mention légale TVA du document. En français : la chaîne stockée avec la proposition, inchangée (donnée
// immuable du document). En anglais : rendu de courtoisie dérivé du régime, jamais une traduction de la
// chaîne française stockée ; rien pour NORMAL.
function vatMention(vatTotals: VatTotalsDto, language: "fr" | "en", t: TFunction): string | null {
  if (language === "fr") return vatTotals.legalMention;
  if (vatTotals.regime === "FRANCHISE") return t("vat:mention_franchise");
  if (vatTotals.regime === "INTRACOM") return t("vat:mention_intracom");
  return null;
}

// Bloc récapitulatif TVA (Surface 2 — 07-UI-SPEC). Inséré après la table devis.
// Montants et libellés selon la langue active (format.ts et catalogues).
export function VatTotalsBlock({ vatTotals }: { vatTotals: VatTotalsDto }) {
  const { t, i18n } = useTranslation();
  const mention = vatMention(vatTotals, toAppLanguage(i18n.language), t);

  return (
    <section
      aria-label={t("public-proposal:render.vat_summary_label")}
      className="mt-4 border-t border-slate-200 pt-4"
    >
      <table className="ml-auto max-w-xs w-full text-sm">
        <tbody>
          <tr>
            <td className="py-1 text-slate-600">{t("vat:ht")}</td>
            <td className="py-1 text-right tabular-nums text-slate-900">
              {formatEur(vatTotals.ht)}
            </td>
          </tr>
          {vatTotals.tva.map((entry) => (
            <tr key={entry.rate}>
              <td className="py-1 text-slate-600">
                {t("vat:vat_rate", { rate: entry.rate })}
              </td>
              <td className="py-1 text-right tabular-nums text-slate-900">
                {formatEur(entry.amount)}
              </td>
            </tr>
          ))}
          <tr>
            <td className="py-1 font-semibold text-slate-900">{t("vat:ttc")}</td>
            <td className="py-1 text-right font-semibold tabular-nums text-slate-900">
              {formatEur(vatTotals.ttc)}
            </td>
          </tr>
        </tbody>
      </table>
      {mention && (
        <p className="mt-3 border-l-2 border-slate-200 pl-3 text-xs text-slate-500">{mention}</p>
      )}
    </section>
  );
}

// Corps Tiptap rendu en lecture seule. `editable: false` désactive toute édition ; on force les liens
// à s'ouvrir dans un nouvel onglet sécurisé (rel noopener noreferrer) une fois le DOM monté.
function ReadOnlyBody({ bodyJson }: { bodyJson: unknown }) {
  const editor = useEditor({
    extensions: PROPOSAL_EXTENSIONS,
    content: (bodyJson as object | null) ?? undefined,
    editable: false,
    editorProps: {
      attributes: {
        class: "tiptap prose-editor max-w-none text-sm leading-relaxed text-slate-900",
      },
    },
  });

  // Sécurise les liens du contenu client (target _blank + noopener noreferrer) après rendu.
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom;
    root.querySelectorAll("a[href]").forEach((a) => {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    });
  }, [editor, bodyJson]);

  return <EditorContent editor={editor} />;
}
