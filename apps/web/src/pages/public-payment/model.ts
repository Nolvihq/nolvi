import { PublicApiError } from "@/shared/api/public-client";
import { i18n } from "@/shared/i18n";
import { formatDate, formatNumber } from "@/shared/lib/format";
import type { PublicPayment } from "./api";

// Logique pure d'affichage de la page publique /pay/:token (acompte, solde ou facture). Aucun accès DOM :
// testable en environnement node. Ne produit que des libellés dérivés de champs déjà publics (T-6-46).

// Textes résolus à l'appel : la langue de la page peut changer après le chargement (org, choix du visiteur).
function titleByKind(kind: PublicPayment["kind"]): string {
  if (kind === "DEPOSIT") return i18n.t("public-payment:status.title_deposit");
  if (kind === "BALANCE") return i18n.t("public-payment:status.title_balance");
  return i18n.t("public-payment:status.title_invoice");
}
const ISO_DATE_LENGTH = 10; // "YYYY-MM-DD" : la date calendaire, sans l'heure ni le fuseau
const NOON_UTC_SUFFIX = "T12:00:00Z"; // midi UTC : la date calendaire reste la même après passage en Europe/Paris

export interface PayDisplay {
  mode: "pay";
  title: string;
  subtitle: string | null;
  dueDateLabel: string | null;
  successHeading: string;
  successBody: string;
}

export interface AlreadyPaidDisplay {
  mode: "alreadyPaid";
  heading: string;
  body: string;
}

export type PublicPaymentDisplay = PayDisplay | AlreadyPaidDisplay;

// CR-04 : Stripe ajoute payment_intent_client_secret à TOUT retour de redirection, échec compris ; seul
// redirect_status indique l'issue. Sans succès confirmé, le formulaire reste affiché pour un nouvel essai.
const RETURN_CLIENT_SECRET_PARAM = "payment_intent_client_secret";
const RETURN_REDIRECT_STATUS_PARAM = "redirect_status";

export type ReturnPageState = "succeeded" | "processing";

export function redirectReturnState(search: string): ReturnPageState | null {
  const params = new URLSearchParams(search);
  if (!params.get(RETURN_CLIENT_SECRET_PARAM)) return null;
  const status = params.get(RETURN_REDIRECT_STATUS_PARAM);
  if (status === "succeeded") return "succeeded";
  if (status === "processing") return "processing";
  return null;
}

function formatDueDate(dueDate: string | null): string | null {
  if (!dueDate) return null;
  const date = formatDate(`${dueDate.slice(0, ISO_DATE_LENGTH)}${NOON_UTC_SUFFIX}`);
  return i18n.t("public-payment:status.due_date", { date });
}

// Montant dans la devise du paiement et la langue active (virgule en fr, point en en).
export function formatPaymentAmount(amountCents: number, currency: string): string {
  return formatNumber(amountCents / 100, { style: "currency", currency: currency || "EUR" });
}

export function publicPaymentDisplay(payment: PublicPayment): PublicPaymentDisplay {
  const invoice = payment.invoice ?? null;

  // Jamais de formulaire sans clientSecret, même si le serveur n'a pas posé `alreadyPaid`.
  if (payment.alreadyPaid || payment.clientSecret === null) {
    if (invoice) {
      return {
        mode: "alreadyPaid",
        heading: i18n.t("public-payment:status.already_paid_invoice_heading"),
        body: i18n.t("public-payment:status.already_paid_invoice_body"),
      };
    }
    return {
      mode: "alreadyPaid",
      heading: i18n.t("public-payment:status.already_paid_heading"),
      body: i18n.t("public-payment:status.already_paid_body"),
    };
  }

  if (invoice) {
    return {
      mode: "pay",
      title: i18n.t("public-payment:status.title_invoice"),
      subtitle: i18n.t("public-payment:status.invoice_subtitle", { number: invoice.number }),
      dueDateLabel: formatDueDate(invoice.dueDate),
      successHeading: i18n.t("public-payment:status.success_invoice_heading"),
      successBody: i18n.t("public-payment:status.success_invoice_body"),
    };
  }

  return {
    mode: "pay",
    title: titleByKind(payment.kind),
    subtitle: null,
    dueDateLabel: null,
    successHeading: i18n.t("public-payment:status.success_heading"),
    successBody: i18n.t("public-payment:status.success_body"),
  };
}

// État d'erreur de la page publique (D-03). Le corps du 410 vient d'un réseau non fiable : validation stricte,
// seuls orgName (string) et contactEmail (string avec @, sinon null) sont repris (T-01-43).
const HTTP_GONE = 410;

export type PublicErrorState =
  | { kind: "expired"; orgName: string; contactEmail: string | null }
  | { kind: "unavailable" };

export function publicErrorState(error: unknown): PublicErrorState {
  if (!(error instanceof PublicApiError) || error.status !== HTTP_GONE) return { kind: "unavailable" };
  const body = error.body;
  if (typeof body !== "object" || body === null) return { kind: "unavailable" };
  const { orgName, contactEmail } = body as { orgName?: unknown; contactEmail?: unknown };
  if (typeof orgName !== "string" || orgName.trim() === "") return { kind: "unavailable" };
  return {
    kind: "expired",
    orgName,
    contactEmail: typeof contactEmail === "string" && contactEmail.includes("@") ? contactEmail : null,
  };
}
