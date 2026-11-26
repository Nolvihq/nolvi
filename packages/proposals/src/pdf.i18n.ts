// Libellés et formats du PDF de proposition et du bloc TVA partagé avec le PDF de facture (I18N-01, D-23).
// Convention 06-15 A-B11 : table `Record<"fr" | "en", ...>`, TypeScript impose la parité des deux langues.
//
// Le français reprend à l'identique les chaînes historiques. La mention légale française reste celle STOCKÉE dans
// vatSnapshot.legalMention ; la mention anglaise est dérivée du RÉGIME (clé), jamais traduite depuis le texte
// stocké. Les textes anglais des mentions sont ceux du PDF Factur-X (services/facturx/app/render.py).
// Les libellés sont des constantes de confiance : jamais de valeur stockée dedans.

import type { PdfLegalLocale } from "@kessel/shared";

export type PdfLocale = PdfLegalLocale;

type VatRegime = "FRANCHISE" | "NORMAL" | "INTRACOM";

export interface PdfLabels {
  quoteSection: string;
  description: string;
  quantity: string;
  unitPrice: string;
  total: string;
  totalExclVat: string;
  totalInclVat: string;
  /** Libellé d'une ligne de TVA ; `rate` est déjà échappé. */
  vatRate(rate: string): string;
  /** Mention légale du régime ; null quand le régime n'en porte pas. */
  regimeMention: Record<VatRegime, string | null>;
}

export const PDF_LABELS: Record<PdfLocale, PdfLabels> = {
  fr: {
    quoteSection: "DEVIS",
    description: "Description",
    quantity: "Qté",
    unitPrice: "Prix unit.",
    total: "Total",
    totalExclVat: "Total HT",
    totalInclVat: "Total TTC",
    vatRate: (rate) => `TVA ${rate} %`,
    // Le français n'utilise pas cette table : il garde la mention stockée (documents émis immuables).
    regimeMention: { FRANCHISE: null, NORMAL: null, INTRACOM: null },
  },
  en: {
    quoteSection: "QUOTE",
    description: "Description",
    quantity: "Qty",
    unitPrice: "Unit price",
    total: "Total",
    totalExclVat: "Total excl. VAT",
    totalInclVat: "Total incl. VAT",
    vatRate: (rate) => `VAT ${rate}%`,
    regimeMention: {
      FRANCHISE: "VAT exempt under article 293B CGI",
      INTRACOM: "Reverse charge: VAT due by recipient",
      NORMAL: null,
    },
  },
};

const INTL_LOCALE: Record<PdfLocale, string> = { fr: "fr-FR", en: "en-GB" };

export interface PdfFormatters {
  /** Montant EUR ; la chaîne d'origine si elle n'est pas numérique (à échapper par l'appelant). */
  eur(amount: string): string;
  /** Date du jour en toutes lettres. */
  date(date: Date): string;
}

/** Formateurs d'une langue (fr-FR ou en-GB). */
export function pdfFormatters(locale: PdfLocale): PdfFormatters {
  const intlLocale = INTL_LOCALE[locale];
  const eur = new Intl.NumberFormat(intlLocale, { style: "currency", currency: "EUR" });
  const date = new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "long", year: "numeric" });
  return {
    eur(amount) {
      const n = Number(amount);
      return Number.isFinite(n) ? eur.format(n) : amount;
    },
    date: (value) => date.format(value),
  };
}
