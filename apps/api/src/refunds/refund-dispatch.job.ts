import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { formatLoggedError } from "@nolvi/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { RefundDispatchService } from "./refund-dispatch.service";

const LOCK_KEY = "refund-dispatch";

// Reprise des remboursements en file (D-02) : chaque minute, heure de Paris. Verrou consultatif : une seule instance
// exécute à la fois ; la réclamation par SKIP LOCKED et le bail protègent en plus chaque ligne.
@Injectable()
export class RefundDispatchJob {
  private readonly logger = new Logger(RefundDispatchJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(RefundDispatchService) private readonly dispatch: RefundDispatchService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("* * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.dispatch.dispatchDue(new Date()));
      if (outcome.ran && outcome.result > 0) {
        this.logger.log(`${outcome.result} remboursement(s) traité(s)`);
      }
    } catch (error: unknown) {
      this.logger.error(`Passage de l'envoi des remboursements en échec (${formatLoggedError(error)})`);
    }
  }
}
