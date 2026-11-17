import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import Decimal from "decimal.js";
import { basePrisma } from "@kessel/db";
import {
  InvoiceDocType,
  InvoiceSeries,
  InvoiceStatus,
  computeLegalChecklist,
  legalIdentityIncompleteBody,
  negateVatTotals,
  parisYear,
  type BuyerLegalIdentity,
  type InvoiceDto,
  type SellerLegalIdentity,
  type VatTotals,
} from "@kessel/shared";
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
        throw new NotFoundException("Facture introuvable dans l'organisation.");
      }
      // Fetch scopé EXPLICITEMENT par { id, orgId } (forOrg ne scope pas la tx raw — Pitfall 2).
      const original = (await tx.invoice.findFirst({
        where: { id, orgId },
        include: { lines: true },
      })) as unknown as IssueInvoiceRow | null;
      if (!original) {
        throw new NotFoundException("Facture introuvable dans l'organisation.");
      }
      // Seul un document ÉMIS se corrige par avoir (un DRAFT s'édite/se supprime directement).
      if (original.status !== InvoiceStatus.ISSUED && original.status !== InvoiceStatus.PAID) {
        throw new ForbiddenException("Seule une facture émise peut être corrigée par un avoir.");
      }
      // D-17 : un avoir ne s'annule pas par un avoir, et une facture n'a qu'un seul avoir.
      if (original.docType === InvoiceDocType.CREDIT_NOTE) {
        throw new ConflictException("Un avoir ne peut pas être annulé par un avoir.");
      }
      const existing = await tx.invoice.findFirst({ where: { correctedInvoiceId: id, orgId } });
      if (existing) {
        throw new ConflictException("Un avoir existe déjà pour cette facture.");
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
        throw new NotFoundException("Organisation introuvable.");
      }
      const client = original.clientOrgId
        ? ((await tx.clientOrg.findFirst({
            where: { id: original.clientOrgId, orgId },
          })) as unknown as ClientIdentity | null)
        : null;
      const missing = computeLegalChecklist(
        org as SellerLegalIdentity,
        client as BuyerLegalIdentity | null,
      );
      if (missing.length > 0) {
        throw new BadRequestException(legalIdentityIncompleteBody(missing));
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
      const issued = (await tx.invoice.update({
        where: { id: cn.id },
        data: data as never,
        include: { lines: true },
      })) as unknown as IssueInvoiceRow;

      return toInvoiceDto(issued);
    });
  }
}
