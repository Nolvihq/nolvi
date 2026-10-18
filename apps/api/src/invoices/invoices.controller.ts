import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
import type {
  BillableTimeListDto,
  InvoiceDetailDto,
  InvoiceDto,
  InvoiceListItemDto,
  InvoicePayLinkDto,
} from "@kessel/shared";
import { isUUID } from "class-validator";
import { requireOrg } from "../shared/require-org";
import { InvoicesReadService } from "./invoices-read.service";
import { InvoicePayService } from "./invoice-pay.service";
import { InvoiceLegalGuard } from "./invoice-legal.guard";
import { CreateInvoiceDto } from "./dto/create-invoice.dto";
import { UpdateInvoiceDto } from "./dto/update-invoice.dto";
import { MarkInvoicePaidDto } from "./dto/mark-paid.dto";
import { BillableTimeQueryDto } from "./dto/billable-time-query.dto";
import { ListInvoicesQueryDto } from "./dto/list-invoices-query.dto";

// Raisons d'échec Factur-X persistées dans Invoice.facturxError (D-GAP-03) : chaînes fixes, jamais le
// corps HTTP du service Python. Doivent rester alignées sur services/facturx/README.md.
const FACTURX_ERROR_MAX_LENGTH = 500;
const FACTURX_ERROR_PAYLOAD_PREFIX = "Payload Factur-X refusé : ";
const FACTURX_ERROR_SERVICE = "Service Factur-X indisponible ou génération refusée (détail dans les journaux de l'API)";
const FACTURX_ERROR_STORAGE = "Stockage du PDF Factur-X ou mise à jour du statut impossible";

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
    @Inject(InvoiceLegalGuard) private readonly legalGuard: InvoiceLegalGuard,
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

  // INVUI-01/03 : détail (lignes, totaux, statut Factur-X, libellés, avoir lié). Cross-org / inconnu -> 404.
  // T-6-15 : id non-UUID -> 404 sans requête (Prisma lèverait sinon).
  @Get(":id")
  async detail(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDetailDto> {
    const detail = isUUID(id) ? await this.invoicesRead.getDetail(requireOrg(session), id) : null;
    if (!detail) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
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

  // INV-05/06 : DRAFT -> ISSUED (numéro FA gapless + snapshots TVA/identité figés). Après émission,
  // best-effort renderAndStore du PDF (clé invoices/{orgId}/{invoiceId}/invoice.pdf) : un échec de
  // stockage ne fait PAS échouer une facture légalement émise — GET :id/pdf ré-rend à la demande.
  // FX-03 : puis génération Factur-X best-effort (service Python), TOUJOURS après le commit d'émission,
  // hors de toute transaction — voir generateFacturx.
  @Post(":id/issue")
  @OrgRoles(["owner"])
  async issueInvoice(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    const orgId = requireOrg(session);
    await this.legalGuard.assertIssuable(orgId, id);
    const dto = await this.issue.issueInvoice(orgId, id);
    try {
      await this.invoicePdf.renderAndStore(orgId, dto);
    } catch {
      // Stockage PDF best-effort : l'émission est déjà committée (numéro alloué). Le endpoint PDF
      // dispose d'un fallback render-on-demand -> pas de 500 sur un stockage objet transitoirement KO.
    }
    const outcome = await this.generateFacturx(orgId, dto);
    return { ...dto, facturxStatus: outcome.status, facturxError: outcome.error };
  }

  // FX-03 : génération Factur-X best-effort. Ne lève JAMAIS : service Python KO / payload refusé / MinIO
  // ou update KO -> FAILED, la facture reste ISSUED. Une régénération échouée ne dégrade pas un artefact
  // déjà DONE (snapshots figés -> le facturx.pdf stocké reste valable). Retourne le statut résultant et,
  // en cas d'échec, la raison lisible persistée dans Invoice.facturxError (D-GAP-03) : chaîne fixe ou
  // message du mapper local uniquement, jamais le corps HTTP du service Python.
  private async generateFacturx(
    orgId: string,
    dto: InvoiceDto,
  ): Promise<{ status: "DONE" | "FAILED"; error: string | null }> {
    let payload: ReturnType<typeof toFacturxPayload>;
    try {
      payload = toFacturxPayload(dto);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "inconnu";
      this.logger.warn(`Factur-X facture ${dto.id} : payload refusé (${message})`);
      return this.markFacturxFailed(orgId, dto, `${FACTURX_ERROR_PAYLOAD_PREFIX}${message}`);
    }

    // null = service absent / refusé / timeout / non-PDF (détail uniquement dans les journaux du client).
    let pdf: Buffer | null;
    try {
      pdf = await this.facturx.generateFacturx(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `Factur-X facture ${dto.id} : échec de génération (${err instanceof Error ? err.message : "unknown"})`,
      );
      pdf = null;
    }
    if (!pdf) return this.markFacturxFailed(orgId, dto, FACTURX_ERROR_SERVICE);

    try {
      await this.storage.putFacturxPdf(orgId, dto.id, pdf);
      await this.invoicesRead.setFacturxStatus(orgId, dto.id, "DONE", null);
    } catch (err: unknown) {
      this.logger.warn(
        `Factur-X facture ${dto.id} : échec de stockage (${err instanceof Error ? err.message : "unknown"})`,
      );
      return this.markFacturxFailed(orgId, dto, FACTURX_ERROR_STORAGE);
    }
    return { status: "DONE", error: null };
  }

  // Échec : ne dégrade jamais un artefact déjà DONE ; sinon FAILED + raison (bornée), sans jamais lever.
  private async markFacturxFailed(
    orgId: string,
    dto: InvoiceDto,
    reason: string,
  ): Promise<{ status: "DONE" | "FAILED"; error: string | null }> {
    if (dto.facturxStatus === "DONE") return { status: "DONE", error: null };
    const error = reason.slice(0, FACTURX_ERROR_MAX_LENGTH);
    try {
      await this.invoicesRead.setFacturxStatus(orgId, dto.id, "FAILED", error);
    } catch {
      this.logger.warn(`Factur-X facture ${dto.id} : statut FAILED non enregistré`);
    }
    return { status: "FAILED", error };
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
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    // Les 409 (double avoir, avoir d'avoir) sont portés par le domaine, sous verrou de ligne (D-17).
    const dto = await this.creditNote.createCreditNote(orgId, id);
    // D-17 : les PaymentIntents en attente de la facture avoirée ne doivent plus être payables.
    // Best-effort : ne lève jamais, l'avoir est déjà commité.
    await this.invoicePay.cancelPendingPayments(orgId, id);
    // FX-03 : Factur-X de l'avoir best-effort, ne lève jamais.
    const outcome = await this.generateFacturx(orgId, dto);
    return { ...dto, facturxStatus: outcome.status, facturxError: outcome.error };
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
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    await this.invoicePay.markInvoicePaidManually(orgId, id, dto);
    await this.invoicePay.cancelPendingPayments(orgId, id);
    const detail = await this.invoicesRead.getDetail(orgId, id);
    if (!detail) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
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
      | { status: string }
      | null;
    if (!invoice) {
      throw new NotFoundException("Facture introuvable dans l'organisation.");
    }
    // WR-01 / WR-02 : même définition du retard que la liste (jour Paris, facture non avoirée).
    const overdue = await this.invoicesRead.isOverdue(orgId, id);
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
    const outcome = await this.generateFacturx(orgId, invoice);
    return { ...invoice, facturxStatus: outcome.status, facturxError: outcome.error };
  }
}
