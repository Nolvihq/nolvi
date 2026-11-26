// Libellés et formats du PDF de facture (Puppeteer, I18N-01, D-23). La langue est celle FIGÉE à l'émission dans
// `sellerSnapshot.locale` : un document déjà émis garde sa langue, un snapshot sans langue se rend en français.
// Convention 06-15 A-B11 : table `Record<"fr" | "en", ...>`, TypeScript impose la parité des deux langues.
//
// Le français reprend à l'identique les chaînes historiques du template. Les libellés légaux partagés avec le
// PDF Factur-X (nature de l'opération, acompte, TVA sur les débits) viennent de `pdfLegalLabels(locale)`.
// Les libellés de cette table sont des constantes de confiance : jamais de valeur stockée dedans.

import Decimal from "decimal.js";
import type { PdfLegalLocale } from "@kessel/shared";

export type InvoicePdfLocale = PdfLegalLocale;

export interface InvoicePdfLabels {
  draftNumber: string;
  invoiceTitle: string;
  creditNoteTitle: string;
  issuedOn: string;
  dueOn: string;
  operationCategory: string;
  seller: string;
  buyer: string;
  deliveryAddress: string;
  vatNumber: string;
  country: string;
  description: string;
  quantity: string;
  unitPrice: string;
  vat: string;
  totalExclVat: string;
  /** Séparateur entre un libellé de référence et sa valeur (" : " en français, ": " en anglais). */
  colon: string;
  /** Mot qui relie un numéro de facture d'acompte à sa date. */
  datedWord: string;
  /** Note d'écart d'arrondi ; les trois arguments sont déjà échappés. */
  gapNote(gap: string, collected: string, suffix: string): string;
}

export const INVOICE_PDF_LABELS: Record<InvoicePdfLocale, InvoicePdfLabels> = {
  fr: {
    draftNumber: "Brouillon",
    invoiceTitle: "Facture",
    creditNoteTitle: "Avoir",
    issuedOn: "Émise le",
    dueOn: "Échéance :",
    operationCategory: "Nature de l'opération :",
    seller: "Émetteur",
    buyer: "Client",
    deliveryAddress: "Adresse de livraison",
    vatNumber: "TVA :",
    country: "Pays :",
    description: "Description",
    quantity: "Qté",
    unitPrice: "Prix unit.",
    vat: "TVA",
    totalExclVat: "Total HT",
    colon: " : ",
    datedWord: "du",
    gapNote: (gap, collected, suffix) =>
      `Écart de ${gap} entre le TTC de la facture et le montant encaissé (${collected}) : ${suffix}`,
  },
  en: {
    draftNumber: "Draft",
    invoiceTitle: "Invoice",
    creditNoteTitle: "Credit note",
    issuedOn: "Issue date:",
    dueOn: "Due date:",
    operationCategory: "Nature of the operation:",
    seller: "Seller",
    buyer: "Buyer",
    deliveryAddress: "Delivery address",
    vatNumber: "VAT number:",
    country: "Country:",
    description: "Description",
    quantity: "Qty",
    unitPrice: "Unit price",
    vat: "VAT",
    totalExclVat: "Total excl. VAT",
    colon: ": ",
    datedWord: "dated",
    gapNote: (gap, collected, suffix) =>
      `Difference of ${gap} between the invoice total incl. VAT and the amount received (${collected}): ${suffix}`,
  },
};

const INTL_LOCALE: Record<InvoicePdfLocale, string> = { fr: "fr-FR", en: "en-GB" };
const PERCENT = 100;
const VAT_RATE_DECIMALS = 2;
const PERCENT_SIGN: Record<InvoicePdfLocale, string> = { fr: " %", en: "%" };
const NO_DATE = "—"; // i18n-ignore: tiret de remplissage d'une date absente, identique dans les deux langues

export interface InvoicePdfFormatters {
  /** Montant EUR ; la chaîne d'origine, échappée, si elle n'est pas numérique. */
  eur(amount: string): string;
  /** Instant ISO affiché en jour long ; "—" si absent. */
  date(iso: string | null): string;
  /** Jour calendaire déjà résolu (YYYY-MM-DD), formaté en UTC pour ne dépendre d'aucun fuseau serveur. */
  day(day: string): string;
  /** Taux TVA stocké (ex "0.2000") en pourcentage d'affichage. */
  vatRate(rate: string): string;
}

/** Formateurs d'une langue. `escape` est injecté pour que le repli sur la valeur brute soit échappé. */
export function invoiceFormatters(
  locale: InvoicePdfLocale,
  escape: (value: string) => string,
): InvoicePdfFormatters {
  const intlLocale = INTL_LOCALE[locale];
  const eur = new Intl.NumberFormat(intlLocale, { style: "currency", currency: "EUR" });
  const longDate = { day: "numeric", month: "long", year: "numeric" } as const;
  // Français inchangé (fuseau du serveur, comme avant) ; anglais en Europe/Paris (UI-SPEC : une facture
  // française a une date française).
  const dateFormat = new Intl.DateTimeFormat(
    intlLocale,
    locale === "en" ? { ...longDate, timeZone: "Europe/Paris" } : longDate,
  );
  const dayFormat = new Intl.DateTimeFormat(intlLocale, { ...longDate, timeZone: "UTC" });

  return {
    eur(amount) {
      const n = Number(amount);
      return Number.isFinite(n) ? eur.format(n) : escape(amount);
    },
    date(iso) {
      if (!iso) return NO_DATE;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? escape(iso) : dateFormat.format(d);
    },
    day(day) {
      const d = new Date(`${day}T00:00:00Z`);
      return Number.isNaN(d.getTime()) ? escape(day) : dayFormat.format(d);
    },
    vatRate(rate) {
      const n = Number(rate);
      // Number() = formatage seulement (un taux, pas un montant).
      return Number.isFinite(n)
        ? `${new Decimal(n).mul(PERCENT).toDecimalPlaces(VAT_RATE_DECIMALS).toString()}${PERCENT_SIGN[locale]}`
        : escape(rate);
    },
  };
}
