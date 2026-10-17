import { Body, Controller, Get, HttpCode, Inject, Post } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { TimerService } from "@kessel/timetrack";
import type {
  CurrentTimerResponse,
  StartTimerResultDto,
  StopTimerResultDto,
  TimerDto,
} from "@kessel/shared";
import { requireOrg } from "../shared/require-org";
import { StartTimerDto } from "./dto/start-timer.dto";

// /api/timer (TIME-02) — derrière l'AuthGuard global. orgId ET userId viennent UNIQUEMENT de la
// session (T-05-32) : jamais du corps. Aucun décorateur de rôle : le RolesGuard global bloque déjà le
// rôle viewer sur tout POST (T-05-34) ; la lecture `current` reste ouverte (renvoie {timer:null}).
@Controller("api/timer")
export class TimerController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(TimerService) private readonly timer: TimerService) {}

  // Enveloppe JSON systématique : jamais de corps vide quand il n'y a pas de chrono.
  @Get("current")
  async current(@Session() session: UserSession<typeof auth>): Promise<CurrentTimerResponse> {
    return { timer: await this.timer.current(requireOrg(session), session.user.id) };
  }

  @Post("start")
  async start(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: StartTimerDto,
  ): Promise<StartTimerResultDto> {
    return this.timer.start(requireOrg(session), session.user.id, dto);
  }

  @Post("pause")
  @HttpCode(200)
  async pause(@Session() session: UserSession<typeof auth>): Promise<TimerDto> {
    return this.timer.pause(requireOrg(session), session.user.id);
  }

  @Post("resume")
  @HttpCode(200)
  async resume(@Session() session: UserSession<typeof auth>): Promise<TimerDto> {
    return this.timer.resume(requireOrg(session), session.user.id);
  }

  @Post("stop")
  @HttpCode(200)
  async stop(@Session() session: UserSession<typeof auth>): Promise<StopTimerResultDto> {
    return this.timer.stop(requireOrg(session), session.user.id);
  }
}
