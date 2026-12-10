import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import Decimal from "decimal.js";
import { basePrisma, type Prisma } from "@nolvi/db";
import {
  INVOICE_ERROR_CODE,
  LEGAL_IDENTITY_INCOMPLETE_KEY,
  InvoiceDocType,
  InvoiceSeries,
  InvoiceStatus,
  computeLegalChecklist,
  legalIdentityIncompleteBody,
  negateVatTotals,
  parisToday,
  parisYear,
  type BuyerLegalIdentity,
  type InvoiceDto,
  type SellerLegalIdentity,
  type VatTotals,
} from "@nolvi/shared";
import { CREDIT_NOTE_ISSUED_HOOK, type CreditNoteIssuedHook } from "./credit-note-issued-hook";
import { INVOICE_ISSUED_HOOK, type InvoiceIssuedHook } from "./invoice-issued-hook";
import { allocateNextNumber } from "./invoice-numbering";
import {
  buildIssuanceData,
  toInvoiceDto,
  type ClientIdentity,
  type IssueInvoiceRow,
  type OrgIdentity,
} from "./invoice-issue.service";

// CreditNoteService — l'AVOIR (CREDIT_NOTE, INV-09), SEULE correction légale d'une facture émise.
//
// Une facture ISSUED/PAID est immuable : on ne l'édite JAMAIS. Pour la corriger, on émet un avoir —
// une NOUVELLE facture (docType=CREDIT_NOTE, series=AV) qui pointe vers l'originale (correctedInvoiceId),
// avec des lignes miroir à quantité NÉGATÉE (les totaux sont donc négatifs : l'avoir crédite le client).
//
// La série AV a son PROPRE compteur (@@unique[orgId, year, series]) : le 1er avoir est AV-YYYY-0001,
// indépendamment de l'avancement de la série FA. On réutilise le pipeline d'émission (buildIssuanceData
// + allocateNextNumber) pour geler l'identité, snapshoter la TVA et flip ISSUED dans UNE transaction.
//
// v1.3 P2 : l'avoir hérite de la catégorie d'opération et de l'adresse de livraison de l'original (D-06),
// et applique la même checklist d'identité légale vendeur/acheteur que l'émission (LEGAL-04). La garde
// précède la création et l'allocation du numéro : un refus annule la transaction sans trou dans la série AV.
// La catégorie n'est pas contrôlée (une facture antérieure à la phase peut l'avoir à null).

@Injectable()
export class CreditNoteService {
  // Couture e-invoicing (D-07) : facultative, les specs qui construisent le service sans argument restent valides.
  constructor(
    @Optional() @Inject(INVOICE_ISSUED_HOOK) private readonly issuedHook?: InvoiceIssuedHook,
    // Phase 2 remboursement : couture propre à l'avoir, facultative elle aussi.
    @Optional() @Inject(CREDIT_NOTE_ISSUED_HOOK) private readonly creditNoteHook?: CreditNoteIssuedHook,
  ) {}

