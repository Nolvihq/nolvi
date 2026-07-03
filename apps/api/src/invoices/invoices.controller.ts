import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import {
  CreditNoteService,
  InvoiceIssueService,
  InvoicePdfService,
  InvoicingService,
} from "@kessel/invoicing";
import type { InvoiceDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { InvoicesReadService, type InvoiceListItem } from "./invoices-read.service";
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
  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
    @Inject(InvoiceIssueService) private readonly issue: InvoiceIssueService,
    @Inject(CreditNoteService) private readonly creditNote: CreditNoteService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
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
    return dto;
  }

  // INV-09 : avoir (CREDIT_NOTE, série AV) contre une facture émise. DRAFT -> 403, cross-org -> 404.
  @Post(":id/credit-note")
  async creditNoteFor(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<InvoiceDto> {
    return this.creditNote.createCreditNote(requireOrg(session), id);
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
}
