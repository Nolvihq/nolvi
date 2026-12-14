import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { forOrg, type OrgScopedCreate, type Prisma } from "@nolvi/db";
import {
  ALLOWED_TRANSITIONS,
  TIME_ENTRY_ERROR_KEYS,
  TIME_ENTRY_ERRORS,
  TIMER_ERROR_KEYS,
  TIMER_ERRORS,
  TimeEntryStatus,
  type SubmitWeekInput,
  type SubmitWeekResultDto,
  type TimeEntryDto,
  type TimeEntryInput,
} from "@nolvi/shared";

// TimetrackService — logique domaine time-tracking (@nolvi/timetrack, type:domain scope:timetrack).
//
// FRONTIÈRES (FOUND-05) : ce service consomme @nolvi/db via forOrg(orgId) UNIQUEMENT — jamais le
// client Prisma brut non scopé (réservé à l'infra). Le contrat de DTO vient de @nolvi/shared. Aucun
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
  description: string | null;
  billable: boolean;
  hourlyRate: { toString(): string };
  status: TimeEntryStatus;
  approvedById: string | null;
  approvedAt: Date | null;
  invoicedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

// Patch autorisé sur une entrée : champs éditables uniquement. hourlyRate (snapshot figé) et status
// (géré par le workflow d'approbation, Plan 03) sont VOLONTAIREMENT exclus.
type TimeEntryPatch = Partial<Pick<TimeEntryInput, "description" | "durationMinutes" | "billable" | "date">>;

// Client transactionnel forOrg, dérivé du type de forOrg (aucun import du client Prisma brut — FOUND-05).
export type Tx = Parameters<Parameters<ReturnType<typeof forOrg>["$transaction"]>[0]>[0];

