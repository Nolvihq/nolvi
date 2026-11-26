import { ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import { basePrisma, forOrg } from "@kessel/db";
import {
  FacturxClientService,
  InvoiceIssueService,
  InvoicePdfService,
  toFacturxPayload,
} from "@kessel/invoicing";
import { StorageService } from "@kessel/proposals";
import { EINVOICE_ERROR_CODE, type InvoiceDto } from "@kessel/shared";
import { InvoiceLegalGuard } from "./invoice-legal.guard";
import { InvoicesReadService } from "./invoices-read.service";

// Raisons d'échec Factur-X persistées dans Invoice.facturxError (D-GAP-03) : chaînes fixes, jamais le
// corps HTTP du service Python. Doivent rester alignées sur services/facturx/README.md.
const FACTURX_ERROR_MAX_LENGTH = 500;
const FACTURX_ERROR_PAYLOAD_PREFIX = "Payload Factur-X refusé : ";
const FACTURX_ERROR_SERVICE = "Service Factur-X indisponible ou génération refusée (détail dans les journaux de l'API)";
const FACTURX_ERROR_STORAGE = "Stockage du PDF Factur-X ou mise à jour du statut impossible";

type FacturxOutcome = { status: "DONE" | "FAILED"; error: string | null };

function frozenError(): ConflictException {
  return new ConflictException({
    code: EINVOICE_ERROR_CODE.TRANSMISSION_FROZEN,
    message: "Le fichier de cette facture a été figé à sa transmission à la plateforme : il ne peut plus être régénéré.",
    i18nKey: "api.einvoicing.transmission_frozen",
  });
}

// Finalisation d'un document émis : émission + PDF + Factur-X. Extrait du contrôleur pour que la
// facturation récurrente (phase 5) et l'envoi PA (phase 6) réutilisent le même chemin. Le contrôleur ne
// garde que HTTP et rôles.
@Injectable()
export class InvoiceFinalizationService {
  private readonly logger = new Logger(InvoiceFinalizationService.name);

  // @Inject explicite : esbuild/SWC n'émet pas design:paramtypes de façon fiable -> token DI requis.
  constructor(
    @Inject(InvoiceLegalGuard) private readonly legalGuard: InvoiceLegalGuard,
    @Inject(InvoiceIssueService) private readonly issue: InvoiceIssueService,
    @Inject(InvoicePdfService) private readonly invoicePdf: InvoicePdfService,
    @Inject(FacturxClientService) private readonly facturx: FacturxClientService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(InvoicesReadService) private readonly invoicesRead: InvoicesReadService,
  ) {}

  // INV-05/06 : DRAFT -> ISSUED (numéro FA gapless + snapshots TVA/identité figés). Après émission,
  // best-effort renderAndStore du PDF (clé invoices/{orgId}/{invoiceId}/invoice.pdf) : un échec de
  // stockage ne fait PAS échouer une facture légalement émise — GET :id/pdf ré-rend à la demande.
  // FX-03 : puis génération Factur-X best-effort (service Python), TOUJOURS après le commit d'émission,
  // hors de toute transaction — voir generateFacturx.
  async finalize(orgId: string, id: string): Promise<InvoiceDto> {
    await this.legalGuard.assertIssuable(orgId, id);
    const dto = await this.issue.issueInvoice(orgId, id);
    return this.completeIssued(orgId, dto);
  }

  // Documents d'une facture déjà émise : PDF puis Factur-X, best-effort. Ne lève JAMAIS : l'émission est déjà
  // committée (numéro alloué), le endpoint PDF dispose d'un fallback render-on-demand. Aussi appelée hors
  // contrôleur pour une facture d'acompte née à l'encaissement (webhook).
  async completeIssued(orgId: string, dto: InvoiceDto): Promise<InvoiceDto> {
    try {
      await this.invoicePdf.renderAndStore(orgId, dto);
    } catch {
      // Stockage PDF best-effort (voir ci-dessus) : pas de 500 sur un stockage objet transitoirement KO.
    }
    const outcome = await this.generateFacturx(orgId, dto);
    return { ...dto, facturxStatus: outcome.status, facturxError: outcome.error };
  }

  // basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : l'écriture de facturx.pdf
  // prend le verrou de la ligne de transmission de CETTE facture (orgId explicite dans le SQL), le même que le gel du
  // fichier transmis (transmission-dispatch.service, freeze). Sans lui, une régénération qui a passé le contrôle « non
  // figé » pouvait écraser facturx.pdf APRÈS que le gel en a copié les octets : la PA aurait eu la version A et le
  // téléchargement la version B (EINV-05).
  private async storeFacturxUnlessFrozen(orgId: string, invoiceId: string, pdf: Buffer): Promise<void> {
    await basePrisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ frozenKey: string | null }[]>`SELECT "frozenKey" FROM "InvoiceTransmission"
          WHERE "invoiceId" = ${invoiceId} AND "orgId" = ${orgId}
          FOR UPDATE`;
        if (rows[0]?.frozenKey != null) throw frozenError();
        await this.storage.putFacturxPdf(orgId, invoiceId, pdf);
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    await this.invoicesRead.setFacturxStatus(orgId, invoiceId, "DONE", null);
  }

  // FX-03 (OQ-5) : (re)génère le Factur-X d'un document déjà émis (régénération, avoir). Ne lève jamais, sauf fichier
  // figé par une transmission à la plateforme agréée : 409 (EINV-05). Les appels internes (avoir neuf, porte Factur-X
  // de l'envoi) portent un document dont la transmission n'est pas figée et ne sont donc pas concernés.
  async regenerateFacturx(orgId: string, invoice: InvoiceDto): Promise<InvoiceDto> {
    const frozen = await forOrg(orgId).invoiceTransmission.findFirst({
      where: { invoiceId: invoice.id, frozenKey: { not: null } },
      select: { id: true },
    });
    if (frozen) throw frozenError();
    const outcome = await this.generateFacturx(orgId, invoice);
    return { ...invoice, facturxStatus: outcome.status, facturxError: outcome.error };
  }

  // FX-03 : génération Factur-X best-effort. Ne lève JAMAIS (seule exception : 409 si le fichier a été figé pendant la génération) : service Python KO / payload refusé / MinIO
  // ou update KO -> FAILED, la facture reste ISSUED. Une régénération échouée ne dégrade pas un artefact
  // déjà DONE (snapshots figés -> le facturx.pdf stocké reste valable). Retourne le statut résultant et,
  // en cas d'échec, la raison lisible persistée dans Invoice.facturxError (D-GAP-03) : chaîne fixe ou
  // message du mapper local uniquement, jamais le corps HTTP du service Python.
  private async generateFacturx(orgId: string, dto: InvoiceDto): Promise<FacturxOutcome> {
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
      await this.storeFacturxUnlessFrozen(orgId, dto.id, pdf);
    } catch (err: unknown) {
      // Gel survenu pendant la génération : le fichier transmis fait foi, la régénération est refusée (409).
      if (err instanceof ConflictException) throw err;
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
  ): Promise<FacturxOutcome> {
    if (dto.facturxStatus === "DONE") return { status: "DONE", error: null };
    const error = reason.slice(0, FACTURX_ERROR_MAX_LENGTH);
    try {
      await this.invoicesRead.setFacturxStatus(orgId, dto.id, "FAILED", error);
    } catch {
      this.logger.warn(`Factur-X facture ${dto.id} : statut FAILED non enregistré`);
    }
    return { status: "FAILED", error };
  }
}