  // INV-09 — émet un avoir contre une facture ISSUED/PAID. UNE basePrisma.$transaction (numéro AV
  // rollback-safe). Cross-org : { id, orgId } explicite -> 404. Original DRAFT -> 403 (rien à corriger).
  async createCreditNote(orgId: string, id: string, now: Date = new Date()): Promise<InvoiceDto> {
    return basePrisma.$transaction(async (tx) => {
      // D-17 / T-6-08 : verrou de ligne sur l'originale pour sérialiser deux avoirs concurrents. orgId
      // explicite (forOrg ne scope pas le SQL brut, Pitfall 2). Le second appel attend le commit du
      // premier, puis voit son avoir (READ COMMITTED) et lève 409 AVANT d'allouer un numéro AV.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Invoice"
        WHERE "id" = ${id} AND "orgId" = ${orgId}
        FOR UPDATE`;
      if (locked.length === 0) {
        throw new NotFoundException({
          message: "Facture introuvable dans l'organisation.",
          i18nKey: "domain.invoicing.not_found",
        });
      }
      // Fetch scopé EXPLICITEMENT par { id, orgId } (forOrg ne scope pas la tx raw — Pitfall 2).
      const original = (await tx.invoice.findFirst({
        where: { id, orgId },
        include: { lines: true },
      })) as unknown as IssueInvoiceRow | null;
      if (!original) {
        throw new NotFoundException({
          message: "Facture introuvable dans l'organisation.",
          i18nKey: "domain.invoicing.not_found",
        });
      }
      // Seul un document ÉMIS se corrige par avoir (un DRAFT s'édite/se supprime directement).
      if (original.status !== InvoiceStatus.ISSUED && original.status !== InvoiceStatus.PAID) {
        throw new ForbiddenException({
          message: "Seule une facture émise peut être corrigée par un avoir.",
          i18nKey: "domain.credit_note.only_issued",
        });
      }
      // D-17 : un avoir ne s'annule pas par un avoir, et une facture n'a qu'un seul avoir.
      if (original.docType === InvoiceDocType.CREDIT_NOTE) {
        throw new ConflictException({
          message: "Un avoir ne peut pas être annulé par un avoir.",
          i18nKey: "domain.credit_note.not_cancellable",
        });
      }
      const existing = await tx.invoice.findFirst({ where: { correctedInvoiceId: id, orgId } });
      if (existing) {
        throw new ConflictException({
          message: "Un avoir existe déjà pour cette facture.",
          i18nKey: "domain.credit_note.already_exists",
          code: INVOICE_ERROR_CODE.CREDIT_NOTE_EXISTS,
        });
      }
      // D-20 : un acompte déduit sur une facture finale ne s'annule pas (sinon la finale reprendrait un acompte
      // annulé). Refus sous le verrou de ligne de l'acompte, AVANT toute écriture et tout numéro AV (T-3-14).
      if (original.depositPaymentId != null) {
        await this.assertDepositNotCited(tx, orgId, original.id);
      }
      // L'avoir annule le snapshot FIGÉ de l'original (négation exacte), jamais une TVA recalculée avec
      // les règles actuelles : une facture émise avant le correctif CR-01 divergerait d'un centime.
      const originalVat = original.vatSnapshot as VatTotals | null;
      if (originalVat == null) {
        throw new Error(`Facture ${original.id} émise sans snapshot TVA : avoir impossible.`);
      }

      // Identité à geler (vendeur/acheteur) lue AVANT toute écriture : client scopé { id, orgId } explicite
      // (basePrisma non scopé). La garde légale (D-14) lève avant l'avoir et avant le numéro AV.
      const org = (await tx.organization.findUnique({
        where: { id: orgId },
      })) as unknown as OrgIdentity | null;
      if (!org) {
        throw new NotFoundException({
          message: "Organisation introuvable.",
          i18nKey: "domain.invoicing.organization_not_found",
        });
      }
      const client = original.clientOrgId
        ? ((await tx.clientOrg.findFirst({
            where: { id: original.clientOrgId, orgId },
          })) as unknown as ClientIdentity | null)
        : null;
      // Les lignes org et client entières portent vatRegime et routingAddress. Le numéro de TVA vendeur (R5) et
      // l'adresse de routage (R6) sont des règles d'émission de la facture, déjà contrôlées à son émission : l'avoir
      // est la seule voie de correction légale et ne doit pas être bloqué par elles (G-07-15, T-07-02). Une surcharge
      // périmée n'est pas figée (effectiveRoutingOverride dans buildIssuanceData), le CII porte alors le SIREN nu.
      const missing = computeLegalChecklist(
        { ...(org as SellerLegalIdentity), vatRegime: null, routingAddress: null },
        client ? { ...(client as BuyerLegalIdentity), routingAddress: null } : null,
      );
      if (missing.length > 0) {
        throw new BadRequestException({
          ...legalIdentityIncompleteBody(missing),
          i18nKey: LEGAL_IDENTITY_INCOMPLETE_KEY,
        });
      }

      // Créer l'avoir (DRAFT) avec les lignes miroir à quantité NÉGATÉE. orgId explicite (basePrisma
      // non scopé). timeEntryId=null : l'avoir ne (re)verrouille aucune entrée de temps.
      // D-12 : il LIBÈRE les saisies de la facture d'origine (invoicedAt/invoiceId -> null, même
      // transaction) : elles redeviennent facturables (voir le updateMany plus bas).
      const cn = (await tx.invoice.create({
        data: {
          orgId,
          docType: InvoiceDocType.CREDIT_NOTE,
          series: InvoiceSeries.AV,
          status: InvoiceStatus.DRAFT,
          projectId: original.projectId,
          clientOrgId: original.clientOrgId,
          correctedInvoiceId: original.id,
          // D-06 / A-04-2 : l'avoir reprend la nature de l'opération et la livraison de l'original.
          operationCategory: original.operationCategory,
          ...(original.deliveryAddress != null ? { deliveryAddress: original.deliveryAddress } : {}),
          // Avoir d'un acompte libre : le snapshot de l'encaissement est recopié. depositPaymentId ne l'est JAMAIS
          // (index unique : un seul document par paiement) et les lignes miroir ne portent aucun lien de reprise.
          ...(original.depositSnapshot != null ? { depositSnapshot: original.depositSnapshot } : {}),
          lines: {
            create: original.lines.map((l) => ({
              sourceType: l.sourceType,
              timeEntryId: null,
              description: l.description,
              quantity: new Decimal(l.quantity.toString()).negated().toString(),
              unitPrice: l.unitPrice.toString(),
              vatRate: l.vatRate.toString(),
              position: l.position,
            })),
          },
        } as never,
        include: { lines: true },
      })) as unknown as IssueInvoiceRow;

      // D-12 : TimeEntry.invoiceId est le verrou autoritatif (InvoiceLine.timeEntryId n'a pas de
      // relation). orgId OBLIGATOIRE dans le where (basePrisma non scopé, T-07-17). Un avoir refusé
      // lève avant ce point : rien n'est libéré. Même rollback que l'avoir si l'émission échoue.
      await tx.timeEntry.updateMany({
        where: { orgId, invoiceId: original.id },
        data: { invoicedAt: null, invoiceId: null } as never,
      });

      // Allouer le numéro sur la série AV (compteur indépendant) et émettre l'avoir.
      const year = parisYear(now);
      const next = await allocateNextNumber(tx, orgId, year, InvoiceSeries.AV);
      const data = buildIssuanceData({
        lines: cn.lines,
        org,
        client,
        series: InvoiceSeries.AV,
        year,
        next,
        frozenVat: negateVatTotals(originalVat),
        // L'option débits qualifie la facture corrigée : l'avoir reprend la valeur figée de l'original,
        // pas le réglage courant de l'org (identité/adresses restent ceux du moment, décision CR-01).
        frozenVatOnDebits: (original.sellerSnapshot as { vatOnDebits?: unknown } | null)?.vatOnDebits === true,
      });
      // BG-3 : tout avoir référence la facture qu'il corrige (numéro et jour Paris d'émission).
      const priorInvoiceRefs = [
        { number: original.invoiceNumber as string, issuedAt: parisToday(original.issuedAt as Date) },
      ];
      const issued = (await tx.invoice.update({
        where: { id: cn.id },
        data: { ...data, priorInvoiceRefs } as never,
        include: { lines: true },
      })) as unknown as IssueInvoiceRow;

      const dto = toInvoiceDto(issued);
      // D-07 : l'avoir n'appelle pas issueWithinTx, il appelle donc la couture lui-même, dans la même transaction.
      await this.issuedHook?.onIssued(tx, dto);
      // Phase 2 remboursement : intention de remboursement écrite dans la même transaction, base de données seule.
      await this.creditNoteHook?.onIssued(tx, dto);
      return dto;
    });
  }

  // Reprise ACTIVE d'un acompte : ligne à depositInvoiceId de cet acompte, dont la facture est une INVOICE
  // DRAFT/ISSUED/PAID sans avoir. Les brouillons comptent (durcissement de D-20, à confirmer) : un brouillon
  // reprendrait sinon un acompte annulé. InvoiceLine n'a pas d'orgId : le filtre passe par la facture (T-3-15).
  private async assertDepositNotCited(
    tx: Prisma.TransactionClient,
    orgId: string,
    depositInvoiceId: string,
  ): Promise<void> {
    const reprises = await tx.invoiceLine.findMany({
      where: {
        depositInvoiceId,
        invoice: {
          orgId,
          docType: InvoiceDocType.INVOICE,
          status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED, InvoiceStatus.PAID] },
          creditNotes: { none: {} },
        },
      },
      select: { invoice: { select: { id: true, invoiceNumber: true, createdAt: true } } },
    });
    if (reprises.length === 0) return;
    const citedBy = new Map(reprises.map((r) => [r.invoice.id, r.invoice]));
    throw new ConflictException({
      message: "Cet acompte est déduit sur une facture.",
      i18nKey: "domain.credit_note.deposit_cited",
      code: INVOICE_ERROR_CODE.DEPOSIT_CITED,
      citedBy: [...citedBy.values()]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber ?? null })),
    });
  }
}
