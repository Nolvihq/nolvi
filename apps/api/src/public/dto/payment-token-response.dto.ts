// DTO de réponse GET /api/public/payments/:token (PAY-02).
// Expose uniquement les champs nécessaires à la page de paiement publique.
// Pour une facture : numéro + échéance + alreadyPaid, JAMAIS de lignes, client ni notes (UI-SPEC Surface 8).
// T-3-card : client_secret transmis une seule fois via HTTPS, jamais loggé.

export class PaymentTokenResponseDto {
  clientSecret!: string | null; // null quand la facture est déjà payée (D-11)
  alreadyPaid!: boolean;
  invoice!: { number: string; dueDate: string | null } | null;
  kind!: string;
  amountCents!: number;
  currency!: string;
  orgName!: string;
  locale!: "fr" | "en"; // langue de l'organisation (defaultLocale), pour ouvrir la page dans cette langue
}
