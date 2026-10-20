import { PublicApiError } from "@/shared/api/public-client";
import type { PublicPayment } from "./api";

// Logique pure d'affichage de la page publique /pay/:token (acompte, solde ou facture). Aucun accès DOM :
// testable en environnement node. Ne produit que des libellés dérivés de champs déjà publics (T-6-46).

const INVOICE_AMOUNT_TITLE = "Montant à régler";

const TITLE_BY_KIND: Record<PublicPayment["kind"], string> = {
  DEPOSIT: "Régler votre acompte",
  BALANCE: "Régler le solde",
  INVOICE: INVOICE_AMOUNT_TITLE,
};
const ISO_DATE_LENGTH = 10; // "YYYY-MM-DD" : la date calendaire, sans l'heure ni le fuseau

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
  const [year, month, day] = dueDate.slice(0, ISO_DATE_LENGTH).split("-");
  return `Échéance : ${day}/${month}/${year}`;
}

export function publicPaymentDisplay(payment: PublicPayment): PublicPaymentDisplay {
  const invoice = payment.invoice ?? null;

  // Jamais de formulaire sans clientSecret, même si le serveur n'a pas posé `alreadyPaid`.
  if (payment.alreadyPaid || payment.clientSecret === null) {
    return {
      mode: "alreadyPaid",
      heading: invoice ? "Facture déjà payée" : "Paiement déjà effectué",
      body: invoice
        ? "Cette facture a déjà été réglée. Aucun paiement supplémentaire n'est nécessaire."
        : "Ce paiement a déjà été réglé. Aucun paiement supplémentaire n'est nécessaire.",
    };
  }

  if (invoice) {
    return {
      mode: "pay",
      title: INVOICE_AMOUNT_TITLE,
      subtitle: `Facture ${invoice.number}`,
      dueDateLabel: formatDueDate(invoice.dueDate),
      successHeading: "Paiement reçu. Merci !",
      successBody: "Votre paiement a bien été enregistré.",
    };
  }

  return {
    mode: "pay",
    title: TITLE_BY_KIND[payment.kind],
    subtitle: null,
    dueDateLabel: null,
    successHeading: "Paiement confirmé",
    successBody: "Merci. Votre paiement a bien été enregistré.",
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
