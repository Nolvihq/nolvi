import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from "@nestjs/common";
import { basePrisma, forOrg } from "@kessel/db";
import { InvoicePdfService } from "@kessel/invoicing";
import { StorageService, facturxPdfKey } from "@kessel/proposals";
import type { InvoiceDto, InvoicePayLinkDto } from "@kessel/shared";
import { MAILER, MailerError, type MailAttachment, type MailerPort } from "../mail/mailer.port";
import type { MailBranding } from "../mail/templates/layout";
import { resolveMailLocale } from "../mail/templates/mail-helpers";
import { renderInvoiceEmail, renderReminderEmail } from "../mail/templates/templates";
import { resolveOrgContactEmail } from "../shared/org-contact";
import { InvoicePayService } from "./invoice-pay.service";
import { InvoicesReadService } from "./invoices-read.service";

// Envoi d'une facture et relance par email (PROD-06, D-06.2/D-06.3).
// D-07 : sans SMTP -> 409 ; AUCUN log de lien, token ou PDF (seuls type + id ressource sont portés par le mailer).
// D-08 : From = nom de l'agence ; Reply-To = Organization.contactEmail seul (jamais l'email de l'owner).
// D-09 : langue = `locale` demandé, sinon Organization.defaultLocale, repli FR.
// RECUR-04 (phase 5) réutilisera `send` hors HTTP.

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export type InvoiceEmailKind = "invoice" | "reminder";

export interface SendInvoiceEmailOptions {
  to: string;
  locale?: string;
  kind: InvoiceEmailKind;
}

const CENTS_PER_EURO = 100;
const SMTP_NOT_CONFIGURED = "SMTP non configuré";
const NOT_FOUND_MESSAGE = "Facture introuvable dans l'organisation.";
const NOT_SENDABLE_MESSAGE = "Envoi possible uniquement sur une facture émise.";
const NOT_OVERDUE_MESSAGE = "Relance possible uniquement sur une facture émise en retard.";
const ATTACHMENT_TOO_LARGE_MESSAGE =
  "Le PDF dépasse 10 Mo : copiez le lien de paiement et envoyez la facture manuellement.";
const SEND_FAILED: Record<InvoiceEmailKind, string> = {
  invoice: "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
  reminder: "Impossible d'envoyer la relance. Réessayez.",
};

interface OrgMailContext {
  name: string;
  defaultLocale: string | null;
  branding: MailBranding;
}

@Injectable()
export class InvoiceEmailService {
  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable.
  constructor(
    @Inject(MAILER) private readonly mailer: MailerPort,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoicePayService) private readonly invoicePay: InvoicePayService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  async send(orgId: string, invoiceId: string, opts: SendInvoiceEmailOptions): Promise<{ sent: true; to: string }> {
    const invoice = await this.assertSendable(orgId, invoiceId, opts.kind);
    const payLink = await this.payLinkFor(orgId, invoice);
    // La relance ne joint pas le PDF : le lien de paiement suffit.
    const attachments = opts.kind === "invoice" ? [await this.attachmentFor(orgId, invoice)] : undefined;
    const org = await this.orgContext(orgId);
    const contactEmail = await resolveOrgContactEmail(orgId);

    const render = opts.kind === "invoice" ? renderInvoiceEmail : renderReminderEmail;
    const rendered = render(
      {
        branding: org.branding,
        invoiceNumber: invoice.invoiceNumber ?? invoice.id,
        amountTtcCents: Math.round(Number(invoice.ttcTotal ?? 0) * CENTS_PER_EURO),
        dueDate: invoice.dueDate ? new Date(invoice.dueDate) : null,
        payUrl: payLink?.url ?? null,
        payLinkExpiresAt: payLink ? new Date(payLink.expiresAt) : null,
      },
      resolveMailLocale(opts.locale ?? org.defaultLocale),
    );

    try {
      await this.mailer.send({
        to: opts.to,
        ...rendered,
        fromName: org.name,
        ...(contactEmail ? { replyTo: contactEmail } : {}),
        ...(attachments ? { attachments } : {}),
        meta: { kind: opts.kind, resourceId: invoiceId },
      });
    } catch (err) {
      if (err instanceof MailerError) throw new BadGatewayException(SEND_FAILED[opts.kind]);
      throw err;
    }

    // D-06.2 / T-01-49 : compteur incrémenté APRÈS envoi réussi seulement.
    if (opts.kind === "reminder") await this.recordReminder(orgId, invoiceId);
    return { sent: true, to: opts.to };
  }

  private async assertSendable(orgId: string, invoiceId: string, kind: InvoiceEmailKind): Promise<InvoiceDto> {
    if (!this.mailer.configured) throw new ConflictException(SMTP_NOT_CONFIGURED);
    const invoice = await this.invoicesRead.getForOrg(orgId, invoiceId);
    if (!invoice) throw new NotFoundException(NOT_FOUND_MESSAGE);
    if (invoice.docType === "CREDIT_NOTE" || (invoice.status !== "ISSUED" && invoice.status !== "PAID")) {
      throw new BadRequestException(NOT_SENDABLE_MESSAGE);
    }
    if (kind === "reminder") {
      // WR-01 / WR-02 : même définition du retard que la liste et que la relance record-only.
      const overdue = await this.invoicesRead.isOverdue(orgId, invoiceId);
      if (invoice.status !== "ISSUED" || !overdue) throw new BadRequestException(NOT_OVERDUE_MESSAGE);
    }
    return invoice;
  }

  // Facture ISSUED : lien actif réutilisé ou recréé si expiré. 400 (rien à régler : avoirée, net <= 0) -> pas de lien.
  private async payLinkFor(orgId: string, invoice: InvoiceDto): Promise<InvoicePayLinkDto | null> {
    if (invoice.status !== "ISSUED") return null;
    try {
      return await this.invoicePay.createPayLink(orgId, invoice.id);
    } catch (err) {
      if (err instanceof BadRequestException) return null;
      throw err;
    }
  }

  // Factur-X si DONE (repli sur le PDF visuel), plafonné à MAX_ATTACHMENT_BYTES (T-01-50).
  private async attachmentFor(orgId: string, invoice: InvoiceDto): Promise<MailAttachment> {
    let content: Buffer | null = null;
    if (invoice.facturxStatus === "DONE") {
      try {
        content = await this.storage.getFacturxPdf(facturxPdfKey(orgId, invoice.id));
      } catch {
        content = null;
      }
    }
    content ??= await this.invoicePdf.getOrRender(orgId, invoice);
    if (content.length > MAX_ATTACHMENT_BYTES) throw new PayloadTooLargeException(ATTACHMENT_TOO_LARGE_MESSAGE);
    // T-01-51 : nom de fichier assaini.
    const safeName = (invoice.invoiceNumber ?? invoice.id).replace(/[^A-Za-z0-9_-]/g, "-");
    return { filename: `${safeName}.pdf`, content, contentType: "application/pdf" };
  }

  private async orgContext(orgId: string): Promise<OrgMailContext> {
    const org = await basePrisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, logo: true, brandColor: true, defaultLocale: true },
    });
    if (!org) throw new NotFoundException("Organisation introuvable");
    return {
      name: org.name,
      defaultLocale: org.defaultLocale,
      branding: { orgName: org.name, logo: org.logo, brandColor: org.brandColor },
    };
  }

  private async recordReminder(orgId: string, invoiceId: string): Promise<void> {
    await forOrg(orgId).invoice.update({
      where: { id: invoiceId },
      data: { lastReminderAt: new Date(), reminderCount: { increment: 1 } } as never,
    });
  }
}
