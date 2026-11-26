import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { TransmissionPollService } from "./transmission-poll.service";

const LOCK_KEY = "einvoice-poll";

// Relevé des événements de la plateforme agréée (D-09, pas de webhook chez la PA) : toutes les 2 minutes, heure de Paris.
// Verrou consultatif : une seule instance relève à la fois (le curseur est de toute façon écrit par comparaison-échange).
@Injectable()
export class TransmissionPollJob {
  private readonly logger = new Logger(TransmissionPollJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TransmissionPollService) private readonly poll: TransmissionPollService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("*/2 * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.poll.pollAll(new Date()));
      if (outcome.ran && outcome.result > 0) {
        this.logger.log(`${outcome.result} événement(s) de la PA appliqué(s)`);
      }
    } catch (error: unknown) {
      const { name, code } = describeError(error);
      this.logger.error(`Passage du relevé des événements de la PA en échec (${code ? `${name} ${code}` : name})`);
    }
  }
}
