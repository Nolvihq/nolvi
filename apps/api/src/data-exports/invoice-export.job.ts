import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { ExportMaintenanceJob } from "./export-maintenance.job";
import { InvoiceExportService } from "./invoice-export.service";

const LOCK_KEY = "invoice-exports";

// Export mensuel des factures (D-21) : passage quotidien à 05:00 heure de Paris plus rattrapage au démarrage. Un
// cron « le 1er » seul raterait l'échéance d'une instance arrêtée ce jour-là (seuil de rattrapage de
// @nestjs/schedule) ; la période traitée est toujours le mois précédent, une seule fois par org (unicité en
// base), donc les passages répétés sont sans effet. Verrou consultatif : une seule instance exécute.
@Injectable()
export class InvoiceExportJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(InvoiceExportJob.name);
  private catchUp: Promise<void> = Promise.resolve();

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(InvoiceExportService) private readonly service: InvoiceExportService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
    @Inject(ExportMaintenanceJob) private readonly maintenance: ExportMaintenanceJob,
  ) {}

  // Ne bloque pas le démarrage. Le rattrapage attend la fin de la récupération des exports interrompus : celle-ci
  // passe en échec tout PENDING/RUNNING, elle tuerait les lignes que le rattrapage vient d'insérer (jamais
  // rejouées, l'unicité les protège), et le mois serait manqué sans bruit.
  onApplicationBootstrap(): void {
    this.catchUp = this.maintenance.recovered.then(() => this.run());
  }

  /** Arrêt propre : le rattrapage en cours se termine avant la fermeture des pools. */
  async onModuleDestroy(): Promise<void> {
    await this.catchUp;
  }

  // Ne lève jamais (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("0 5 * * *", { name: LOCK_KEY, timeZone: "Europe/Paris", waitForCompletion: true })
  async run(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive(LOCK_KEY, () => this.service.processDue(new Date()));
      if (outcome.ran && outcome.result > 0) this.logger.log(`${outcome.result} export(s) mensuel(s) de factures traité(s)`);
    } catch (error: unknown) {
      const { name, code } = describeError(error);
      this.logger.error(`Passage de l'export mensuel des factures en échec (${code ? `${name} ${code}` : name})`);
    }
  }
}
