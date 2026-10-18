import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { toCents, type InvoicePayLinkDto } from "@kessel/shared";
import {
  PaymentService,
  STRIPE_CLIENT,
  type StripeLike,
  derivePaymentToken,
  hashPaymentToken,
} from "@kessel/payments";

// InvoicePayService — orchestration facturation <-> paiements (INV-08). Vit dans apps/api car le
// couplage cross-domaine invoicing<->payments est INTERDIT dans les packages domain (FOUND-05).
//
// createPayLink (CONTEXT Q2, D-10, D-20) : lien de paiement À LA DEMANDE — aucun PaymentIntent n'est
//   créé à l'émission. Crée (ou réutilise un PENDING existant) un PaymentIntent Stripe pour ttcTotal, lié
//   via Payment.invoiceId, et renvoie { clientSecret, paymentToken, url }. Le token public est DÉRIVÉ
//   (HMAC du secret serveur + id du Payment) : stable, sans expiration, seul son hash est stocké.
//   Facture avoirée / avoir : jamais payables (D-17). L'appel Stripe reste HORS $transaction
//   (T-3-resilience). client_secret et token JAMAIS loggés (T-3-card / T-02-27).
//
// markInvoicePaid (INV-08, T-02-25) : sur payment_intent.succeeded d'un Payment portant invoiceId, la
//   facture passe ISSUED->PAID forward-only + paidAt. IDEMPOTENT : updateMany gardé status='ISSUED' ->
//   0 ligne si déjà PAID (rejouer l'event = no-op). Org résolue via le Payment (jamais metadata, T-3-iso).

type InvoiceRow = {
  id: string;
  status: string;
  docType: string;
  projectId: string | null;
  ttcTotal: { toString(): string } | null;
};

type PendingPaymentRow = {
  id: string;
  stripePaymentIntentId: string;
  paymentTokenHash: string | null;
};

@Injectable()
export class InvoicePayService {
  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
  ) {}

  // Secret HMAC du token public : requis au boot (Better Auth), jamais de valeur par défaut.
  private tokenSecret(): string {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret) {
      throw new Error("BETTER_AUTH_SECRET manquant : lien de paiement indisponible");
    }
    return secret;
  }

  // URL publique de la page de paiement (même origine que le lien de proposition).
  private payUrl(token: string): string {
    const origin = (process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
    return `${origin}/pay/${token}`;
  }

  // INV-08 : génère/réutilise le lien de paiement d'une facture ÉMISE. 404 si absente/cross-org
  // (forOrg), 400 si avoir, avoirée ou non ISSUED. client_secret et token JAMAIS loggés (T-3-card).
  async createPayLink(orgId: string, id: string): Promise<InvoicePayLinkDto> {
    const secret = this.tokenSecret();
    const invoice = (await forOrg(orgId).invoice.findFirst({
      where: { id },
    })) as unknown as InvoiceRow | null;
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    if (invoice.docType === "CREDIT_NOTE") {
      throw new BadRequestException("Lien de paiement indisponible pour un avoir.");
    }
    if (invoice.status !== "ISSUED") {
      throw new BadRequestException(
        "Lien de paiement disponible uniquement sur une facture émise.",
      );
    }
    // D-17 : une facture annulée par un avoir n'est plus payable.
    const creditNote = await forOrg(orgId).invoice.findFirst({ where: { correctedInvoiceId: id } });
    if (creditNote) {
      throw new BadRequestException("Facture annulée par un avoir : paiement impossible.");
    }
    if (invoice.ttcTotal == null) {
      throw new BadRequestException("Facture sans total TTC — émission incomplète.");
    }

    // Réutilise le PaymentIntent PENDING déjà émis pour cette facture (pas de doublon de PI).
    const existing = (await forOrg(orgId).payment.findFirst({
      where: { invoiceId: id, status: "PENDING" },
      orderBy: { createdAt: "desc" },
    })) as unknown as PendingPaymentRow | null;
    if (existing) {
      const pi = await this.stripe.paymentIntents.retrieve(existing.stripePaymentIntentId);
      if (pi.client_secret) {
        const paymentToken = derivePaymentToken(secret, existing.id);
        const paymentTokenHash = hashPaymentToken(paymentToken);
        // Re-hash paresseux : un Payment antérieur à Phase 6 porte un hash aléatoire.
        if (existing.paymentTokenHash !== paymentTokenHash) {
          await forOrg(orgId).payment.update({
            where: { id: existing.id },
            data: { paymentTokenHash },
          });
        }
        // T-3-card : client_secret JAMAIS loggé.
        return { clientSecret: pi.client_secret, paymentToken, url: this.payUrl(paymentToken) };
      }
    }

    // Sinon : création à la demande. amountCents = ttcTotal server-side (T-3-amount, decimal->cents).
    const amountCents = toCents(invoice.ttcTotal.toString());
    const { clientSecret, paymentToken } = await this.payments.createInvoicePayLink({
      orgId,
      invoiceId: id,
      projectId: invoice.projectId,
      amountCents,
      tokenSecret: secret,
    });
    return { clientSecret, paymentToken, url: this.payUrl(paymentToken) };
  }

  // INV-08 (T-02-25) : transition forward-only ISSUED->PAID, idempotente. updateMany gardé
  // status='ISSUED' -> un rejeu (ou un Payment déjà PAID) ne re-transitionne jamais la facture.
  async markInvoicePaid(orgId: string, invoiceId: string): Promise<void> {
    await forOrg(orgId).invoice.updateMany({
      where: { id: invoiceId, status: "ISSUED" },
      data: { status: "PAID", paidAt: new Date() } as never,
    });
  }
}
