import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@nolvi/auth";
import { forOrg } from "@nolvi/db";
import {
  CreditNoteService,
  InvoicePdfService,
  InvoicingService,
} from "@nolvi/invoicing";
import { StorageService, facturxPdfKey } from "@nolvi/proposals";
import type {
  AvailableDepositDto,
  BillableTimeListDto,
  InvoiceDetailDto,
  InvoiceDto,
  InvoiceListItemDto,
  InvoicePayLinkDto,
} from "@nolvi/shared";
import { isUUID } from "class-validator";
import { RefundDispatchService } from "../refunds/refund-dispatch.service";
import { requireOrg } from "../shared/require-org";
import { InvoicesReadService } from "./invoices-read.service";
import { InvoiceFinalizationService } from "./invoice-finalization.service";
import { InvoicePayService } from "./invoice-pay.service";
import { InvoiceEmailService } from "./invoice-email.service";
import { DepositInvoiceService } from "./deposit-invoice.service";
import { InvoiceLegalGuard } from "./invoice-legal.guard";
import { CreateInvoiceDto } from "./dto/create-invoice.dto";
import { UpdateInvoiceDto } from "./dto/update-invoice.dto";
import { SendInvoiceEmailDto } from "./dto/send-invoice-email.dto";
import { MarkInvoicePaidDto } from "./dto/mark-paid.dto";
import { AvailableDepositsQueryDto } from "./dto/available-deposits-query.dto";
import { BillableTimeQueryDto } from "./dto/billable-time-query.dto";
import { ListInvoicesQueryDto } from "./dto/list-invoices-query.dto";

const EMAIL_SEND_LIMIT = 10;
const EMAIL_SEND_TTL_MS = 60_000;

