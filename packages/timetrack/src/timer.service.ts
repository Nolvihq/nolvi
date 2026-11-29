import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { forOrg, type OrgScopedCreate, type Prisma } from "@kessel/db";
import {
  TIME_ENTRY_ERROR_KEYS,
  TIME_ENTRY_ERRORS,
  TIMER_ERROR_KEYS,
  TIMER_ERRORS,
  TimerState,
  computeElapsedSeconds,
  elapsedToMinutes,
  parisToday,
  type StartTimerInput,
  type StartTimerResultDto,
  type StopTimerResultDto,
  type TimerDto,
} from "@kessel/shared";
import { TimetrackService, type Tx } from "./timetrack.service";

// TimerService — chrono persisté (TIME-02, @kessel/timetrack).
//
// FRONTIÈRES (FOUND-05) : forOrg(orgId) UNIQUEMENT (jamais le client Prisma brut). orgId/userId viennent
// de la session. L'état vit EXCLUSIVEMENT dans TimerSession : l'écoulé est recalculé à chaque lecture
// depuis des horodatages serveur (accumulé + segment en cours) — aucune dépendance au client.
//
// INVARIANTS :
//   - D-01 : une session = UNE saisie à l'arrêt, durée = segments RUNNING seulement (pauses exclues).
//   - D-02 : un seul chrono par (org, user), garanti par l'unique DB ; start arrête l'ancien et crée sa
//     saisie dans la MÊME transaction (remplacement atomique).
//   - D-03/A2 : arrondi à la minute la plus proche (min 1), plafonné à 1440 avec truncated=true.
//   - D-05 : la saisie passe par TimetrackService.createWithin (snapshot hourlyRate + costRate, DRAFT).
//   - A-03 : date de la saisie = jour Europe/Paris du premier démarrage ; aucun arrêt automatique.
//   - T-05-19 : deleteMany({ id, userId }) count-checké AVANT createWithin => un seul stop gagne.

type TimerRow = {
  id: string;
  userId: string;
  projectId: string;
  taskId: string | null;
  description: string | null;
  billable: boolean;
  state: TimerState;
  startedAt: Date;
  segmentStartedAt: Date | null;
  accumulatedSeconds: number;
};

const PRISMA_UNIQUE_VIOLATION = "P2002";

@Injectable()
export class TimerService {
  // esbuild n'émet pas design:paramtypes : injection explicite.
  constructor(@Inject(TimetrackService) private readonly timetrack: TimetrackService) {}

  async current(orgId: string, userId: string, now: Date = new Date()): Promise<TimerDto | null> {
    return forOrg(orgId).$transaction(async (tx) => {
      const row = (await tx.timerSession.findFirst({ where: { userId } })) as TimerRow | null;
      return row ? this.toDto(tx, row, now) : null;
    });
  }

  // D-02 : arrête l'éventuel chrono courant (saisie créée) puis démarre le nouveau, en une transaction.
  async start(
    orgId: string,
    userId: string,
    input: StartTimerInput,
    now: Date = new Date(),
  ): Promise<StartTimerResultDto> {
    try {
      return await forOrg(orgId).$transaction(async (tx) => {
        const project = await tx.project.findFirst({ where: { id: input.projectId } });
        if (!project) {
          throw new NotFoundException({
            message: TIMER_ERRORS.PROJECT_NOT_FOUND,
            i18nKey: TIMER_ERROR_KEYS.PROJECT_NOT_FOUND,
          });
        }
        if ((project as { status: string }).status !== "ACTIVE") {
          throw new BadRequestException({
            message: TIMER_ERRORS.PROJECT_NOT_ACTIVE,
            i18nKey: TIMER_ERROR_KEYS.PROJECT_NOT_ACTIVE,
          });
        }
        if (input.taskId) {
          const task = await tx.task.findFirst({ where: { id: input.taskId, projectId: input.projectId } });
          if (!task) {
            throw new BadRequestException({
              message: TIME_ENTRY_ERRORS.TASK_NOT_IN_PROJECT,
              i18nKey: TIME_ENTRY_ERROR_KEYS.TASK_NOT_IN_PROJECT,
            });
          }
        }

        const existing = (await tx.timerSession.findFirst({ where: { userId } })) as TimerRow | null;
        const stopped = existing ? await this.finishSession(tx, userId, existing, now) : null;

        const payload: OrgScopedCreate<Prisma.TimerSessionUncheckedCreateInput> = {
          userId,
          projectId: input.projectId,
          taskId: input.taskId ?? null,
          description: input.description?.trim() || null,
          billable: input.billable ?? true,
          state: TimerState.RUNNING,
          startedAt: now,
          segmentStartedAt: now,
          accumulatedSeconds: 0,
        };
        const created = (await tx.timerSession.create({
          // orgId injecté par forOrg (withOrgData)
          data: payload as Prisma.TimerSessionUncheckedCreateInput,
        })) as TimerRow;
        return { timer: await this.toDto(tx, created, now), stopped };
      });
    } catch (err) {
      // Deux start concurrents : l'unique (orgId,userId) refuse le second.
      if ((err as { code?: string }).code === PRISMA_UNIQUE_VIOLATION) {
        throw new ConflictException({ message: TIMER_ERRORS.CONCURRENT, i18nKey: TIMER_ERROR_KEYS.CONCURRENT });
      }
      throw err;
    }
  }

