import { Body, Controller, HttpCode, Inject, Patch, Post } from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import type { MonthlyExportSettingsDto, OrgExportDto } from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { RerunInvoiceExportDto, UpdateInvoiceExportDto } from "./invoice-export.dto";
import { InvoiceExportService } from "./invoice-export.service";

// Export mensuel des factures (RGPD-04, D-20, D-21), réservé à l'owner. L'org vient toujours de la session
// (T-04-70) et le destinataire est lu en base, jamais fourni par la requête (T-04-67).
// Pas de @AllowPendingTerms : seuls l'export RGPD et la suppression d'org sont exemptés de TermsGuard.
@Controller("api/orgs/me")
export class InvoiceExportController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InvoiceExportService) private readonly invoiceExports: InvoiceExportService) {}

  @OrgRoles(["owner"])
  @Patch("invoice-export")
  setEnabled(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: UpdateInvoiceExportDto,
  ): Promise<MonthlyExportSettingsDto> {
    return this.invoiceExports.setEnabled(requireOrg(session), dto.enabled);
  }

  @OrgRoles(["owner"])
  @Post("invoice-exports")
  @HttpCode(202)
  rerun(@Session() session: UserSession<typeof auth>, @Body() dto: RerunInvoiceExportDto): Promise<OrgExportDto> {
    return this.invoiceExports.rerun(requireOrg(session), dto.period ?? "");
  }
}
