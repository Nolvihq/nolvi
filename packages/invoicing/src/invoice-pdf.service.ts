import { Inject, Injectable } from "@nestjs/common";
import { PdfService, StorageService } from "@kessel/proposals";
import { isVatOnDebitsApplicable, type InvoiceDto } from "@kessel/shared";
import { renderInvoiceHtml, type InvoicePdfInput } from "./invoice-template";
import { depositFacts, invoiceBillingRole, readDocumentLocale } from "./facturx-payload";
import { readBuyerLegal, readSellerLegal } from "./legal-snapshot";

// Construit les entrées de rendu depuis un InvoiceDto (snapshots figés). Les snapshots sont typés
// `unknown` au contrat -> cast borné pour nom/TVA/pays, identifiants via legal-snapshot (lecture tolérante).
// D-09 (TVA sur les débits) est évaluée ICI, une seule fois ; le template reçoit un booléen.
function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function toInvoicePdfInput(invoice: InvoiceDto): InvoicePdfInput {
  const seller = invoice.sellerSnapshot as { name: string; vatNumber: string | null; country: string } | null;
  const buyer = invoice.buyerSnapshot as { name: string } | null;
  const sellerRecord = (invoice.sellerSnapshot ?? {}) as Record<string, unknown>;
  const buyerRecord = (invoice.buyerSnapshot ?? {}) as Record<string, unknown>;
  const sellerLegal = readSellerLegal(invoice.sellerSnapshot);
  const buyerLegal = readBuyerLegal(invoice.buyerSnapshot);
  const billingRole = invoiceBillingRole(invoice);

  return {
    docType: invoice.docType,
    // Langue figée à l'émission ; un snapshot antérieur n'en a pas : français.
    locale: readDocumentLocale(invoice.sellerSnapshot),
    invoiceNumber: invoice.invoiceNumber,
    issuedAt: invoice.issuedAt,
    dueDate: invoice.dueDate,
    seller: seller
      ? {
          name: seller.name,
          vatNumber: seller.vatNumber ?? null,
          country: seller.country ?? "FR",
          siren: sellerLegal.siren,
          siret: sellerLegal.siret,
          street: textOrNull(sellerRecord["legalStreet"]),
          postalCode: textOrNull(sellerRecord["legalPostalCode"]),
          city: textOrNull(sellerRecord["legalCity"]),
        }
      : null,
    buyer: buyer
      ? {
          name: buyer.name,
          siren: buyerLegal.siren,
          siret: buyerLegal.siret,
          country: textOrNull(buyerRecord["country"]),
          street: textOrNull(buyerRecord["street"]),
          postalCode: textOrNull(buyerRecord["postalCode"]),
          city: textOrNull(buyerRecord["city"]),
        }
      : null,
    lines: invoice.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      vatRate: l.vatRate,
    })),
    vatTotals: invoice.vatSnapshot ?? undefined,
    operationCategory: invoice.operationCategory ?? null,
    deliveryAddress: invoice.deliveryAddress ?? null,
    billingRole,
    priorInvoices: invoice.priorInvoiceRefs.map((ref) => ({ number: ref.number, issuedAt: ref.issuedAt })),
    deposit: billingRole === "DEPOSIT_PAID" && invoice.depositSnapshot ? depositFacts(invoice.depositSnapshot) : null,
    // Références Chorus Pro (D-15) : imprimées pour un acheteur public seulement.
    commitmentNumber: buyerLegal.isPublicEntity ? (textOrNull(invoice.commitmentNumber)?.trim() ?? null) : null,
    serviceCode: buyerLegal.isPublicEntity ? (textOrNull(buyerRecord["serviceCode"])?.trim() ?? null) : null,
    vatOnDebitsApplies: isVatOnDebitsApplicable({
      vatOnDebits: sellerLegal.vatOnDebits,
      vatRegime: invoice.vatSnapshot?.regime,
      operationCategory: invoice.operationCategory,
    }),
  };
}

// InvoicePdfService — rend le PDF d'une facture ÉMISE et le stocke sur MinIO (INV-07).
//
// RÉUTILISATION (Plan 02-05, FOUND-05) : injecte le PdfService (single Browser réutilisé) et le
// StorageService (MinIO) de @kessel/proposals — aucune plomberie Puppeteer/MinIO réinventée.
//
// CLÉ DÉTERMINISTE : invoices/{orgId}/{invoiceId}/invoice.pdf (StorageService.putInvoicePdf). La clé
// est dérivable sans persistance -> le controller reconstitue la même clé APRÈS sa garde forOrg (IDOR,
// T-02-20). renderAndStore est idempotent (écrase la même clé) — appelé à l'émission.
//
// SOURCE DE VÉRITÉ : le rendu part des snapshots FIGÉS de l'InvoiceDto émis (vatSnapshot / seller /
// buyerSnapshot / lignes) — jamais de recalcul (INV-06, cohérence Factur-X Phase 3).

@Injectable()
export class InvoicePdfService {
  constructor(
    @Inject(PdfService) private readonly pdf: PdfService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  // Rend le PDF (Buffer "%PDF") depuis les snapshots figés — aucune I/O de stockage.
  private renderBytes(invoice: InvoiceDto): Promise<Buffer> {
    const html = renderInvoiceHtml(toInvoicePdfInput(invoice));
    return this.pdf.renderHtmlPdf(html);
  }

  // Émission (INV-07) : rend le PDF et le stocke sous invoices/{orgId}/{invoiceId}/invoice.pdf.
  // Retourne la clé MinIO. Idempotent (re-render écrase la même clé).
  async renderAndStore(orgId: string, invoice: InvoiceDto): Promise<string> {
    const pdf = await this.renderBytes(invoice);
    return this.storage.putInvoicePdf(orgId, invoice.id, pdf);
  }

  // Relit le PDF stocké par sa clé (stream MinIO -> Buffer). La garde d'ownership (forOrg) vit dans le
  // controller AVANT cet appel — jamais de getObject cross-org (T-02-20).
  fetchPdf(key: string): Promise<Buffer> {
    return this.storage.getInvoicePdf(key);
  }

  // Téléchargement (GET :id/pdf) : tente la lecture MinIO ; si l'objet est absent (jamais stocké,
  // render-on-demand), rend le PDF à la volée puis le stocke. Le controller a DÉJÀ vérifié l'ownership
  // forOrg -> passer un invoice qui appartient bien à orgId est un invariant de l'appelant (IDOR gardé).
  async getOrRender(orgId: string, invoice: InvoiceDto): Promise<Buffer> {
    const key = `invoices/${orgId}/${invoice.id}/invoice.pdf`;
    try {
      return await this.storage.getInvoicePdf(key);
    } catch {
      const pdf = await this.renderBytes(invoice);
      await this.storage.putInvoicePdf(orgId, invoice.id, pdf);
      return pdf;
    }
  }
}
