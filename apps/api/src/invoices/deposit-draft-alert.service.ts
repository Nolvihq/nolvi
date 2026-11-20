import { Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma } from "@kessel/db";
import type { MissingLegalField } from "@kessel/shared";
import { MAILER, type MailerPort } from "../mail/mailer.port";
import { resolveMailLocale } from "../mail/templates/mail-helpers";
import { renderDepositDraftAlertEmail } from "../mail/templates/templates";

// Alerte de l'owner (D-02, D-04) : un acompte est encaissé mais sa facture reste en brouillon faute d'identité
// légale, et/ou parce que sa TVA a été calculée au taux par défaut de l'org (budget illisible, G-03-10). Envoyée UNIQUEMENT à la création du brouillon (l'appelant ne la déclenche pas sur un rejeu).
//
// Ne lève jamais : le paiement est déjà PAID, un email perdu ne doit pas faire rejouer le webhook (C-01, T-3-23).
// T-3-22 : journaux limités au type d'erreur et à l'id de la facture, jamais le destinataire ni le message brut.
// T-3-24 : le lien est construit depuis APP_ORIGIN et l'id UUID de la facture ; le HTML est échappé par le gabarit.

@Injectable()
export class DepositDraftAlertService {
  private readonly logger = new Logger(DepositDraftAlertService.name);

  constructor(@Inject(MAILER) private readonly mailer: MailerPort) {}

  async notifyOwner(
    orgId: string,
    invoiceId: string,
    missing: readonly MissingLegalField[],
    rateFallback: { vatRate: number } | null,
  ): Promise<void> {
    try {
      if (!this.mailer.configured) return;
      const to = await this.ownerEmail(orgId);
      if (!to) return;
      const org = await basePrisma.organization.findUnique({
        where: { id: orgId },
        select: { name: true, logo: true, brandColor: true, defaultLocale: true },
      });
      if (!org) return;
      const rendered = renderDepositDraftAlertEmail(
        {
          branding: { orgName: org.name, logo: org.logo, brandColor: org.brandColor },
          missing,
          rateFallback,
          draftUrl: `${this.appOrigin()}/invoices/${invoiceId}`,
        },
        resolveMailLocale(org.defaultLocale),
      );
      await this.mailer.send({
        to,
        ...rendered,
        fromName: org.name,
        meta: { kind: "deposit-draft-alert", resourceId: invoiceId },
      });
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Alerte du brouillon d'acompte ${invoiceId} : envoi impossible (${type})`);
    }
  }

  // Premier owner de l'org (table Better Auth `member`, hors schema.prisma : SQL paramétré).
  private async ownerEmail(orgId: string): Promise<string | null> {
    const rows = await basePrisma.$queryRaw<{ email: string }[]>`
      SELECT u."email" FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ${orgId} AND m."role" = 'owner'
      ORDER BY m."createdAt" LIMIT 1
    `;
    return rows[0]?.email ?? null;
  }

  private appOrigin(): string {
    return (process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
  }
}
