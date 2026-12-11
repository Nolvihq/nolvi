import {
  BadRequestException,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseInterceptors,
  UploadedFile,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@nolvi/auth";
import { forOrg } from "@nolvi/db";
import { InsufficientStorageError, StorageService } from "@nolvi/proposals";
import { PORTAL_ACCEPTED_MIME } from "../portal/portal-file-download";
import { requireOrg } from "../shared/require-org";

// POST /api/contacts/:id/portal-files — upload agence vers le portail client (PORT-06).
//
// FileInterceptor : multer memoryStorage (buffer), limite 25 Mo, filtre MIME allow-list.
// Validation taille + MIME au boundary AVANT MinIO putObject (T-8-upload).
// @Inject explicite obligatoire (esbuild n'émet pas design:paramtypes — CLAUDE.md).
// forOrg(orgId).portalFile.create : isolation write cross-tenant (T-8-crosstenant).

const MAX_SIZE_BYTES = 25 * 1024 * 1024; // 25 Mo

@Controller("api/contacts")
export class PortalFilesController {
  constructor(@Inject(StorageService) private readonly storage: StorageService) {}

  // PORT-06 : upload d'un fichier depuis le dashboard agence vers le portail du contact.
  // Validations au boundary (T-8-upload) :
  //  1. MIME via fileFilter (multer) — rejeté si non dans PORTAL_ACCEPTED_MIME (liste partagée avec le téléchargement)
  //  2. Taille 25 Mo via limits.fileSize (multer) + check file.size post-parse
  // Écriture : forOrg(orgId).portalFile.create (isolation cross-tenant T-8-crosstenant).
  @Post(":id/portal-files")
  @HttpCode(201)
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: MAX_SIZE_BYTES },
      fileFilter: (_req, file, cb) => {
        cb(null, PORTAL_ACCEPTED_MIME.has(file.mimetype));
      },
    }),
  )
  async uploadPortalFile(
    @Session() session: UserSession<typeof auth>,
    @Param("id") contactId: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: { body?: { sizeBytes?: string } },
  ): Promise<{ id: string; filename: string; sizeBytes: number; uploadedAt: string }> {
    if (!file) {
      throw new BadRequestException({
        message: "Aucun fichier reçu ou type MIME non supporté.",
        i18nKey: "api.crm.portal_file_missing",
      });
    }

    // Validation taille (T-8-upload) : double-check côté serveur.
    // 1. file.size réel (multer post-parse) — protège contre les vrais gros fichiers.
    // 2. sizeBytes form field — déclaration client (ex: taille connue avant streaming partiel).
    //    Un client honnête l'envoie pour permettre un rejet précoce.
    const declaredSize = req.body?.sizeBytes ? Number(req.body.sizeBytes) : 0;
    if (file.size > MAX_SIZE_BYTES || declaredSize > MAX_SIZE_BYTES) {
      throw new BadRequestException({
        message: "Fichier trop volumineux (max 25 Mo).",
        i18nKey: "api.crm.portal_file_too_large",
      });
    }

    const orgId = requireOrg(session);

    // IDOR : le contactId doit appartenir à l'org AVANT tout upload (T-8-crosstenant).
    // Sans ce guard, forOrg injecte orgId sur la ligne PortalFile mais le contactId reste libre :
    // un PortalFile orphelin (orgId courant, contact d'une autre org) et un objet MinIO seraient créés.
    // Même pattern que portal-auth.service.ts (vérif contact.orgId avant émission du magic-link).
    const contact = await forOrg(orgId).contact.findFirst({ where: { id: contactId } });
    if (!contact) {
      throw new NotFoundException({
        message: "Contact introuvable dans cette organisation.",
        i18nKey: "api.crm.contact_not_found_in_this_org",
      });
    }

    const fileId = crypto.randomUUID();

    // Upload vers MinIO bucket nolvi-portal-files (non public).
    // Disque presque plein (pilote local) : 507 avec clé i18n, aucune ligne PortalFile n'est créée.
    let objectKey: string;
    try {
      objectKey = await this.storage.putPortalFile(orgId, contactId, fileId, file.originalname, file.buffer, file.mimetype);
    } catch (error) {
      if (error instanceof InsufficientStorageError) {
        throw new HttpException(
          { message: "Espace de stockage insuffisant, réessayez plus tard.", i18nKey: "api.crm.storage_insufficient" },
          HttpStatus.INSUFFICIENT_STORAGE,
        );
      }
      throw error;
    }

    // Persiste la ligne PortalFile (forOrg injecte orgId — isolation cross-tenant T-8-crosstenant).
    const record = await forOrg(orgId).portalFile.create({
      data: {
        id: fileId,
        orgId,
        contactId,
        filename: file.originalname,
        objectKey,
        contentType: file.mimetype,
        sizeBytes: file.size,
      },
    });

    return {
      id: record.id,
      filename: record.filename,
      sizeBytes: record.sizeBytes,
      uploadedAt: record.uploadedAt instanceof Date ? record.uploadedAt.toISOString() : String(record.uploadedAt),
    };
  }
}
