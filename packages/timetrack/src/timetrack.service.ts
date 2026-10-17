import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import {
  ALLOWED_TRANSITIONS,
  TimeEntryStatus,
  type TimeEntryDto,
  type TimeEntryInput,
} from "@kessel/shared";

// TimetrackService — logique domaine time-tracking (@kessel/timetrack, type:domain scope:timetrack).
//
// FRONTIÈRES (FOUND-05) : ce service consomme @kessel/db via forOrg(orgId) UNIQUEMENT — jamais le
// client Prisma brut non scopé (réservé à l'infra). Le contrat de DTO vient de @kessel/shared. Aucun
// import d'un autre domaine. L'orgId reçu = session.activeOrganizationId (source canonique).
//
// INVARIANT CENTRAL (TIME-04) : createTimeEntry FIGE le Project.hourlyRate dans TimeEntry.hourlyRate
// au moment T, dans une SEULE $transaction (lecture Project + create) — pas de fenêtre de course.
// hourlyRate est un Prisma.Decimal copié VERBATIM ; JAMAIS via Number() (Pitfall 2, perte de précision).
// Modifier Project.hourlyRate ensuite ne touche donc jamais les entrées existantes.

// Forme brute d'une ligne TimeEntry telle que renvoyée par forOrg(orgId).timeEntry.* .
// hourlyRate est un Prisma.Decimal (objet .toString()) — typé large pour rester indépendant du runtime Decimal.
type TimeEntryRow = {
  id: string;
  projectId: string;
  taskId: string | null;
  userId: string;
  date: Date;
  durationMinutes: number;
  description: string;
  billable: boolean;
  hourlyRate: { toString(): string };
  status: TimeEntryStatus;
  approvedById: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

// Patch autorisé sur une entrée : champs éditables uniquement. hourlyRate (snapshot figé) et status
// (géré par le workflow d'approbation, Plan 03) sont VOLONTAIREMENT exclus.
type TimeEntryPatch = Partial<Pick<TimeEntryInput, "description" | "durationMinutes" | "billable" | "date">>;

@Injectable()
export class TimetrackService {
  // TIME-01 / TIME-04 : crée une saisie de temps en figeant le taux du projet (snapshot atomique).
  // La lecture du Project ET la création de la TimeEntry vivent dans la MÊME $transaction forOrg :
  // orgId est injecté automatiquement par forOrg sur le create (withOrgData) — ne PAS le mettre dans data.
  // Un projectId inexistant DANS l'org (ou appartenant à une autre org) -> findFirst scopé null -> 404 (IDOR).
  async createTimeEntry(
    orgId: string,
    userId: string,
    input: TimeEntryInput,
  ): Promise<TimeEntryDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const project = await tx.project.findFirst({ where: { id: input.projectId } });
      if (!project) {
        throw new NotFoundException("Projet introuvable dans l'organisation.");
      }
      const profile = await tx.memberProfile.findFirst({ where: { userId } });
      const entry = await tx.timeEntry.create({
        data: {
          projectId: input.projectId,
          taskId: input.taskId ?? null,
          userId,
          date: new Date(input.date),
          durationMinutes: input.durationMinutes,
          description: input.description,
          billable: input.billable ?? true,
          hourlyRate: project.hourlyRate, // SNAPSHOT figé — Prisma.Decimal, jamais Number()
          // SNAPSHOT coût interne du membre (D-02) — Prisma.Decimal verbatim, null si absent, JAMAIS 0
          costRate: profile?.costRate ?? null,
          status: TimeEntryStatus.DRAFT,
        } as never,
      });
      return this.toDto(entry as TimeEntryRow);
    });
  }

  // TIME-01 : liste les entrées de l'org (scopées forOrg), triées date desc. Filtre projectId côté DB.
  async listByOrg(orgId: string, filters?: { projectId?: string }): Promise<TimeEntryDto[]> {
    const rows = await forOrg(orgId).timeEntry.findMany({
      where: filters?.projectId ? { projectId: filters.projectId } : {},
      orderBy: { date: "desc" },
    });
    return rows.map((r) => this.toDto(r as TimeEntryRow));
  }

  // TIME-01 : met à jour une entrée (champs éditables seulement). Le snapshot hourlyRate et le status
  // ne sont JAMAIS modifiables ici (snapshot figé ; status géré par le workflow d'approbation Plan 03).
  //
  // VERROU DE FACTURATION (TIME-07, Pitfall 4) : une entrée FACTURÉE (invoicedAt non-null) est un
  // élément d'un document légal figé -> lecture seule (403). On utilise un `updateMany where
  // invoicedAt:null` count-checké plutôt qu'un read-then-write : la garde vit dans la clause WHERE de
  // l'écriture elle-même (pas de fenêtre de course avec un claim concurrent). count===0 distingue
  // ensuite 404 (entrée inexistante dans l'org) de 403 (entrée verrouillée).
  async updateTimeEntry(
    orgId: string,
    id: string,
    patch: TimeEntryPatch,
  ): Promise<TimeEntryDto> {
    const data: Record<string, unknown> = {};
    if (patch.description !== undefined) data.description = patch.description;
    if (patch.durationMinutes !== undefined) data.durationMinutes = patch.durationMinutes;
    if (patch.billable !== undefined) data.billable = patch.billable;
    if (patch.date !== undefined) data.date = new Date(patch.date);

    const res = await forOrg(orgId).timeEntry.updateMany({
      where: { id, invoicedAt: null },
      data: data as never,
    });
    if (res.count === 0) {
      const exists = await forOrg(orgId).timeEntry.findFirst({ where: { id } });
      if (!exists) {
        throw new NotFoundException("Saisie de temps introuvable dans l'organisation.");
      }
      throw new ForbiddenException("Saisie facturée : verrouillée (TIME-07).");
    }
    const row = await forOrg(orgId).timeEntry.findFirst({ where: { id } });
    return this.toDto(row as TimeEntryRow);
  }

  // TIME-01 : supprime une entrée de l'org (scopée forOrg — une entrée d'une autre org est invisible).
  //
  // VERROU DE FACTURATION (TIME-07) : même garde count-checkée que updateTimeEntry — une entrée
  // facturée ne peut PAS être supprimée (403). deleteMany where invoicedAt:null ; count===0 -> 404 vs 403.
  async deleteTimeEntry(orgId: string, id: string): Promise<void> {
    const res = await forOrg(orgId).timeEntry.deleteMany({ where: { id, invoicedAt: null } });
    if (res.count === 0) {
      const exists = await forOrg(orgId).timeEntry.findFirst({ where: { id } });
      if (!exists) {
        throw new NotFoundException("Saisie de temps introuvable dans l'organisation.");
      }
      throw new ForbiddenException("Saisie facturée : verrouillée (TIME-07).");
    }
  }

  // TIME-08 : transition d'état GÉNÉRIQUE du workflow d'approbation, scopée org.
  //
  // FRONTIÈRE (FOUND-05) : ce service domaine ne connaît PAS les rôles (getMemberRole vit dans apps/api).
  // Le check owner (owner-only pour APPROVED/REJECTED) est fait EXPLICITEMENT dans le controller AVANT
  // cet appel. Ici on ne fait respecter QUE la légalité de la transition (ALLOWED_TRANSITIONS) — garde
  // anti-régression (T-01-09 : APPROVED est terminal, on ne peut pas rouvrir une entrée approuvée).
  //
  // La lecture de l'état courant et l'update vivent dans la MÊME $transaction forOrg : pas de fenêtre de
  // course (deux décideurs concurrents). Un id absent DANS l'org (autre org ou inexistant) -> 404 (IDOR).
  // approverId (fourni par le controller = session.user.id) est figé sur approvedById quand la cible est
  // APPROVED ou REJECTED, avec approvedAt = maintenant.
  async transitionStatus(
    orgId: string,
    id: string,
    target: TimeEntryStatus,
    approverId?: string,
  ): Promise<TimeEntryDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const entry = await tx.timeEntry.findFirst({ where: { id } });
      if (!entry) {
        throw new NotFoundException("Saisie de temps introuvable dans l'organisation.");
      }
      const current = (entry as TimeEntryRow).status;
      const allowed = ALLOWED_TRANSITIONS[current] ?? [];
      if (!allowed.includes(target)) {
        throw new BadRequestException(`Transition ${current} -> ${target} non autorisée.`);
      }
      const data: Record<string, unknown> = { status: target };
      if (target === TimeEntryStatus.APPROVED || target === TimeEntryStatus.REJECTED) {
        data.approvedById = approverId ?? null;
        data.approvedAt = new Date();
      }
      const row = await tx.timeEntry.update({ where: { id }, data: data as never });
      return this.toDto(row as TimeEntryRow);
    });
  }

  // Map ligne brute -> DTO au boundary : Decimal -> string (Pitfall 2, précision monétaire), dates -> ISO.
  // JAMAIS Number(hourlyRate) ni Number(durationMinutes) — durationMinutes reste un Int natif.
  private toDto(row: TimeEntryRow): TimeEntryDto {
    return {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId ?? null,
      userId: row.userId,
      date: row.date.toISOString(),
      durationMinutes: row.durationMinutes,
      description: row.description,
      billable: row.billable,
      hourlyRate: row.hourlyRate.toString(), // snapshot figé Decimal -> string (TIME-04)
      status: row.status,
      approvedById: row.approvedById ?? null,
      approvedAt: row.approvedAt != null ? row.approvedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
