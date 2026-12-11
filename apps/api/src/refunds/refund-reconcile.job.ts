import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { formatLoggedError } from "@nolvi/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { RefundReconcileService } from "./refund-reconcile.service";

const LOCK_KEY = "refund-reconcile";

// Relevé des remboursements en cours et des échecs tardifs (D-15, C1) : toutes les 10 minutes, heure de Paris. Verrou
// consultatif : une seule instance exécute. Les passages répétés sont sans effet (écritures gardées par le statut lu).
@Injectable()
export class RefundReconcileJob {
  private readonly logger = new Logger(RefundReconcileJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(RefundReconcileService) private readonly reconcile: RefundReconcileService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("*/10 * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.reconcile.reconcile(new Date()));
      if (outcome.ran && outcome.result > 0) {
        this.logger.log(`${outcome.result} remboursement(s) relevé(s)`);
      }
    } catch (error: unknown) {
      this.logger.error(`Passage du relevé des remboursements en échec (${formatLoggedError(error)})`);
    }
  }
}
