import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { CollectionNoticeService } from "./collection-notice.service";
import { TransmissionOutboxService } from "./transmission-outbox.service";

const LOCK_KEY = "einvoice-reconcile";

// Rattrapage des transmissions manquantes (D-07) puis des notices d'encaissement (212) manquantes (07-09, D-01) :
// filet de sécurité des crochets, toutes les 10 minutes heure de Paris. Verrou consultatif : une seule instance
// exécute. Les passages répétés sont sans effet (unique invoiceId), donc aucun rattrapage au démarrage n'est nécessaire.
@Injectable()
export class TransmissionReconcileJob {
  private readonly logger = new Logger(TransmissionReconcileJob.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(TransmissionOutboxService) private readonly outbox: TransmissionOutboxService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
    @Inject(CollectionNoticeService) private readonly collection: CollectionNoticeService,
  ) {}

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("*/10 * * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, async () => {
        const now = new Date();
        // Transmissions d'abord : le rattrapage des notices lit celles qui viennent d'être créées.
        const transmissions = await this.outbox.reconcile(now);
        const notices = await this.collection.reconcile(now);
        return { transmissions, notices };
      });
      if (outcome.ran && (outcome.result.transmissions > 0 || outcome.result.notices > 0)) {
        this.logger.log(
          `${outcome.result.transmissions} transmission(s) et ${outcome.result.notices} notice(s) d'encaissement rattrapée(s)`,
        );
      }
    } catch (error: unknown) {
      const { name, code } = describeError(error);
      this.logger.error(`Passage du rattrapage des transmissions en échec (${code ? `${name} ${code}` : name})`);
    }
  }
}
