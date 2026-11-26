import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { CollectionDispatchService } from "./collection-dispatch.service";

const LOCK_KEY = "einvoice-collection";

// Envoi des notices d'encaissement (212) en file à la plateforme agréée (D-01) : chaque minute, heure de Paris. Verrou
// consultatif : une seule instance exécute à la fois ; la réclamation par SKIP LOCKED et le bail protègent en plus
// chaque ligne.
@Injectable()
export class CollectionDispatchJob {
  private readonly logger = new Logger(CollectionDispatchJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(CollectionDispatchService) private readonly dispatch: CollectionDispatchService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("* * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.dispatch.dispatchDue(new Date()));
      if (outcome.ran && outcome.result > 0) {
        this.logger.log(`${outcome.result} notice(s) d'encaissement traitée(s)`);
      }
    } catch (error: unknown) {
      const { name, code } = describeError(error);
      this.logger.error(`Passage de l'envoi des notices d'encaissement en échec (${code ? `${name} ${code}` : name})`);
    }
  }
}
