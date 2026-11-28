import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Logger,
  PayloadTooLargeException,
} from "@nestjs/common";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import { InvoicePdfService } from "@kessel/invoicing";
import { StorageService, facturxPdfKey } from "@kessel/proposals";
import type { DepositEmailStatus, InvoiceDto, InvoicePayLinkDto } from "@kessel/shared";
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

// Statuts d'une tentative d'envoi automatique d'acompte (D-19) : valeurs fixes, jamais un message d'erreur.
type DepositSendOutcome = Exclude<DepositEmailStatus, "PENDING">;

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export type InvoiceEmailKind = "invoice" | "reminder";

export interface SendInvoiceEmailOptions {
  to: string;
  locale?: string;
  kind: InvoiceEmailKind;
}

const CENTS_PER_EURO = 100;

// Refus utilisateur : message français conservé, clé du catalogue mail.json traduite par le filtre de bord (I18N-01).
function sendFailedException(kind: InvoiceEmailKind): BadGatewayException {
  return kind === "invoice"
    ? new BadGatewayException({
        message: "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
        i18nKey: "mail.send_failed",
      })
    : new BadGatewayException({
        message: "Impossible d'envoyer la relance. Réessayez.",
        i18nKey: "mail.reminder_send_failed",
      });
}

interface OrgMailContext {
  name: string;
  defaultLocale: string | null;
  branding: MailBranding;
}

// G-03-6 : date d'encaissement figée sur une facture d'acompte, null pour toute autre facture.
function depositCollectedAt(invoice: InvoiceDto): Date | null {
  if (invoice.depositPaymentId == null || !invoice.depositSnapshot) return null;
  return new Date(invoice.depositSnapshot.collectedAt);
}