// GET/POST/PATCH/DELETE /api/invoices (INV-01/02/03/05/07) — derrière l'AuthGuard global, préfixe "api/".
// Scoping org : orgId = session.activeOrganizationId (requireOrg), source canonique Better Auth.
// Rôles (D-05) : émission, avoir et régénération Factur-X owner-only ; le reste ouvert aux members
// (viewer bloqué par le RolesGuard global).
//
// IMMUTABILITÉ (INV-05, T-02-22) : PATCH/DELETE d'une facture ISSUED -> 403 (assertDraft dans le domaine).
// IDOR PDF (T-02-20) : GET :id/pdf fait le fetch forOrg (getForOrg) AVANT tout accès MinIO -> cross-org
// = 404, jamais de getObject sur une facture d'une autre org.
@Controller("api/invoices")
export class InvoicesController {
  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
    @Inject(CreditNoteService) private readonly creditNote: CreditNoteService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
    @Inject(InvoicePayService) private readonly invoicePay: InvoicePayService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(InvoiceLegalGuard) private readonly legalGuard: InvoiceLegalGuard,
    @Inject(InvoiceFinalizationService) private readonly finalization: InvoiceFinalizationService,
    @Inject(InvoiceEmailService) private readonly invoiceEmail: InvoiceEmailService,
    @Inject(DepositInvoiceService) private readonly deposits: DepositInvoiceService,
    @Inject(RefundDispatchService) private readonly refundDispatch: RefundDispatchService,
  ) {}

  // INV-07/10 : liste des factures de l'org, plus récentes d'abord, avec overdue dérivé.
  // ?overdue=true -> ne renvoie que les ISSUED en retard (relances INV-10).
  @Get()
  async list(
    @Session() session: UserSession<typeof auth>,
    @Query() query: ListInvoicesQueryDto,
  ): Promise<InvoiceListItemDto[]> {
    return this.invoicesRead.list(requireOrg(session), {
      overdueOnly: query.overdue === "true",
      projectId: query.projectId,
    });
  }

  // INVUI-01, D-18 : pool de temps facturable (lisible par tous les membres). Route statique déclarée
  // AVANT `:id` (sinon "billable-time" serait capturé comme un id).
  @Get("billable-time")
  async billableTime(
    @Session() session: UserSession<typeof auth>,
    @Query() query: BillableTimeQueryDto,
  ): Promise<BillableTimeListDto> {
    return this.invoicesRead.listBillableTime(requireOrg(session), query);
  }

  // D-09 : acomptes proposables à la reprise sur une facture du projet, scopés à l'organisation (lisibles par tous les
  // membres). Route statique déclarée AVANT `:id` (sinon capturée comme un id).
  @Get("available-deposits")
  async availableDeposits(
    @Session() session: UserSession<typeof auth>,
    @Query() query: AvailableDepositsQueryDto,
  ): Promise<AvailableDepositDto[]> {
    return this.invoicing.listAvailableDeposits(requireOrg(session), query.projectId);
  }

  // INVUI-01/03 : détail (lignes, totaux, statut Factur-X, libellés, avoir lié). Cross-org / inconnu -> 404.
  // T-6-15 : id non-UUID -> 404 sans requête (Prisma lèverait sinon).
  @Get(":id")
  async detail(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDetailDto> {
    const detail = isUUID(id) ? await this.invoicesRead.getDetail(requireOrg(session), id) : null;
    if (!detail) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    return detail;
  }

  @Post()
  async create(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: CreateInvoiceDto,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    await this.legalGuard.assertClientInOrg(orgId, dto.clientOrgId);
    return this.invoicing.createDraft(orgId, session.user.id, dto);
  }

  @Patch(":id")
  async update(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: UpdateInvoiceDto,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    await this.legalGuard.assertClientInOrg(orgId, dto.clientOrgId);
    return this.invoicing.updateDraft(orgId, id, dto);
  }

  @Delete(":id")
  async remove(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<void> {
    return this.invoicing.deleteDraft(requireOrg(session), id);
  }

  // INV-05/06 : DRAFT -> ISSUED + PDF + Factur-X best-effort, portés par InvoiceFinalizationService.
  // D-05, D-19 : le brouillon d'une facture d'acompte s'émet par ce clic (PAID à la date d'encaissement) et part
  // par email au contact du deal, comme à l'émission automatique. L'envoi ne lève jamais : un échec reste visible
  // sur la fiche. Le DTO retourné est celui de l'émission, l'interface relit le détail ensuite.
  @Post(":id/issue")
  @OrgRoles(["owner"])
  async issueInvoice(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const dto = await this.finalization.finalize(orgId, id);
    if (dto.depositPaymentId != null) await this.deposits.deliverIssued(orgId, dto, { documentsReady: true });
    return dto;
  }

  // INV-09 : avoir (CREDIT_NOTE, série AV) contre une facture émise. DRAFT -> 403, cross-org -> 404.
  @Post(":id/credit-note")
  @OrgRoles(["owner"])
  async creditNoteFor(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const original = await this.invoicesRead.getForOrg(orgId, id);
    if (!original) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    // Les 409 (double avoir, avoir d'avoir) sont portés par le domaine, sous verrou de ligne (D-17).
    const dto = await this.creditNote.createCreditNote(orgId, id);
    // D-17 : les PaymentIntents en attente de la facture avoirée ne doivent plus être payables.
    // Best-effort : ne lève jamais, l'avoir est déjà commité. Retourne les paiements encore PENDING (entrée B).
    const unsettledPaymentIds = await this.invoicePay.cancelPendingPayments(orgId, id);
    // D-02 : le remboursement Stripe part seulement après le commit de l'avoir. Best-effort : ne lève jamais (l'avoir est
    // déjà commité, un échec ne touche que la ligne Refund) ; le cron refund-dispatch reprend ce qui reste.
    await this.refundDispatch.ensureAndDispatch(orgId, dto, { unsettledPaymentIds });
    // FX-03 : Factur-X de l'avoir best-effort, ne lève jamais.
    return this.finalization.regenerateFacturx(orgId, dto);
  }

  // D-13 : marque payée une facture ISSUED réglée hors Stripe (date + moyen). Owner-only, irréversible.
  // Les refus (avoir, DRAFT, déjà payée, avoirée, date hors bornes) sont portés par le service sous verrou
  // de ligne. Après le commit, les PaymentIntents en attente sont annulés (best-effort, ne lève jamais) :
  // un lien déjà envoyé ne doit pas être payable une seconde fois.
  @Post(":id/mark-paid")
  @OrgRoles(["owner"])
  @HttpCode(200)
  async markPaid(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: MarkInvoicePaidDto,
  ): Promise<InvoiceDetailDto> {
    const orgId = requireOrg(session);
    // T-6-15 : id non-UUID -> 404 sans requête (Prisma lèverait sinon).
    if (!isUUID(id)) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    await this.invoicePay.markInvoicePaidManually(orgId, id, dto);
    await this.invoicePay.cancelPendingPayments(orgId, id);
    const detail = await this.invoicesRead.getDetail(orgId, id);
    if (!detail) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    return detail;
  }

  // INV-08 (CONTEXT Q2, D-07b, D-10) : lien de paiement À LA DEMANDE d'une facture ÉMISE, ouvert à tout
  // membre non-viewer. Crée/réutilise un PaymentIntent Stripe pour ttcTotal (Payment.invoiceId) et renvoie
  // { clientSecret, paymentToken, url } — la capture (payment_intent.succeeded) transitionnera la facture
  // ISSUED->PAID. 404 cross-org, 400 si non ISSUED, avoir ou facture avoirée. Secrets non loggés.
  @Post(":id/pay-link")
  async payLink(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoicePayLinkDto> {
    return this.invoicePay.createPayLink(requireOrg(session), id);
  }

  // D-02 : révoque le lien de paiement actif (PaymentIntent annulé) et en émet un nouveau. 409 si un paiement
  // est en cours sur l'ancien lien. Mêmes rôles que pay-link.
  @Post(":id/pay-link/regenerate")
  async regeneratePayLink(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoicePayLinkDto> {
    return this.invoicePay.regeneratePayLink(requireOrg(session), id);
  }

  // D-06.3 : envoie la facture émise par email (PDF + lien de paiement actif). Non-viewer (RolesGuard global).
  // Sans SMTP -> 409 ; échec d'envoi -> 502 ; PDF > 10 Mo -> 413.
  @Post(":id/send")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: EMAIL_SEND_LIMIT, ttl: EMAIL_SEND_TTL_MS } })
  async sendInvoiceEmail(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: SendInvoiceEmailDto,
  ): Promise<{ sent: true; to: string }> {
    return this.invoiceEmail.send(requireOrg(session), id, { to: dto.to, locale: dto.locale, kind: "invoice" });
  }

  // D-06.2 : relance RÉELLE par email avec lien de paiement ; reminderCount/lastReminderAt incrémentés
  // seulement après envoi réussi (502 sinon, compteurs inchangés). Même garde « en retard » que la relance record-only.
  @Post(":id/reminder/send")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: EMAIL_SEND_LIMIT, ttl: EMAIL_SEND_TTL_MS } })
  async sendReminderEmail(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: SendInvoiceEmailDto,
  ): Promise<{ sent: true; to: string }> {
    return this.invoiceEmail.send(requireOrg(session), id, { to: dto.to, locale: dto.locale, kind: "reminder" });
  }

  // INV-10 (CONTEXT Q3) : relance RECORD-ONLY sur une facture ÉMISE EN RETARD (conservée, v1.2). Aucun email :
  // l'envoi réel est `POST :id/reminder/send`. Enregistre lastReminderAt = now + reminderCount++.
  // Rejette (400) toute relance sur une facture DRAFT/PAID ou non échue (guard status + dueDate).
  @Post(":id/reminder")
  async sendReminder(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    const invoice = (await forOrg(orgId).invoice.findFirst({ where: { id } })) as
      | { status: string }
      | null;
    if (!invoice) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    // WR-01 / WR-02 : même définition du retard que la liste (jour Paris, facture non avoirée).
    const overdue = await this.invoicesRead.isOverdue(orgId, id);
    if (invoice.status !== "ISSUED" || !overdue) {
      throw new BadRequestException({
        message: "Relance possible uniquement sur une facture émise en retard.",
        i18nKey: "api.invoices.reminder_not_overdue",
      });
    }
    // Record-only : lastReminderAt + reminderCount (increment: 1) — surfacés dans la liste (INV-10).
    await forOrg(orgId).invoice.update({
      where: { id },
      data: { lastReminderAt: new Date(), reminderCount: { increment: 1 } } as never,
    });
    const dto = await this.invoicesRead.getForOrg(orgId, id);
    if (!dto) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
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
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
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
      throw new NotFoundException({
        message: "PDF Factur-X indisponible pour cette facture.",
        i18nKey: "api.invoices.facturx_unavailable",
      });
    }
    let buf: Buffer;
    try {
      buf = await this.storage.getFacturxPdf(facturxPdfKey(orgId, id));
    } catch {
      throw new NotFoundException({
        message: "PDF Factur-X indisponible pour cette facture.",
        i18nKey: "api.invoices.facturx_unavailable",
      });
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
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    if (invoice.status !== "ISSUED" && invoice.status !== "PAID") {
      throw new BadRequestException({
        message: "Factur-X possible uniquement sur une facture émise.",
        i18nKey: "api.invoices.facturx_only_issued",
      });
    }
    return this.finalization.regenerateFacturx(orgId, invoice);
  }
}
