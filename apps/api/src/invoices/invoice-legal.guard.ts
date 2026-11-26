import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import {
  computeLegalChecklist,
  legalIdentityIncompleteBody,
  parisToday,
  refreshStalePrefilledDueDate,
  type BuyerLegalIdentity,
  type SellerLegalIdentity,
} from "@kessel/shared";
import { TransmissionRulesService } from "../einvoicing/transmission-rules.service";
import { isDueDateRequired } from "./draft-issuance-facts";

type VatRegime = "FRANCHISE" | "NORMAL" | "INTRACOM";

interface InvoiceLegalRow {
  status: string;
  clientOrgId: string | null;
  operationCategory: string | null;
  depositPaymentId: string | null;
  dueDate: Date | null;
  createdAt: Date;
  lines: { quantity: { toString(): string }; unitPrice: { toString(): string }; vatRate: { toString(): string } }[];
}

// Garde légale d'émission (D-08/D-09) + appartenance du client à l'org (Pitfall 6). Service appelé par le
// contrôleur (pas un CanActivate Nest) : l'API est l'autorité, le web ne fait que refléter la checklist.
@Injectable()
export class InvoiceLegalGuard {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(TransmissionRulesService) private readonly transmissionRules: TransmissionRulesService) {}

  // 400 structuré tant que l'identité vendeur/acheteur est incomplète. Un brouillon inexistant -> 404.
  // Un statut non DRAFT est laissé au domaine (403 d'immuabilité).
  async assertIssuable(orgId: string, invoiceId: string): Promise<void> {
    const invoice = (await forOrg(orgId).invoice.findFirst({
      where: { id: invoiceId },
      include: { lines: true },
    })) as InvoiceLegalRow | null;
    if (!invoice) {
      throw new NotFoundException({
        message: "Facture introuvable dans l'organisation.",
        i18nKey: "api.invoices.not_found",
      });
    }
    if (invoice.status !== "DRAFT") return;

    const org = (await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: {
        siret: true,
        legalStreet: true,
        legalPostalCode: true,
        legalCity: true,
        legalCountry: true,
        vatRegime: true,
        vatNumber: true,
        routingAddress: true,
      },
    })) as SellerLegalIdentity | null;

    // Client relu UNIQUEMENT via forOrg : un client d'une autre org est invisible = « pas de client ».
    const client = invoice.clientOrgId
      ? ((await forOrg(orgId).clientOrg.findFirst({
          where: { id: invoice.clientOrgId },
        })) as BuyerLegalIdentity | null)
      : null;

    // D-08 : même drapeau que le détail de facture ; avec une connexion active, le groupe transmission (échéance
    // passée, SIREN acheteur au contrôle invalide) bloque l'émission. Sans connexion, ces règles ne s'appliquent pas.
    const flags = await this.transmissionRules.flagsFor(
      orgId,
      client ? { country: client.country ?? null, isPublicEntity: client.isPublicEntity === true } : null,
    );

    // WR-01 : un préremplissage D-16 intact et périmé est recalculé à l'émission (InvoiceIssueService) : la garde juge
    // la même échéance que celle qui sera figée.
    const now = new Date();
    const effectiveDueDate = refreshStalePrefilledDueDate(invoice.createdAt, invoice.dueDate, now) ?? invoice.dueDate;

    // Tout vient de lignes lues en base : le navigateur n'apporte aucune entrée de règle (T-07-12, T-07-16).
    const missing = computeLegalChecklist(
      org,
      client,
      {
        operationCategory: invoice.operationCategory,
        lineCount: invoice.lines.length,
        dueDate: effectiveDueDate?.toISOString() ?? null,
        requireDueDate: isDueDateRequired(invoice, (org?.vatRegime as VatRegime | null | undefined) ?? "NORMAL"),
      },
      { transmissionRules: flags.transmissionRulesApply, today: parisToday(now) },
    );
    if (missing.length > 0) {
      throw new BadRequestException({ ...legalIdentityIncompleteBody(missing), i18nKey: "api.legal.identity_incomplete" });
    }
  }

  // clientOrgId fourni par le navigateur : doit appartenir à l'org active, sinon 404 (T-6-05).
  async assertClientInOrg(orgId: string, clientOrgId: string | null | undefined): Promise<void> {
    if (typeof clientOrgId !== "string" || clientOrgId === "") return;
    const client = await forOrg(orgId).clientOrg.findFirst({ where: { id: clientOrgId } });
    if (!client) {
      throw new NotFoundException({
        message: "Client introuvable dans l'organisation.",
        i18nKey: "api.legal.client_not_found",
      });
    }
  }
}