@Injectable()
export class InvoiceEmailService {
  private readonly logger = new Logger(InvoiceEmailService.name);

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
        // Un acompte naît payé : aucune échéance à mentionner.
        dueDate: invoice.dueDate && invoice.depositPaymentId == null ? new Date(invoice.dueDate) : null,
        payUrl: payLink?.url ?? null,
        payLinkExpiresAt: payLink ? new Date(payLink.expiresAt) : null,
        depositCollectedAt: depositCollectedAt(invoice),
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
      if (err instanceof MailerError) throw sendFailedException(opts.kind);
      throw err;
    }

    // D-06.2 / T-01-49 : compteur incrémenté APRÈS envoi réussi seulement.
    if (opts.kind === "reminder") await this.recordReminder(orgId, invoiceId);
    // D-19 : un renvoi réussi d'une facture d'acompte efface l'échec affiché sur la fiche.
    if (opts.kind === "invoice" && invoice.depositPaymentId != null) {
      await this.recordDepositEmail(orgId, invoiceId, "SENT");
    }
    return { sent: true, to: opts.to };
  }

  // D-19 : envoi automatique d'une facture d'acompte émise. Ne lève JAMAIS : l'émission est déjà committée, un
  // échec devient un statut fixe persisté (FAILED, NO_SMTP, NO_RECIPIENT), sans message brut (T-3-22).
  async sendDepositInvoiceAutomatically(orgId: string, invoice: InvoiceDto): Promise<DepositEmailStatus> {
    const outcome = await this.attemptDepositSend(orgId, invoice);
    // SENT est déjà écrit par `send` ; seuls les échecs restent à enregistrer.
    if (outcome !== "SENT") await this.recordDepositEmail(orgId, invoice.id, outcome);
    return outcome;
  }

  // 03 WR-02 : enregistre l'échec d'une livraison automatique qui a levé AVANT ou HORS de l'envoi (réservation,
  // génération du document). Le statut FAILED déclenche l'avis déjà affiché sur la fiche. Ne lève JAMAIS : appelée
  // depuis un catch, un échec d'écriture ne doit pas faire rejouer le webhook (T-3-22, journal limité au type).
  // 07.1 WR-01 : écriture conditionnelle (compare-and-set sur PENDING) : un envoi qui a abouti entre-temps (SENT,
  // renvoi manuel) n'est jamais réécrit en FAILED. Retourne true si la ligne est bien passée à FAILED.
  async recordFailedDelivery(orgId: string, invoiceId: string): Promise<boolean> {
    try {
      const { count } = await forOrg(orgId).invoice.updateMany({
        where: { id: invoiceId, depositEmailStatus: "PENDING" },
        data: { depositEmailStatus: "FAILED", depositEmailAt: new Date() } satisfies Prisma.InvoiceUncheckedUpdateManyInput,
      });
      return count > 0;
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Facture d'acompte ${invoiceId} : statut d'email non enregistré (${type})`);
      return false;
    }
  }

  private async attemptDepositSend(orgId: string, invoice: InvoiceDto): Promise<DepositSendOutcome> {
    if (!this.mailer.configured) return "NO_SMTP";
    try {
      const to = await this.depositRecipient(orgId, invoice.projectId);
      if (!to) return "NO_RECIPIENT";
      await this.send(orgId, invoice.id, { to, kind: "invoice" });
      return "SENT";
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Facture d'acompte ${invoice.id} : envoi automatique en échec (${type})`);
      return "FAILED";
    }
  }

  // T-3-21 : contact du deal relu via le projet de la facture, filtré par orgId, jamais tiré d'un événement.
  private async depositRecipient(orgId: string, projectId: string | null): Promise<string | null> {
    if (!projectId) return null;
    const project = await basePrisma.project.findFirst({
      where: { id: projectId, orgId },
      select: { deal: { select: { contact: { select: { email: true } } } } },
    });
    const email = project?.deal.contact.email.trim();
    return email ? email : null;
  }

  // Statut d'envoi d'un acompte, jamais bloquant : un échec d'écriture ne doit pas faire croire à un échec d'envoi.
  private async recordDepositEmail(orgId: string, invoiceId: string, status: DepositEmailStatus): Promise<void> {
    try {
      await forOrg(orgId).invoice.update({
        where: { id: invoiceId },
        data: { depositEmailStatus: status, depositEmailAt: new Date() } satisfies Prisma.InvoiceUncheckedUpdateInput,
      });
    } catch (err: unknown) {
      const type = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Facture d'acompte ${invoiceId} : statut d'email non enregistré (${type})`);
    }
  }

  private async assertSendable(orgId: string, invoiceId: string, kind: InvoiceEmailKind): Promise<InvoiceDto> {
    if (!this.mailer.configured) throw new ConflictException({ message: "SMTP non configuré", i18nKey: "mail.smtp_not_configured" });
    const invoice = await this.invoicesRead.getForOrg(orgId, invoiceId);
    if (!invoice) throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "mail.invoice_not_found",
      });
    if (invoice.docType === "CREDIT_NOTE" || (invoice.status !== "ISSUED" && invoice.status !== "PAID")) {
      throw new BadRequestException({
        message: "Envoi possible uniquement sur une facture émise.",
        i18nKey: "mail.invoice_not_sendable",
      });
    }
    if (kind === "reminder") {
      // WR-01 / WR-02 : même définition du retard que la liste et que la relance record-only.
      const overdue = await this.invoicesRead.isOverdue(orgId, invoiceId);
      if (invoice.status !== "ISSUED" || !overdue) throw new BadRequestException({
          message: "Relance possible uniquement sur une facture émise en retard.",
          i18nKey: "mail.reminder_not_overdue",
        });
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
    if (content.length > MAX_ATTACHMENT_BYTES) throw new PayloadTooLargeException({
        message: "Le PDF dépasse 10 Mo : copiez le lien de paiement et envoyez la facture manuellement.",
        i18nKey: "mail.attachment_too_large",
      });
    // T-01-51 : nom de fichier assaini.
    const safeName = (invoice.invoiceNumber ?? invoice.id).replace(/[^A-Za-z0-9_-]/g, "-");
    return { filename: `${safeName}.pdf`, content, contentType: "application/pdf" };
  }

  private async orgContext(orgId: string): Promise<OrgMailContext> {
    const org = await basePrisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, logo: true, brandColor: true, defaultLocale: true },
    });
    if (!org) throw new NotFoundException({ message: "Organisation introuvable", i18nKey: "mail.org_not_found" });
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
