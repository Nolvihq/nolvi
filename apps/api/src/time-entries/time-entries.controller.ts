import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { TimetrackService } from "@kessel/timetrack";
import {
  TimeEntryStatus,
  type ProjectTimeAggregateDto,
  type TimeEntryDto,
} from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { getMemberRole } from "../rbac/member-role";
import { TimeAggregateService } from "./time-aggregate.service";
import { CreateTimeEntryDto } from "./dto/create-time-entry.dto";
import { UpdateTimeEntryDto } from "./dto/update-time-entry.dto";

// GET/POST/PATCH/DELETE /api/time-entries (TIME-01/08) — derrière l'AuthGuard global, préfixe "api/".
// Scoping org via TimetrackService -> forOrg(requireOrg(session)) : l'org active de la session est
// l'unique source de vérité. Aucune restriction de rôle sur le CRUD (member autorisé).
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
  ) {}

  @Post()
  async create(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: CreateTimeEntryDto,
  ): Promise<TimeEntryDto> {
    return this.timetrack.createTimeEntry(requireOrg(session), session.user.id, dto);
  }

  @Get()
  async list(
    @Session() session: UserSession<typeof auth>,
    @Query("projectId") projectId?: string,
  ): Promise<TimeEntryDto[]> {
    return this.timetrack.listByOrg(requireOrg(session), projectId ? { projectId } : undefined);
  }

  // TIME-06 : agrégation du temps par projet (split billable/non-billable), scopée à l'org active.
  // Segment littéral "aggregate" : NestJS matche les routes statiques avant les params, et aucune
  // route @Get(":id") n'existe ici — pas de capture accidentelle. Read-model consommé par la
  // facturation (Phase 2) et la rentabilité (Phase 4).
  @Get("aggregate")
  async aggregateByProject(
    @Session() session: UserSession<typeof auth>,
  ): Promise<ProjectTimeAggregateDto[]> {
    return this.aggregate.aggregateByProject(requireOrg(session));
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
    await this.assertOwner(orgId, session.user.id);
    return this.timetrack.transitionStatus(orgId, id, TimeEntryStatus.APPROVED, session.user.id);
  }

  // TIME-08 (T-01-08, HIGH) : owner-only. Check EXPLICITE avant la transition SUBMITTED->REJECTED.
  @Patch(":id/reject")
  async reject(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<TimeEntryDto> {
    const orgId = requireOrg(session);
    await this.assertOwner(orgId, session.user.id);
    return this.timetrack.transitionStatus(orgId, id, TimeEntryStatus.REJECTED, session.user.id);
  }

  // Check owner EXPLICITE (T-01-08) : getMemberRole résout le rôle depuis la table Better Auth `member`
  // (fail-closed — les erreurs de lookup propagent). Tout rôle != "owner" (member/admin/viewer/null) ->
  // 403. Le RolesGuard ne couvre PAS ce cas (il ne bloque que viewer) : l'escalade d'approbation par un
  // membre non-owner DOIT être refusée ici.
  private async assertOwner(orgId: string, userId: string): Promise<void> {
    const role = await getMemberRole(orgId, userId);
    if (role !== "owner") {
      throw new ForbiddenException("Seul l'owner peut approuver ou rejeter une saisie de temps.");
    }
  }
}