// D-08 : description facultative — vide / blanche => null, sinon trim.
function normalizeDescription(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

@Injectable()
export class TimetrackService {
  // TIME-01 / TIME-04 : crée une saisie de temps en figeant le taux du projet (snapshot atomique).
  // Enveloppe transactionnelle de createWithin (lecture Project + create dans la MÊME $transaction forOrg).
  async createTimeEntry(
    orgId: string,
    userId: string,
    input: TimeEntryInput,
  ): Promise<TimeEntryDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      // WR-08 : saisie manuelle refusée sur projet non ACTIVE (même règle que le démarrage du chrono).
      // Contrôle ici et PAS dans createWithin : l'arrêt du chrono (TimerService.finishSession) passe par
      // createWithin et ne doit pas perdre le temps chronométré si le projet est clos entre-temps.
      // Projet absent -> createWithin lève le 404 existant.
      const project = await tx.project.findFirst({ where: { id: input.projectId } });
      if (project && project.status !== "ACTIVE") {
        throw new BadRequestException({
          message: TIMER_ERRORS.PROJECT_NOT_ACTIVE,
          i18nKey: TIMER_ERROR_KEYS.PROJECT_NOT_ACTIVE,
        });
      }
      return this.createWithin(tx, userId, input);
    });
  }

  // Projet de l'org courante (forOrg) ou 404 : un projectId hors org ressort comme introuvable (IDOR).
  async requireProject(tx: Tx, projectId: string) {
    const project = await tx.project.findFirst({ where: { id: projectId } });
    if (!project) {
      throw new NotFoundException({
        message: TIMER_ERRORS.PROJECT_NOT_FOUND,
        i18nKey: TIMER_ERROR_KEYS.PROJECT_NOT_FOUND,
      });
    }
    return project;
  }

  // Une tâche facultative doit appartenir au projet visé, sinon 400.
  async assertTaskInProject(tx: Tx, projectId: string, taskId: string | null | undefined): Promise<void> {
    if (!taskId) return;
    const task = await tx.task.findFirst({ where: { id: taskId, projectId } });
    if (!task) {
      throw new BadRequestException({
        message: TIME_ENTRY_ERRORS.TASK_NOT_IN_PROJECT,
        i18nKey: TIME_ENTRY_ERROR_KEYS.TASK_NOT_IN_PROJECT,
      });
    }
  }

  // D-05 : chemin de création UNIQUE avec snapshot (hourlyRate + costRate), réutilisable par le timer
  // dans SA transaction (pas de transaction propre ici). orgId est injecté par forOrg (withOrgData) — ne
  // PAS le mettre dans data. Un projectId hors org -> findFirst scopé null -> 404 (IDOR). Un taskId doit
  // appartenir au projet (Task n'est pas scopée org : le contrôle projet ci-dessus prouve l'org).
  async createWithin(tx: Tx, userId: string, input: TimeEntryInput): Promise<TimeEntryDto> {
    const project = await this.requireProject(tx, input.projectId);
    await this.assertTaskInProject(tx, input.projectId, input.taskId);
    const profile = await tx.memberProfile.findFirst({ where: { userId } });
    const payload: OrgScopedCreate<Prisma.TimeEntryUncheckedCreateInput> = {
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      userId,
      date: new Date(input.date),
      durationMinutes: input.durationMinutes,
      description: normalizeDescription(input.description),
      billable: input.billable ?? true,
      hourlyRate: project.hourlyRate, // SNAPSHOT figé — Prisma.Decimal, jamais Number()
      // SNAPSHOT coût interne du membre (D-02) — Prisma.Decimal verbatim, null si absent, JAMAIS 0
      costRate: profile?.costRate ?? null,
      status: TimeEntryStatus.DRAFT,
    };
    const entry = await tx.timeEntry.create({
      // orgId injecté par forOrg (withOrgData)
      data: payload as Prisma.TimeEntryUncheckedCreateInput,
    });
    return this.toDto(entry as TimeEntryRow);
  }

  // TIME-01 : met à jour une entrée (champs éditables seulement). Le snapshot hourlyRate et le status
  // ne sont JAMAIS modifiables ici (snapshot figé ; status géré par le workflow d'approbation).
  //
  // GARDES (D-11, D-12, TIME-07) : toutes dans la clause WHERE de l'écriture elle-même (updateMany
  // count-checké, pas de read-then-write -> pas de fenêtre de course) :
  //   - userId = acteur (auteur seulement, aucune exception owner) ;
  //   - invoicedAt null (une saisie facturée est figée) ;
  //   - status DRAFT, ou REJECTED (qui repasse alors DRAFT et perd son approbation).
  // count===0 -> explainRefusal distingue 404 / NOT_AUTHOR / INVOICED / LOCKED_STATUS.
  async updateTimeEntry(
    orgId: string,
    actorUserId: string,
    id: string,
    patch: TimeEntryPatch,
  ): Promise<TimeEntryDto> {
    const data: Prisma.TimeEntryUncheckedUpdateManyInput = {};
    if (patch.description !== undefined) data.description = normalizeDescription(patch.description);
    if (patch.durationMinutes !== undefined) data.durationMinutes = patch.durationMinutes;
    if (patch.billable !== undefined) data.billable = patch.billable;
    if (patch.date !== undefined) data.date = new Date(patch.date);

    return forOrg(orgId).$transaction(async (tx) => {
      const draft = await tx.timeEntry.updateMany({
        where: { id, userId: actorUserId, invoicedAt: null, status: TimeEntryStatus.DRAFT },
        data,
      });
      if (draft.count === 0) {
        const rejected = await tx.timeEntry.updateMany({
          where: { id, userId: actorUserId, invoicedAt: null, status: TimeEntryStatus.REJECTED },
          data: { ...data, status: TimeEntryStatus.DRAFT, approvedById: null, approvedAt: null },
        });
        if (rejected.count === 0) {
          await this.explainRefusal(tx, id, actorUserId);
        }
      }
      const row = await tx.timeEntry.findFirst({ where: { id } });
      return this.toDto(row as TimeEntryRow);
    });
  }

  // TIME-01 : supprime une entrée de l'org (scopée forOrg — une entrée d'une autre org est invisible).
  // Mêmes gardes que updateTimeEntry (auteur, non facturée, DRAFT ou REJECTED) dans le WHERE du deleteMany.
  async deleteTimeEntry(orgId: string, actorUserId: string, id: string): Promise<void> {
    await forOrg(orgId).$transaction(async (tx) => {
      const res = await tx.timeEntry.deleteMany({
        where: {
          id,
          userId: actorUserId,
          invoicedAt: null,
          status: { in: [TimeEntryStatus.DRAFT, TimeEntryStatus.REJECTED] },
        },
      });
      if (res.count === 0) {
        await this.explainRefusal(tx, id, actorUserId);
      }
    });
  }

  // Appelée quand une écriture gardée n'a touché aucune ligne : relit la ligne (scopée org) et lève
  // l'erreur la plus précise, dans l'ordre 404 -> NOT_AUTHOR -> INVOICED -> LOCKED_STATUS.
  private async explainRefusal(tx: Tx, id: string, actorUserId: string): Promise<never> {
    const row = (await tx.timeEntry.findFirst({ where: { id } })) as TimeEntryRow | null;
    if (!row) {
      throw new NotFoundException({
        message: TIME_ENTRY_ERRORS.NOT_FOUND,
        i18nKey: TIME_ENTRY_ERROR_KEYS.NOT_FOUND,
      });
    }
    if (row.userId !== actorUserId) {
      throw new ForbiddenException({
        message: TIME_ENTRY_ERRORS.NOT_AUTHOR,
        i18nKey: TIME_ENTRY_ERROR_KEYS.NOT_AUTHOR,
      });
    }
    if (row.invoicedAt) {
      throw new ForbiddenException({
        message: TIME_ENTRY_ERRORS.INVOICED,
        i18nKey: TIME_ENTRY_ERROR_KEYS.INVOICED,
      });
    }
    throw new ForbiddenException({
      message: TIME_ENTRY_ERRORS.LOCKED_STATUS,
      i18nKey: TIME_ENTRY_ERROR_KEYS.LOCKED_STATUS,
    });
  }

  // TIME-08 : transition d'état GÉNÉRIQUE du workflow d'approbation, scopée org.
  //
  // FRONTIÈRE (FOUND-05) : ce service domaine ne connaît PAS les rôles (getMemberRole vit dans apps/api).
  // Le check owner (owner-only pour APPROVED/REJECTED) est fait EXPLICITEMENT dans le controller AVANT
  // cet appel. Ici on ne fait respecter QUE la légalité de la transition (ALLOWED_TRANSITIONS) — garde
  // anti-régression (T-01-09 : APPROVED est terminal, on ne peut pas rouvrir une entrée approuvée).
  //
  // CR-01 : la garde vit dans le WHERE de l'updateMany (id + status courant + invoicedAt null, même pattern
  // que updateTimeEntry) et count===0 est traité. Une $transaction seule ne protège PAS d'une mise à jour
  // perdue en READ COMMITTED : la lecture initiale peut être périmée au moment de l'écriture. Un id absent
  // DANS l'org (autre org ou inexistant) -> 404 (IDOR).
  // actorUserId (fourni par le controller = session.user.id) est figé sur approvedById quand la cible est
  // APPROVED ou REJECTED, avec approvedAt = maintenant.
  async transitionStatus(
    orgId: string,
    id: string,
    target: TimeEntryStatus,
    actorUserId: string,
  ): Promise<TimeEntryDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const entry = await tx.timeEntry.findFirst({ where: { id } });
      if (!entry) {
        throw new NotFoundException({ message: TIME_ENTRY_ERRORS.NOT_FOUND, i18nKey: TIME_ENTRY_ERROR_KEYS.NOT_FOUND });
      }
      // D-11 : seul l'auteur soumet sa saisie (avant le contrôle de transition).
      if (target === TimeEntryStatus.SUBMITTED && (entry as TimeEntryRow).userId !== actorUserId) {
        throw new ForbiddenException({
          message: TIME_ENTRY_ERRORS.NOT_AUTHOR,
          i18nKey: TIME_ENTRY_ERROR_KEYS.NOT_AUTHOR,
        });
      }
      const current = (entry as TimeEntryRow).status;
      const allowed = ALLOWED_TRANSITIONS[current] ?? [];
      if (!allowed.includes(target)) {
        throw new BadRequestException({
          message: `Transition ${current} -> ${target} non autorisée.`,
          i18nKey: "domain.time_entry.transition_not_allowed",
          i18nArgs: { from: current, to: target },
        });
      }
      const data: Prisma.TimeEntryUncheckedUpdateManyInput = { status: target };
      if (target === TimeEntryStatus.APPROVED || target === TimeEntryStatus.REJECTED) {
        data.approvedById = actorUserId;
        data.approvedAt = new Date();
      }
      const res = await tx.timeEntry.updateMany({
        where: { id, status: current, invoicedAt: null },
        data,
      });
      const row = (await tx.timeEntry.findFirst({ where: { id } })) as TimeEntryRow | null;
      if (!row) {
        throw new NotFoundException({
          message: TIME_ENTRY_ERRORS.NOT_FOUND,
          i18nKey: TIME_ENTRY_ERROR_KEYS.NOT_FOUND,
        });
      }
      if (res.count === 0) {
        if (row.invoicedAt) {
          throw new ForbiddenException({
            message: TIME_ENTRY_ERRORS.INVOICED,
            i18nKey: TIME_ENTRY_ERROR_KEYS.INVOICED,
          });
        }
        throw new ConflictException({
          message: TIME_ENTRY_ERRORS.CONCURRENT_CHANGE,
          i18nKey: TIME_ENTRY_ERROR_KEYS.CONCURRENT_CHANGE,
        });
      }
      return this.toDto(row);
    });
  }

  // D-13 : soumet en un seul UPDATE les saisies DRAFT non facturées de l'appelant dans [from, to]
  // (YYYY-MM-DD, fenêtre déjà validée par le controller). Scopé org (forOrg) + userId : jamais celles
  // d'un autre membre. Les REJECTED ne sont pas soumises ici (elles repassent DRAFT à l'édition).
  async submitWeek(orgId: string, userId: string, input: SubmitWeekInput): Promise<SubmitWeekResultDto> {
    const res = await forOrg(orgId).timeEntry.updateMany({
      where: {
        userId,
        status: TimeEntryStatus.DRAFT,
        invoicedAt: null,
        date: { gte: new Date(input.from), lte: new Date(input.to) },
      },
      data: { status: TimeEntryStatus.SUBMITTED },
    });
    return { submitted: res.count };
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
      description: row.description ?? null,
      billable: row.billable,
      hourlyRate: row.hourlyRate.toString(), // snapshot figé Decimal -> string (TIME-04)
      status: row.status,
      approvedById: row.approvedById ?? null,
      approvedAt: row.approvedAt != null ? row.approvedAt.toISOString() : null,
      invoicedAt: row.invoicedAt != null ? row.invoicedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
