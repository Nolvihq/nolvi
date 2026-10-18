// Stripe DI token + interface + payment token helpers (PAY-02, Phase 3).
//
// FOUND-05 compliant: ce fichier est une copie locale du pattern token.ts de @kessel/proposals.
// @kessel/payments N'IMPORTE PAS @kessel/proposals — l'orchestration cross-domaine est réservée à
// apps/api. Les helpers generatePaymentToken/hashPaymentToken sont identiques à generateShareToken/
// hashToken (même crypto stdlib, même sécurité T-3-enum) mais nommés séparément pour éviter
// toute dépendance inter-domaine.
import { randomBytes, createHash, createHmac } from "node:crypto";

/**
 * DI token NestJS pour le client Stripe injecté (@Inject(STRIPE_CLIENT)).
 * Découple PaymentService de la classe Stripe concrète → les e2e injectent un stub.
 */
export const STRIPE_CLIENT = Symbol("STRIPE_CLIENT");

/**
 * Interface minimale du client Stripe utilisé par PaymentService.
 * Seuls les sous-objets/méthodes effectivement appelés sont typés ici.
 * Les e2e stubent cette interface (pas le SDK Stripe entier).
 */
export interface StripeLike {
  paymentIntents: {
    create(params: {
      amount: number;
      currency: string;
      automatic_payment_methods?: { enabled: boolean; allow_redirects?: "never" | "always" };
      metadata?: Record<string, string>;
    }, options?: { idempotencyKey?: string }): Promise<{ id: string; client_secret: string | null }>;
    retrieve(id: string): Promise<{ id: string; client_secret: string | null; status?: string }>;
    // Annulation best-effort d'un PaymentIntent en attente (avoir sur facture, D-17).
    cancel(id: string): Promise<{ id: string; status?: string }>;
  };
  setupIntents: {
    create(params: {
      payment_method_types: string[];
      usage?: "off_session" | "on_session";
      metadata?: Record<string, string>;
    }): Promise<{ id: string; client_secret: string | null }>;
  };
  webhooks: {
    constructEvent(
      payload: string | Buffer,
      header: string,
      secret: string,
    ): { id: string; type: string; data: { object: unknown } };
    generateTestHeaderString(opts: {
      payload: string;
      secret: string;
    }): string;
  };
}

/**
 * Statuts Stripe d'un PaymentIntent encore capturable par le payeur (WR-10). `succeeded` et `canceled`
 * ne le sont plus : un client_secret renvoyé pour ces statuts produirait un formulaire qui échoue.
 */
const PAYABLE_PAYMENT_INTENT_STATUSES: ReadonlySet<string> = new Set([
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
  "processing",
]);

// Stripe renvoie toujours `status` ; son absence (stub de test) garde le comportement antérieur (payable).
export function isPayablePaymentIntent(pi: { status?: string }): boolean {
  return pi.status === undefined || PAYABLE_PAYMENT_INTENT_STATUSES.has(pi.status);
}

/**
 * Génère un payment token opaque à forte entropie (256 bits, base64url URL-safe).
 * Le token brut n'est exposé qu'au client via le lien de paiement — jamais persisté tel quel.
 */
export function generatePaymentToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Hash SHA-256 (hex) du payment token, destiné au stockage (Payment.paymentTokenHash @unique)
 * et au lookup public O(1) (basePrisma.findUnique, pas forOrg — T-3-enum).
 */
export function hashPaymentToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Dérive un payment token STABLE d'un paiement de facture (Phase 6, D-20) :
 * HMAC-SHA256(secret, `invoice-pay:${paymentId}`) en base64url (256 bits).
 * Le lien partagé reste identique à chaque appel sans colonne d'expiration ni stockage du token brut :
 * seul son hash est persisté dans Payment.paymentTokenHash. Le token brut n'est jamais loggé.
 */
export function derivePaymentToken(secret: string, paymentId: string): string {
  if (!secret) {
    throw new Error("Payment link secret manquant");
  }
  return createHmac("sha256", secret).update(`invoice-pay:${paymentId}`).digest("base64url");
}