  // Idempotent si déjà PAUSED. Garde optimiste sur (state, segmentStartedAt) : count 0 => 409.
  async pause(orgId: string, userId: string, now: Date = new Date()): Promise<TimerDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const row = await this.requireSession(tx, userId);
      if (row.state === TimerState.PAUSED) return this.toDto(tx, row, now);
      const res = await tx.timerSession.updateMany({
        where: { id: row.id, state: TimerState.RUNNING, segmentStartedAt: row.segmentStartedAt },
        data: {
          state: TimerState.PAUSED,
          accumulatedSeconds: computeElapsedSeconds(row, now),
          segmentStartedAt: null,
        },
      });
      if (res.count === 0) {
        throw new ConflictException({
          message: TIMER_ERRORS.CONCURRENT,
          i18nKey: TIMER_ERROR_KEYS.CONCURRENT,
        });
      }
      return this.toDto(tx, await this.requireSession(tx, userId), now);
    });
  }

  // Idempotent si déjà RUNNING.
  async resume(orgId: string, userId: string, now: Date = new Date()): Promise<TimerDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const row = await this.requireSession(tx, userId);
      if (row.state === TimerState.RUNNING) return this.toDto(tx, row, now);
      const res = await tx.timerSession.updateMany({
        where: { id: row.id, state: TimerState.PAUSED },
        data: { state: TimerState.RUNNING, segmentStartedAt: now },
      });
      if (res.count === 0) {
        throw new ConflictException({
          message: TIMER_ERRORS.CONCURRENT,
          i18nKey: TIMER_ERROR_KEYS.CONCURRENT,
        });
      }
      return this.toDto(tx, await this.requireSession(tx, userId), now);
    });
  }

  async stop(orgId: string, userId: string, now: Date = new Date()): Promise<StopTimerResultDto> {
    return forOrg(orgId).$transaction(async (tx) => {
      const row = await this.requireSession(tx, userId);
      return this.finishSession(tx, userId, row, now);
    });
  }

  private async requireSession(tx: Tx, userId: string): Promise<TimerRow> {
    const row = (await tx.timerSession.findFirst({ where: { userId } })) as TimerRow | null;
    if (!row) throw new NotFoundException({ message: TIMER_ERRORS.NO_ACTIVE, i18nKey: TIMER_ERROR_KEYS.NO_ACTIVE });
    return row;
  }

  // Supprime la session (count-checké) PUIS crée l'unique saisie. Le projet n'est volontairement PAS
  // re-vérifié ACTIVE ici (le temps déjà écoulé n'est jamais perdu) ; une tâche supprimée entre-temps
  // est ignorée (taskId null) pour que le chrono reste toujours arrêtable.
  private async finishSession(tx: Tx, userId: string, row: TimerRow, now: Date): Promise<StopTimerResultDto> {
    const deleted = await tx.timerSession.deleteMany({ where: { id: row.id, userId } });
    if (deleted.count === 0) {
      throw new ConflictException({
        message: TIMER_ERRORS.ALREADY_STOPPED,
        i18nKey: TIMER_ERROR_KEYS.ALREADY_STOPPED,
      });
    }

    const { minutes, truncated } = elapsedToMinutes(computeElapsedSeconds(row, now));
    const taskStillExists =
      row.taskId !== null && (await tx.task.findFirst({ where: { id: row.taskId, projectId: row.projectId } }));
    const entry = await this.timetrack.createWithin(tx, userId, {
      projectId: row.projectId,
      taskId: taskStillExists ? row.taskId : null,
      date: parisToday(row.startedAt),
      durationMinutes: minutes,
      description: row.description,
      billable: row.billable,
    });
    return { entry, truncated };
  }

  private async toDto(tx: Tx, row: TimerRow, now: Date): Promise<TimerDto> {
    const project = (await tx.project.findFirst({ where: { id: row.projectId } })) as { title: string } | null;
    const task = row.taskId
      ? ((await tx.task.findFirst({ where: { id: row.taskId, projectId: row.projectId } })) as {
          title: string;
        } | null)
      : null;
    return {
      id: row.id,
      state: row.state,
      projectId: row.projectId,
      projectTitle: project?.title ?? "",
      taskId: task ? row.taskId : null,
      taskTitle: task?.title ?? null,
      billable: row.billable,
      description: row.description,
      startedAtDate: parisToday(row.startedAt),
      elapsedSeconds: computeElapsedSeconds(row, now),
      serverNow: now.toISOString(),
    };
  }
}
