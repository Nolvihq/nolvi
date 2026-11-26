import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { TransmissionDispatchService } from "./transmission-dispatch.service";

const LOCK_KEY = "einvoice-dispatch";

// Envoi des documents en file à la plateforme agréée (D-09) : chaque minute, heure de Paris. Verrou consultatif :
// une seule instance exécute à la fois ; la réclamation par SKIP LOCKED et le bail protègent en plus chaque ligne.
@Injectable()
export class TransmissionDispatchJob {
  private readonly logger = new Logger(TransmissionDispatchJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TransmissionDispatchService) private readonly dispatch: TransmissionDispatchService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("* * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.dispatch.dispatchDue(new Date()));
      if (outcome.ran && outcome.result > 0) {
        this.logger.log(`${outcome.result} transmission(s) traitée(s)`);
      }
    } catch (error: unknown) {
      const { name, code } = describeError(error);
      this.logger.error(`Passage de l'envoi des transmissions en échec (${code ? `${name} ${code}` : name})`);
    }
  }
}
