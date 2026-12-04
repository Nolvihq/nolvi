import { Controller, Get, Header, HttpStatus, Inject, NotFoundException, Param, ParseUUIDPipe, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { ClientPortalGuard, type PortalContact } from "./guards/client-portal.guard";
import { PortalDataService } from "./portal-data.service";
import { attachmentContentDisposition, DOWNLOAD_CONTENT_SECURITY_POLICY, downloadContentType } from "./portal-file-download";

// Sous-ensemble de la réponse HTTP utilisé pour libérer le flux si le client coupe le transfert.
interface DownloadResponse {
  writableFinished: boolean;
  once(event: "close", listener: () => void): unknown;
}

// PortalController — endpoints de lecture données portail client (PORT-02/03/04/05).
//
// @AllowAnonymous : contourne l'AuthGuard global Better Auth (portal JWT ≠ Better Auth session).
// @UseGuards(ClientPortalGuard) : vérifie le JWT portail et injecte req.portalContact (T-4-iso).
// SÉCURITÉ (T-4-write) : UNIQUEMENT des @Get — aucun @Post/@Patch/@Delete sous /portal/*.

@Controller("portal")
@AllowAnonymous()
@UseGuards(ClientPortalGuard)
export class PortalController {
  constructor(@Inject(PortalDataService) private readonly data: PortalDataService) {}

  // PORT-02 : liste les propositions du contact (join Deal, scopé contactId+orgId).
  @Get("proposals")
  proposals(@Req() req: { portalContact: PortalContact }) {
    const { contactId, orgId } = req.portalContact;
    return this.data.listProposals(contactId, orgId);
  }

  // PORT-03 : projet le plus récent + tâches (lecture seule, scopé contactId+orgId).
  // 404 si le contact n'a pas de projet dans cet org (cross-contact/cross-org safe).
  @Get("project")
  async project(@Req() req: { portalContact: PortalContact }) {
    const { contactId, orgId } = req.portalContact;
    const result = await this.data.getProjectWithTasks(contactId, orgId);
    if (!result) throw new NotFoundException();
    return result;
  }

  // PORT-04 : paiements acompte/solde du projet du contact (scopé contactId+orgId).
  @Get("payments")
  payments(@Req() req: { portalContact: PortalContact }) {
    const { contactId, orgId } = req.portalContact;
    return this.data.getPayments(contactId, orgId);
  }

  // PORT-05 : fichiers partagés par l'agence (double WHERE contactId+orgId — T-8-idor).
  // URL présignée MinIO TTL 300s incluse dans chaque PortalFileDto (mode s3) ; en mode local, le chemin de la route
  // de téléchargement ci-dessous.
  @Get("files")
  files(@Req() req: { portalContact: PortalContact }) {
    const { contactId, orgId } = req.portalContact;
    return this.data.listFiles(contactId, orgId);
  }

  // Téléchargement d'un fichier partagé, diffusé par l'API (en mode local c'est le seul chemin, en mode s3 il reste
  // utilisable). Contact et org viennent du JWT portail uniquement ; id inconnu, fichier d'un autre contact ou d'une
  // autre org : 404 identique (T-qgh-02, T-8-idor). Toujours GET (T-4-write).
  // Le contenu est envoyé par un tiers (l'agence) : attachment + nosniff, posés ici car une installation native n'a pas
  // de Caddy devant l'API (T-qgh-03, T-qgh-04) ; no-store pour ne rien laisser dans un cache partagé.
  // Défense en profondeur : CSP sandbox, type servi relu contre la liste acceptée à l'envoi (sinon octet-stream),
  // Content-Length depuis la taille en base. L'id est un UUID (PortalFile.id) : un id mal formé répond 404, comme un
  // id inconnu, sans toucher la base.
  @Get("files/:id/download")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Cache-Control", "private, no-store")
  @Header("Content-Security-Policy", DOWNLOAD_CONTENT_SECURITY_POLICY)
  async downloadFile(
    @Req() req: { portalContact: PortalContact },
    @Param("id", new ParseUUIDPipe({ errorHttpStatusCode: HttpStatus.NOT_FOUND })) id: string,
    @Res({ passthrough: true }) res: DownloadResponse,
  ): Promise<StreamableFile> {
    const { contactId, orgId } = req.portalContact;
    const file = await this.data.getFileForDownload(id, contactId, orgId);
    if (!file) throw new NotFoundException();
    // Coupure du client avant la fin : on libère le descripteur de fichier.
    res.once("close", () => {
      if (!res.writableFinished) file.stream.destroy();
    });
    return new StreamableFile(file.stream, {
      type: downloadContentType(file.contentType),
      disposition: attachmentContentDisposition(file.filename),
      length: file.sizeBytes,
    });
  }

  // PORT-07 : branding de l'org (logo + brandColor) — orgId résolu depuis JWT portail (T-8-brand-iso).
  // UNIQUEMENT @Get — aucun @Post/@Patch/@Delete (T-4-write).
  @Get("branding")
  branding(@Req() req: { portalContact: PortalContact }) {
    const { orgId } = req.portalContact;
    return this.data.getBranding(orgId);
  }
}
