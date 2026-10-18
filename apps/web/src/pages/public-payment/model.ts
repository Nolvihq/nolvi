import type { PublicPayment } from "./api";

// Logique pure d'affichage de la page publique /pay/:token (acompte, solde ou facture). Aucun accès DOM :
// testable en environnement node. Ne produit que des libellés dérivés de champs déjà publics (T-6-46).

const TITLE_BY_KIND: Record<PublicPayment["kind"], string> = {
  DEPOSIT: "Régler votre acompte",
  BALANCE: "Régler le solde",
};

const INVOICE_AMOUNT_TITLE = "Montant à régler";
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
