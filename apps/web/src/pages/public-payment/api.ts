import { useQuery } from "@tanstack/react-query";
import { publicApi } from "@/shared/api/public-client";

// Couche data de la surface PUBLIQUE /pay/:token. Tous les appels passent par `publicApi` (fetch SANS
// credentials — jamais de cookie dashboard, garde-fou isolation T-3-web-iso). Mirror de public-proposal/api.ts.

// DTO public renvoyé par GET /api/public/payments/:token (miroir du PaymentTokenResponseDto serveur, Plan 03-03).
// client_secret : re-fetché depuis Stripe, jamais persisté (T-3-card SAQ A).
// `clientSecret` est null quand rien n'est à régler (facture déjà payée). `alreadyPaid` / `invoice` sont
// optionnels : absents pour un acompte (rétro-compatible). Aucune ligne, client ni note n'est exposé (T-6-46).
export interface PublicPayment {
  clientSecret: string | null;
  kind: "DEPOSIT" | "BALANCE" | "INVOICE";
  amountCents: number;
  currency: string;
  orgName: string;
  // Langue de l'organisation (PaymentTokenResponseDto.locale) : la page s'ouvre dans cette langue.
  locale: "fr" | "en";
  alreadyPaid?: boolean;
  invoice?: { number: string; dueDate: string | null } | null;
}

// WR-12 : le jeton vient du paramètre de route (décodé par le routeur) ; il est encodé avant insertion
// dans le chemin pour qu'un %2F ou un segment ".." ne puisse pas réorienter la requête.
export function publicPaymentPath(token: string): string {
  return `/public/payments/${encodeURIComponent(token)}`;
}

// Lecture du paiement public par token. 410 (lien de facture expiré ou révoqué) -> PublicApiError avec le
// corps { expired, orgName, contactEmail } ; 404 (token inconnu) -> PublicApiError sans nom d'agence
// (anti-énumération T-3-enum). La page traduit via publicErrorState (model.ts).
// `retry: false` pour ne pas marteler un endpoint rate-limité sur un 404 légitime.
export function usePublicPayment(token: string) {
  return useQuery<PublicPayment>({
    queryKey: ["public-payment", token],
    queryFn: () => publicApi.get<PublicPayment>(publicPaymentPath(token)),
    enabled: Boolean(token),
    retry: false,
  });
}
