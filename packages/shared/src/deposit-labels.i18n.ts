import Decimal from "decimal.js";

// Libellés de lignes que Kessel GÉNÈRE puis stocke sur une facture (acompte et reprise d'acompte, I18N-01, D-23).
// La langue est celle de l'organisation AU MOMENT DE LA CRÉATION : les lignes déjà stockées restent en français
// (documents émis immuables), aucun code ne les réécrit. Convention 06-15 A-B11 : table `Record<"fr" | "en", ...>`,
// TypeScript impose la parité. Les formats n'utilisent pas Intl, pour que le libellé reste identique dans les deux
// moteurs PDF et le XML.
//
// Registre retenu pour la reprise (choix 06-39, D-30) : « Deposit deduction », à faire relire par un comptable
// avant la première facture d'acompte anglaise envoyée à un vrai client.

export type DepositLabelLocale = "fr" | "en";

/** Langue d'une organisation (`defaultLocale`) normalisée en fr ou en ; toute autre valeur donne le français. */
export function depositLabelLocale(input: string | null | undefined): DepositLabelLocale {
  return input && /^en(-|$)/i.test(input) ? "en" : "fr";
}

const AMOUNT_DECIMALS = 2;
const PERCENT = 100;
const THOUSANDS_GROUP = /\B(?=(\d{3})+(?!\d))/g;
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

interface DepositFormat {
  decimalSeparator: string;
  thousandsSeparator: string;
  /** Espace avant le signe pourcentage ; vide en anglais. */
  percentSpace: string;
  money(grouped: string): string;
}

const FORMATS: Record<DepositLabelLocale, DepositFormat> = {
  fr: { decimalSeparator: ",", thousandsSeparator: " ", percentSpace: " ", money: (grouped) => `${grouped} €` },
  en: { decimalSeparator: ".", thousandsSeparator: ",", percentSpace: "", money: (grouped) => `€${grouped}` },
};

/** 0.2 -> "20" ; 0.055 -> "5,5" (fr) ou "5.5" (en). */
export function formatRatePercent(vatRate: number, locale: DepositLabelLocale = "fr"): string {
  return new Decimal(vatRate).mul(PERCENT).toFixed().replace(".", FORMATS[locale].decimalSeparator);
}

/** "1200.00" -> "1 200,00 €" (fr) ou "€1,200.00" (en) ; le signe moins précède le montant. */
export function formatDepositAmount(amount: string, locale: DepositLabelLocale = "fr"): string {
  const format = FORMATS[locale];
  const fixed = new Decimal(amount).toFixed(AMOUNT_DECIMALS);
  const negative = fixed.startsWith("-");
  const [integer, decimals] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = `${integer.replace(THOUSANDS_GROUP, format.thousandsSeparator)}${format.decimalSeparator}${decimals}`;
  return `${negative ? "-" : ""}${format.money(grouped)}`;
}

/** "2026-03-15" -> "15/03/2026" : jour, mois, année dans les deux langues (en-GB). */
export function formatDepositDate(ymd: string): string {
  const m = YMD_PATTERN.exec(ymd);
  if (!m) throw new Error(`date invalide (YYYY-MM-DD attendu) : ${ymd}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

interface DepositTemplates {
  deposit(title: string): string;
  depositWithVat(title: string, rate: string): string;
  repriseInvoice(number: string, date: string, rate: string): string;
  reprisePayment(date: string, ttc: string, rate: string, ht: string): string;
}

/** Les valeurs arrivent déjà formatées (date, montants, taux) : les gabarits ne portent que les mots. */
export const DEPOSIT_LABELS: Record<DepositLabelLocale, DepositTemplates> = {
  fr: {
    deposit: (title) => `Acompte sur ${title}`,
    depositWithVat: (title, rate) => `Acompte sur ${title} (TVA ${rate} %)`,
    repriseInvoice: (number, date, rate) => `Reprise acompte ${number} du ${date} (TVA ${rate} %)`,
    reprisePayment: (date, ttc, rate, ht) =>
      `Reprise acompte versé le ${date} (${ttc} TTC ; part HT reprise à ${rate} % : ${ht})`,
  },
  en: {
    deposit: (title) => `Deposit for ${title}`,
    depositWithVat: (title, rate) => `Deposit for ${title} (VAT ${rate}%)`,
    repriseInvoice: (number, date, rate) => `Deposit deduction ${number} of ${date} (VAT ${rate}%)`,
    reprisePayment: (date, ttc, rate, ht) =>
      `Deposit deduction for payment received on ${date} (${ttc} incl. VAT; excl. VAT portion deducted at ${rate}%: ${ht})`,
  },
};
