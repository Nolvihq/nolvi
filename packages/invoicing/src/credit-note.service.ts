import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import Decimal from "decimal.js";
import { basePrisma } from "@kessel/db";
import {
  InvoiceDocType,
  InvoiceSeries,
  InvoiceStatus,
  negateVatTotals,
  type InvoiceDto,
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

@Injectable()
export class CreditNoteService {
  // INV-09 — émet un avoir contre une facture ISSUED/PAID. UNE basePrisma.$transaction (numéro AV
  // rollback-safe). Cross-org : { id, orgId } explicite -> 404. Original DRAFT -> 403 (rien à corriger).
  async createCreditNote(orgId: string, id: string): Promise<InvoiceDto> {
    return basePrisma.$transaction(async (tx) => {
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
      // L'avoir annule le snapshot FIGÉ de l'original (négation exacte), jamais une TVA recalculée avec
      // les règles actuelles : une facture émise avant le correctif CR-01 divergerait d'un centime.
      const originalVat = original.vatSnapshot as VatTotals | null;
      if (originalVat == null) {
        throw new Error(`Facture ${original.id} émise sans snapshot TVA : avoir impossible.`);
      }

      // Créer l'avoir (DRAFT) avec les lignes miroir à quantité NÉGATÉE. orgId explicite (basePrisma
      // non scopé). timeEntryId=null : l'avoir ne (re)verrouille aucune entrée de temps.
      const cn = (await tx.invoice.create({
        data: {
          orgId,
          docType: InvoiceDocType.CREDIT_NOTE,
          series: InvoiceSeries.AV,
          status: InvoiceStatus.DRAFT,
          projectId: original.projectId,
          clientOrgId: original.clientOrgId,
          correctedInvoiceId: original.id,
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

      // Geler l'identité vendeur/acheteur (comme à l'émission d'une facture normale).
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

      // Allouer le numéro sur la série AV (compteur indépendant) et émettre l'avoir.
      const year = new Date().getFullYear();
      const next = await allocateNextNumber(tx, orgId, year, InvoiceSeries.AV);
      const data = buildIssuanceData({
        lines: cn.lines,
        org,
        client,
        series: InvoiceSeries.AV,
        year,
        next,
        frozenVat: negateVatTotals(originalVat),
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
