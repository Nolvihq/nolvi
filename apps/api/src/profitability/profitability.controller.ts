import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Put,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { I18nContext } from "nestjs-i18n";
import { auth } from "@kessel/auth";
import type {
  MemberProfileDto,
  OccupancyDto,
  ProjectProfitabilityDto,
  RevenueDto,
} from "@kessel/shared";
import { toApiLocale, type ApiLocale } from "../i18n/locale";
import { requireOrg } from "../shared/require-org";
import { ProfitabilityReadService } from "./profitability-read.service";
import { RevenueReadService } from "./revenue-read.service";
import { OccupancyReadService } from "./occupancy-read.service";
import { ExportsService } from "./exports.service";
import { MemberProfileService } from "./member-profile.service";
import { parseWindow } from "./window";
import { ProfitabilityWindowQuery } from "./dto/profitability-window.query";
import { UpdateMemberProfileDto } from "./dto/update-member-profile.dto";

const CSV_CONTENT_TYPE = "text/csv; charset=utf-8";

// Langue des en-têtes CSV : celle de la requête web, réduite à fr ou en (A-B26).
const requestLocale = (): ApiLocale => toApiLocale(I18nContext.current()?.lang);

// Rentabilité, occupation, exports comptables et profil membre (PROFIT-01..04).
// D-14 : OWNER SEUL pour toutes les routes (admin exclu). Le décorateur de classe est lu par le
// RolesGuard via getAllAndOverride : il couvre GET et PUT (T-04-24). Les marges, le coût interne et
// les exports sont confidentiels ; le serveur est l'autorité, l'UI ne fait que masquer.
@OrgRoles(["owner"])
@Controller("api/profitability")
export class ProfitabilityController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(ProfitabilityReadService) private readonly profitability: ProfitabilityReadService,
    @Inject(RevenueReadService) private readonly revenue: RevenueReadService,
    @Inject(OccupancyReadService) private readonly occupancy: OccupancyReadService,
    @Inject(ExportsService) private readonly exports: ExportsService,
    @Inject(MemberProfileService) private readonly memberProfile: MemberProfileService,
  ) {}

  @Get("projects")
  async listProjects(@Session() session: UserSession<typeof auth>): Promise<ProjectProfitabilityDto[]> {
    return this.profitability.listProjects(requireOrg(session));
  }

  @Get("projects/:id")
  async getProject(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<ProjectProfitabilityDto> {
    const project = await this.profitability.getProject(requireOrg(session), id);
    if (!project) {
      throw new NotFoundException({
        message: "Projet introuvable dans l'organisation.",
        i18nKey: "api.projects.not_found_in_org",
      });
    }
    return project;
  }

  @Get("revenue")
  async getRevenue(
    @Session() session: UserSession<typeof auth>,
    @Query() q: ProfitabilityWindowQuery,
  ): Promise<RevenueDto> {
    return this.revenue.getRevenue(requireOrg(session), parseWindow(q.from, q.to, new Date()));
  }

  @Get("occupancy")
  async getOccupancy(
    @Session() session: UserSession<typeof auth>,
    @Query() q: ProfitabilityWindowQuery,
  ): Promise<OccupancyDto> {
    return this.occupancy.getOccupancy(requireOrg(session), parseWindow(q.from, q.to, new Date()));
  }

  // Nom de fichier construit uniquement à partir de dates validées (ASCII, pas d'injection d'en-tête).
  @Get("exports/invoices.csv")
  @Header("Cache-Control", "no-store")
  async exportInvoices(
    @Session() session: UserSession<typeof auth>,
    @Query() q: ProfitabilityWindowQuery,
  ): Promise<StreamableFile> {
    const w = parseWindow(q.from, q.to, new Date());
    const buf = await this.exports.exportInvoices(requireOrg(session), w, requestLocale());
    return new StreamableFile(buf, {
      type: CSV_CONTENT_TYPE,
      disposition: `attachment; filename="factures_${w.from}_${w.to}.csv"`,
    });
  }

  @Get("exports/time-entries.csv")
  @Header("Cache-Control", "no-store")
  async exportTimeEntries(
    @Session() session: UserSession<typeof auth>,
    @Query() q: ProfitabilityWindowQuery,
  ): Promise<StreamableFile> {
    const w = parseWindow(q.from, q.to, new Date());
    const buf = await this.exports.exportTimeEntries(requireOrg(session), w, requestLocale());
    return new StreamableFile(buf, {
      type: CSV_CONTENT_TYPE,
      disposition: `attachment; filename="temps_${w.from}_${w.to}.csv"`,
    });
  }

  @Put("members/:userId")
  async upsertMemberProfile(
    @Session() session: UserSession<typeof auth>,
    @Param("userId") userId: string,
    @Body() dto: UpdateMemberProfileDto,
  ): Promise<MemberProfileDto> {
    return this.memberProfile.upsert(requireOrg(session), userId, dto);
  }
}
