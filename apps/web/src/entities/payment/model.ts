import { i18n } from "@/shared/i18n";

// PAYMENT_STATUS_META — SOURCE UNIQUE du mapping statut -> (label + classes badge), 03-UI-SPEC §Color.
// Réutilisé partout : badge statut paiement dans le détail projet, portail client.
// Palette : yellow (en attente), green (payé), red (échoué) — cohérent avec PROJECT_STATUS_META.
// Les libellés sont des getters : la langue est lue à chaque lecture, jamais à l'import.
export const PAYMENT_STATUS_META: Record<"PENDING" | "PAID" | "FAILED", { label: string; badge: string }> = {
  PENDING: {
    get label() {
      return i18n.t("invoice:payment.status.pending");
    },
    badge: "bg-yellow-100 text-yellow-700",
  },
  PAID: {
    get label() {
      return i18n.t("invoice:payment.status.paid");
    },
    badge: "bg-green-100 text-green-700",
  },
  FAILED: {
    get label() {
      return i18n.t("invoice:payment.status.failed");
    },
    badge: "bg-red-100 text-red-700",
  },
};

/** Représentation d'un paiement côté client (PAY-05 dashboard agence). */
export type Payment = {
  id: string;
  kind: "DEPOSIT" | "BALANCE" | "INVOICE";
  status: "PENDING" | "PAID" | "FAILED";
  amountCents: number;
  currency: string;
};

// Libellé par nature de paiement, lu à l'appel. INVOICE (règlement de facture) n'est jamais affiché comme un solde (WR-03).
export const PAYMENT_KIND_LABEL: Record<Payment["kind"], string> = {
  get DEPOSIT() {
    return i18n.t("invoice:payment.kind.deposit");
  },
  get BALANCE() {
    return i18n.t("invoice:payment.kind.balance");
  },
  get INVOICE() {
    return i18n.t("invoice:payment.kind.invoice");
  },
};

// D-17 : un solde en attente n'est jamais montré (le serveur ne l'expose plus, ce filtre est un second filet).
// Un solde payé ou échoué garde son libellé.
export function isHiddenPayment(payment: Pick<Payment, "kind" | "status">): boolean {
  return payment.kind === "BALANCE" && payment.status === "PENDING";
}
