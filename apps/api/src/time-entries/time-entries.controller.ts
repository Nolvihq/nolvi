import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { TimetrackService } from "@kessel/timetrack";
import {
  TIME_ENTRY_ERRORS,
  TimeEntryStatus,
  validateWindow,
  type ProjectTimeAggregateDto,
  type SubmitWeekResultDto,
  type TeamMemberDto,
  type TimeEntryDto,
  type TimeEntryViewDto,
} from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { getMemberRole } from "../rbac/member-role";
import { TimeAggregateService } from "./time-aggregate.service";
import { TimeEntriesReadService } from "./time-entries-read.service";
import { CreateTimeEntryDto } from "./dto/create-time-entry.dto";
import { UpdateTimeEntryDto } from "./dto/update-time-entry.dto";
import { ListTimeEntriesQuery } from "./dto/list-time-entries.query";
import { SubmitWeekDto } from "./dto/submit-week.dto";

const APPROVE_REJECT_MESSAGE = "Seul l'owner peut approuver ou rejeter une saisie de temps.";
const TEAM_MESSAGE = "Seul l'owner peut consulter l'équipe.";
const INVALID_WINDOW_MESSAGE = "Période invalide.";

// GET/POST/PATCH/DELETE /api/time-entries (TIME-01/08) — derrière l'AuthGuard global, préfixe "api/".
// Scoping org via TimetrackService -> forOrg(requireOrg(session)) : l'org active de la session est
// l'unique source de vérité. Aucune restriction de rôle sur le CRUD (member autorisé).
//
// LECTURE (D-10) : la liste est PAR UTILISATEUR par défaut (l'appelant). Lire le temps d'un autre
// membre, la file d'approbation et la liste d'équipe sont des lectures owner-only EXPLICITES.
//
// WORKFLOW D'APPROBATION (TIME-08, menace HIGH T-01-08) : l'approbation/rejet est owner-only. Le
// RolesGuard global ne bloque QUE le rôle viewer sur les writes — il N'IMPOSE PAS owner. Le check
// owner est donc EXPLICITE ici (getMemberRole === "owner") AVANT la transition APPROVED/REJECTED.
// La légalité de la transition (ALLOWED_TRANSITIONS) est, elle, garantie dans le service domaine.
//
// FRONTIÈRE (FOUND-05) : getMemberRole vit dans apps/api (table `member` Better Auth) — le check rôle
// ne peut donc PAS vivre dans @kessel/timetrack (domain->apps interdit). Il reste ICI.
@Controller("api/time-entries")
export class TimeEntriesController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TimetrackService) private readonly timetrack: TimetrackService,
    @Inject(TimeAggregateService) private readonly aggregate: TimeAggregateService,
    @Inject(TimeEntriesReadService) private readonly read: TimeEntriesReadService,
  ) {}

  @Post()
  async create(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: CreateTimeEntryDto,
  ): Promise<TimeEntryDto> {
    return this.timetrack.createTimeEntry(requireOrg(session), session.user.id, dto);
  }

  // D-10/D-11 : sans userId, uniquement les saisies de l'appelant (ferme la fuite org-wide).
  // Un autre userId est réservé à l'owner.
  @Get()
  async list(
    @Session() session: UserSession<typeof auth>,
    @Query() query: ListTimeEntriesQuery,
  ): Promise<TimeEntryViewDto[]> {
    const orgId = requireOrg(session);
    const target = query.userId ?? session.user.id;
    if (target !== session.user.id) {
      await this.assertOwner(orgId, session.user.id, TIME_ENTRY_ERRORS.OWNER_ONLY_READ, "api.time.read_other_owner_only");
    }
    if (query.from !== undefined || query.to !== undefined) {
      this.assertValidWindow(query.from, query.to);
    }
    return this.read.list(orgId, {
      userId: target,
      from: query.from,
      to: query.to,
      projectId: query.projectId,
      status: query.status,
    });
  }

  // D-14 : file À approuver (SUBMITTED de toute l'org), owner-only.
  @Get("approvals")
  async approvals(@Session() session: UserSession<typeof auth>): Promise<TimeEntryViewDto[]> {
    const orgId = requireOrg(session);
    await this.assertOwner(orgId, session.user.id, TEAM_MESSAGE, "api.time.team_owner_only");
    return this.read.approvals(orgId);
  }

  @Get("members")
  async members(@Session() session: UserSession<typeof auth>): Promise<TeamMemberDto[]> {
    const orgId = requireOrg(session);
    await this.assertOwner(orgId, session.user.id, TEAM_MESSAGE, "api.time.team_owner_only");
    return this.read.members(orgId);
  }

  // D-13 : soumission atomique des DRAFT de l'appelant sur la fenêtre. Viewer bloqué par le RolesGuard (POST).
  @Post("submit-week")
  @HttpCode(200)
  async submitWeek(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: SubmitWeekDto,
  ): Promise<SubmitWeekResultDto> {
    this.assertValidWindow(dto.from, dto.to);
    return this.timetrack.submitWeek(requireOrg(session), session.user.id, dto);
  }

  // TIME-06 : agrégat billable/non-billable scopé org. `?projectId=` : agrégat d'un seul projet
  // (fiche projet, Phase 7). La rentabilité (profitability-read.service.ts) a sa propre requête ;
  // la facturation ne consomme pas ce read-model.
  // Segment littéral "aggregate" : NestJS matche les routes statiques avant les params, et aucune
  // route @Get(":id") n'existe ici — pas de capture accidentelle.
  @Get("aggregate")
  async aggregateByProject(
    @Session() session: UserSession<typeof auth>,
    @Query("projectId", new ParseUUIDPipe({ optional: true })) projectId?: string,
  ): Promise<ProjectTimeAggregateDto[]> {
    const orgId = requireOrg(session);
    if (projectId === undefined) return this.aggregate.aggregateByProject(orgId);
    const one = await this.aggregate.aggregateForProject(orgId, projectId);
    return one ? [one] : [];
  }

  @Patch(":id")
  async update(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: UpdateTimeEntryDto,
  ): Promise<TimeEntryDto> {
    return this.timetrack.updateTimeEntry(requireOrg(session), session.user.id, id, dto);
  }

  @Delete(":id")
  async remove(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<void> {
    return this.timetrack.deleteTimeEntry(requireOrg(session), session.user.id, id);
  }

  // TIME-08 : l'AUTEUR soumet sa saisie DRAFT -> SUBMITTED. Pas de check owner (transition ouverte à
  // tout membre). La légalité DRAFT->SUBMITTED est garantie par ALLOWED_TRANSITIONS côté service.
  @Patch(":id/submit")
  async submit(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<TimeEntryDto> {
    return this.timetrack.transitionStatus(
      requireOrg(session),
      id,
      TimeEntryStatus.SUBMITTED,
      session.user.id,
    );
  }

  // TIME-08 (T-01-08, HIGH) : owner-only. Check EXPLICITE avant la transition SUBMITTED->APPROVED.
  @Patch(":id/approve")
  async approve(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<TimeEntryDto> {
    const orgId = requireOrg(session);
    await this.assertOwner(orgId, session.user.id, APPROVE_REJECT_MESSAGE, "api.time.approve_reject_owner_only");
    return this.timetrack.transitionStatus(orgId, id, TimeEntryStatus.APPROVED, session.user.id);
  }

  // TIME-08 (T-01-08, HIGH) : owner-only. Check EXPLICITE avant la transition SUBMITTED->REJECTED.
  @Patch(":id/reject")
  async reject(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<TimeEntryDto> {
    const orgId = requireOrg(session);
    await this.assertOwner(orgId, session.user.id, APPROVE_REJECT_MESSAGE, "api.time.approve_reject_owner_only");
    return this.timetrack.transitionStatus(orgId, id, TimeEntryStatus.REJECTED, session.user.id);
  }

  // Check owner EXPLICITE (T-01-08) : getMemberRole résout le rôle depuis la table Better Auth `member`
  // (fail-closed — les erreurs de lookup propagent). Tout rôle != "owner" (member/admin/viewer/null) ->
  // 403. Le RolesGuard ne couvre PAS ce cas (il ne bloque que viewer) : l'escalade d'approbation par un
  // membre non-owner DOIT être refusée ici.
  private async assertOwner(orgId: string, userId: string, message: string, i18nKey: string): Promise<void> {
    const role = await getMemberRole(orgId, userId);
    if (role !== "owner") {
      throw new ForbiddenException({ message, i18nKey });
    }
  }

  private assertValidWindow(from: string | undefined, to: string | undefined): void {
    if (!validateWindow(from, to).ok) throw new BadRequestException({ message: INVALID_WINDOW_MESSAGE, i18nKey: "api.time.invalid_window" });
  }
}
