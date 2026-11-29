import { Controller, Get, Header, HttpCode, Inject, Param, Post, Res, StreamableFile } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { AllowPendingTerms } from "../onboarding/terms.guard";
import { requireOrg } from "../shared/require-org";
import { OrgExportService } from "./org-export.service";

// Sous-ensemble de la réponse HTTP utilisé pour suivre la fin du transfert.
interface DownloadResponse {
  writableFinished: boolean;
  once(event: "finish" | "close", listener: () => void): unknown;
}

// Exports de l'organisation (RGPD-01), réservés à l'owner. L'org vient toujours de la session ; l'export est
// retrouvé par { id, orgId de session } (404 sinon, IDOR). Le téléchargement passe par cette route
// authentifiée : aucune URL présignée.
// Exemptés de TermsGuard (décision d'Anis, 2026-11-21) : un owner qui refuse de nouveaux textes doit pouvoir
// partir avec ses données.
@AllowPendingTerms()
@Controller("api/orgs/me/exports")
export class OrgExportController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(OrgExportService) private readonly exports: OrgExportService) {}

  @OrgRoles(["owner"])
  @Get()
  list(@Session() session: UserSession<typeof auth>): Promise<OrgExportListDto> {
    return this.exports.list(requireOrg(session));
  }

  @OrgRoles(["owner"])
  @Post()
  @HttpCode(202)
  request(@Session() session: UserSession<typeof auth>): Promise<OrgExportDto> {
    return this.exports.requestRgpd(requireOrg(session), session.user.id);
  }

  @OrgRoles(["owner"])
  @Get(":id/download")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async download(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Res({ passthrough: true }) res: DownloadResponse,
  ): Promise<StreamableFile> {
    const orgId = requireOrg(session);
    const { stream, filename } = await this.exports.openDownload(orgId, id);
    // `downloadedAt` seulement si la réponse est allée au bout (`finish`) ; une coupure du client (`close` sans
    // `finish`) n'écrit rien et libère la source. Limite : `finish` = octets remis au noyau, pas accusé du client.
    res.once("finish", () => {
      if (res.writableFinished) void this.exports.markDownloaded(orgId, id);
    });
    res.once("close", () => {
      if (!res.writableFinished) stream.destroy();
    });
    return new StreamableFile(stream, { type: "application/zip", disposition: `attachment; filename="${filename}"` });
  }
}
