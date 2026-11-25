import { i18n } from "@/shared/i18n";

// PAYMENT_STATUS_META — SOURCE UNIQUE du mapping statut -> (label traduit + classes badge), 04-UI-SPEC
// §Color. Copié verbatim depuis apps/web/src/entities/payment/model.ts.
// Palette : yellow (en attente), green (payé), red (échoué).
// Le label est un getter : il se résout à la lecture dans la langue active, jamais à l'import.
export const PAYMENT_STATUS_META: Record<
  "PENDING" | "PAID" | "FAILED",
  { readonly label: string; badge: string }
> = {
  PENDING: {
    get label() {
      return i18n.t("portal:payment.status.pending");
    },
    badge: "bg-yellow-100 text-yellow-700",
  },
  PAID: {
    get label() {
      return i18n.t("portal:payment.status.paid");
    },
    badge: "bg-green-100 text-green-700",
  },
  FAILED: {
    get label() {
      return i18n.t("portal:payment.status.failed");
    },
    badge: "bg-red-100 text-red-700",
  },
};

/** Représentation d'un paiement côté portail client. */
export type Payment = {
  id: string;
  kind: "DEPOSIT" | "BALANCE" | "INVOICE";
  status: "PENDING" | "PAID" | "FAILED";
  amountCents: number;
  currency: string;
};

// Libellé par nature de paiement, résolu à la lecture dans la langue active.
// INVOICE (règlement de facture) n'est jamais affiché comme un solde (WR-03).
export const PAYMENT_KIND_LABEL: { readonly [K in Payment["kind"]]: string } = {
  get DEPOSIT() {
    return i18n.t("portal:payment.kind.deposit");
  },
  get BALANCE() {
    return i18n.t("portal:payment.kind.balance");
  },
  get INVOICE() {
    return i18n.t("portal:payment.kind.invoice");
  },
};

// D-17 : un solde en attente n'est jamais montré (le serveur ne l'expose plus, ce filtre est un second filet).
// Un solde payé ou échoué garde son libellé.
export function isHiddenPayment(payment: Pick<Payment, "kind" | "status">): boolean {
  return payment.kind === "BALANCE" && payment.status === "PENDING";
}
