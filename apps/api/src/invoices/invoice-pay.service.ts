import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { toCents } from "@kessel/shared";
import { PaymentService, STRIPE_CLIENT, type StripeLike } from "@kessel/payments";

// InvoicePayService — orchestration facturation <-> paiements (INV-08). Vit dans apps/api car le
// couplage cross-domaine invoicing<->payments est INTERDIT dans les packages domain (FOUND-05).
//
// createPayLink (CONTEXT Q2) : lien de paiement À LA DEMANDE — aucun PaymentIntent n'est créé à
//   l'émission. Crée (ou réutilise un PENDING existant) un PaymentIntent Stripe pour ttcTotal, lié via
//   Payment.invoiceId. L'appel Stripe reste HORS $transaction (T-3-resilience). client_secret JAMAIS
//   loggé (T-3-card / T-02-27).
//
// markInvoicePaid (INV-08, T-02-25) : sur payment_intent.succeeded d'un Payment portant invoiceId, la
//   facture passe ISSUED->PAID forward-only + paidAt. IDEMPOTENT : updateMany gardé status='ISSUED' ->
//   0 ligne si déjà PAID (rejouer l'event = no-op). Org résolue via le Payment (jamais metadata, T-3-iso).

type InvoiceRow = {
  id: string;
  status: string;
  projectId: string | null;
  ttcTotal: { toString(): string } | null;
};

type PendingPaymentRow = {
  id: string;
  stripePaymentIntentId: string;
};

@Injectable()
export class InvoicePayService {
  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(STRIPE_CLIENT) private readonly stripe: StripeLike,
  ) {}

  // INV-08 : génère/réutilise le lien de paiement d'une facture ÉMISE. 404 si absente/cross-org
  // (forOrg), 400 si non ISSUED. Retourne { clientSecret } — jamais loggé (T-3-card).
  async createPayLink(orgId: string, id: string): Promise<{ clientSecret: string }> {
    const invoice = (await forOrg(orgId).invoice.findFirst({
      where: { id },
    })) as unknown as InvoiceRow | null;
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    if (invoice.status !== "ISSUED") {
      throw new BadRequestException(
        "Lien de paiement disponible uniquement sur une facture émise.",
      );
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
        // T-3-card : client_secret JAMAIS loggé.
        return { clientSecret: pi.client_secret };
      }
    }

    // Sinon : création à la demande. amountCents = ttcTotal server-side (T-3-amount, decimal->cents).
    const amountCents = toCents(invoice.ttcTotal.toString());
    const { clientSecret } = await this.payments.createInvoicePayLink({
      orgId,
      invoiceId: id,
      projectId: invoice.projectId,
      amountCents,
    });
    return { clientSecret };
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
