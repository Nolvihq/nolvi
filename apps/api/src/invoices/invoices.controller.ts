import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { forOrg } from "@kessel/db";
import {
  CreditNoteService,
  FacturxClientService,
  InvoiceIssueService,
  InvoicePdfService,
  InvoicingService,
  toFacturxPayload,
} from "@kessel/invoicing";
import { StorageService, facturxPdfKey } from "@kessel/proposals";
import type { InvoiceDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { InvoicesReadService, type InvoiceListItem } from "./invoices-read.service";
import { InvoicePayService } from "./invoice-pay.service";
import { CreateInvoiceDto } from "./dto/create-invoice.dto";
import { UpdateInvoiceDto } from "./dto/update-invoice.dto";

// GET/POST/PATCH/DELETE /api/invoices (INV-01/02/03/05/07) — derrière l'AuthGuard global, préfixe "api/".
// Scoping org : orgId = session.activeOrganizationId (requireOrg), source canonique Better Auth. Aucune
// restriction de rôle (member autorisé), aligné sur le CRUD time-entries/proposals.
//
// IMMUTABILITÉ (INV-05, T-02-22) : PATCH/DELETE d'une facture ISSUED -> 403 (assertDraft dans le domaine).
// IDOR PDF (T-02-20) : GET :id/pdf fait le fetch forOrg (getForOrg) AVANT tout accès MinIO -> cross-org
// = 404, jamais de getObject sur une facture d'une autre org.
@Controller("api/invoices")
export class InvoicesController {
  private readonly logger = new Logger(InvoicesController.name);

  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
    @Inject(InvoiceIssueService) private readonly issue: InvoiceIssueService,
    @Inject(CreditNoteService) private readonly creditNote: CreditNoteService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoicePayService) private readonly invoicePay: InvoicePayService,
    @Inject(FacturxClientService) private readonly facturx: FacturxClientService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  // INV-07/10 : liste des factures de l'org, plus récentes d'abord, avec overdue dérivé.
  // ?overdue=true -> ne renvoie que les ISSUED en retard (relances INV-10).
  @Get()
  async list(
    @Session() session: UserSession<typeof auth>,
    @Query("overdue") overdue?: string,
  ): Promise<InvoiceListItem[]> {
    return this.invoicesRead.list(requireOrg(session), { overdueOnly: overdue === "true" });
  }

  @Post()
  async create(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: CreateInvoiceDto,
  ): Promise<InvoiceDto> {
    return this.invoicing.createDraft(requireOrg(session), session.user.id, dto);
  }

  @Patch(":id")
  async update(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: UpdateInvoiceDto,
  ): Promise<InvoiceDto> {
    return this.invoicing.updateDraft(requireOrg(session), id, dto);
  }

  @Delete(":id")
  async remove(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<void> {
    return this.invoicing.deleteDraft(requireOrg(session), id);
  }

  // INV-05/06 : DRAFT -> ISSUED (numéro FA gapless + snapshots TVA/identité figés). Après émission,
  // best-effort renderAndStore du PDF (clé invoices/{orgId}/{invoiceId}/invoice.pdf) : un échec de
  // stockage ne fait PAS échouer une facture légalement émise — GET :id/pdf ré-rend à la demande.
  // FX-03 : puis génération Factur-X best-effort (service Python), TOUJOURS après le commit d'émission,
  // hors de toute transaction — voir generateFacturx.
  @Post(":id/issue")
  async issueInvoice(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const dto = await this.issue.issueInvoice(orgId, id);
    try {
      await this.invoicePdf.renderAndStore(orgId, dto);
    } catch {
      // Stockage PDF best-effort : l'émission est déjà committée (numéro alloué). Le endpoint PDF
      // dispose d'un fallback render-on-demand -> pas de 500 sur un stockage objet transitoirement KO.
    }
    const facturxStatus = await this.generateFacturx(orgId, dto);
    return { ...dto, facturxStatus };
  }

  // FX-03 : génération Factur-X best-effort. Ne lève JAMAIS : service Python KO / payload refusé / MinIO
  // ou update KO -> FAILED, la facture reste ISSUED. Une régénération échouée ne dégrade pas un artefact
  // déjà DONE (snapshots figés -> le facturx.pdf stocké reste valable). Retourne le statut résultant.
  private async generateFacturx(orgId: string, dto: InvoiceDto): Promise<"DONE" | "FAILED"> {
    try {
      const pdf = await this.facturx.generateFacturx(toFacturxPayload(dto));
      if (pdf) {
        await this.storage.putFacturxPdf(orgId, dto.id, pdf);
        await this.invoicesRead.setFacturxStatus(orgId, dto.id, "DONE");
        return "DONE";
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Factur-X facture ${dto.id} : échec de génération/stockage (${err instanceof Error ? err.message : "unknown"})`,
      );
    }
    if (dto.facturxStatus === "DONE") return "DONE";
    try {
      await this.invoicesRead.setFacturxStatus(orgId, dto.id, "FAILED");
    } catch {
      this.logger.warn(`Factur-X facture ${dto.id} : statut FAILED non enregistré`);
    }
    return "FAILED";
  }

  // INV-09 : avoir (CREDIT_NOTE, série AV) contre une facture émise. DRAFT -> 403, cross-org -> 404.
  @Post(":id/credit-note")
  async creditNoteFor(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    return this.creditNote.createCreditNote(requireOrg(session), id);
  }

  // INV-08 (CONTEXT Q2) : lien de paiement À LA DEMANDE d'une facture ÉMISE. Crée/réutilise un
  // PaymentIntent Stripe pour ttcTotal (Payment.invoiceId) — la capture (payment_intent.succeeded)
  // transitionnera la facture ISSUED->PAID. 404 cross-org, 400 si non ISSUED. client_secret non loggé.
  @Post(":id/pay-link")
  async payLink(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<{ clientSecret: string }> {
    return this.invoicePay.createPayLink(requireOrg(session), id);
  }

  // INV-10 (CONTEXT Q3) : relance RECORD-ONLY sur une facture ÉMISE EN RETARD. Aucun email (pas de
  // mailer dans le stack — envoi réel déféré). Enregistre lastReminderAt = now + reminderCount++.
  // Rejette (400) toute relance sur une facture DRAFT/PAID ou non échue (guard status + dueDate).
  @Post(":id/reminder")
  async sendReminder(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const invoice = (await forOrg(orgId).invoice.findFirst({ where: { id } })) as
      | { status: string; dueDate: Date | null }
      | null;
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    const overdue = invoice.dueDate != null && invoice.dueDate.getTime() < Date.now();
    if (invoice.status !== "ISSUED" || !overdue) {
      throw new BadRequestException(
        "Relance possible uniquement sur une facture émise en retard.",
      );
    }
    // Record-only : lastReminderAt + reminderCount (increment: 1) — surfacés dans la liste (INV-10).
    await forOrg(orgId).invoice.update({
      where: { id },
      data: { lastReminderAt: new Date(), reminderCount: { increment: 1 } } as never,
    });
    const dto = await this.invoicesRead.getForOrg(orgId, id);
    if (!dto) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    return dto;
  }

  // INV-07 : téléchargement du PDF. GARDE IDOR (T-02-20) — getForOrg AVANT tout accès MinIO : une
  // facture d'une autre org est invisible sous forOrg -> 404, jamais de getObject cross-org.
  @Get(":id/pdf")
  async downloadPdf(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<StreamableFile> {
    const orgId = requireOrg(session);
    const invoice = await this.invoicesRead.getForOrg(orgId, id);
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    const buf = await this.invoicePdf.getOrRender(orgId, invoice);
    return new StreamableFile(buf, {
      type: "application/pdf",
      disposition: `attachment; filename="facture-${id}.pdf"`,
    });
  }

  // FX-03 : téléchargement du PDF Factur-X (artefact distinct du PDF visuel). GARDE IDOR (T-3-16) —
  // getForOrg AVANT tout accès MinIO ; 404 tant que facturxStatus != DONE (jamais de rendu à la demande :
  // ce PDF vient exclusivement du service Python).
  @Get(":id/facturx")
  async downloadFacturx(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<StreamableFile> {
    const orgId = requireOrg(session);
    const invoice = await this.invoicesRead.getForOrg(orgId, id);
    if (!invoice || invoice.facturxStatus !== "DONE") {
      throw new NotFoundException("PDF Factur-X indisponible pour cette facture.");
    }
    let buf: Buffer;
    try {
      buf = await this.storage.getFacturxPdf(facturxPdfKey(orgId, id));
    } catch {
      throw new NotFoundException("PDF Factur-X indisponible pour cette facture.");
    }
    return new StreamableFile(buf, {
      type: "application/pdf",
      disposition: `attachment; filename="facturx-${id}.pdf"`,
    });
  }

  // FX-03 (OQ-5) : rejoue la génération Factur-X d'une facture ÉMISE (service redémarré, FAILED à relancer).
  // Owner-only (T-3-17). Repart des snapshots figés (T-3-20) : aucun recalcul de totaux. DRAFT -> 400,
  // cross-org -> 404. Idempotent : écrase la même clé MinIO.
  @Post(":id/facturx/regenerate")
  @OrgRoles(["owner"])
  async regenerateFacturx(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const invoice = await this.invoicesRead.getForOrg(orgId, id);
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    if (invoice.status !== "ISSUED" && invoice.status !== "PAID") {
      throw new BadRequestException("Factur-X possible uniquement sur une facture émise.");
    }
    const facturxStatus = await this.generateFacturx(orgId, invoice);
    return { ...invoice, facturxStatus };
  }
}
