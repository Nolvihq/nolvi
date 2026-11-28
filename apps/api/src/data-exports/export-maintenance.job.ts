import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { basePrisma } from "@kessel/db";
import { StorageService } from "@kessel/proposals";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";
import { ExportRunner } from "./export-runner";
import { EXPORT_STALE_AFTER_MS, STALE_EXPORT_ERROR_CODE, staleExportWhere } from "./org-export.service";

// Entretien des exports : récupération des orphelins (au démarrage et chaque nuit) et nettoyage quotidien des
// archives expirées. La récupération ne touche que les lignes PÉRIMÉES (EXPORT_STALE_AFTER_MS, seuil partagé avec
// les demandes, les relances et la suppression d'org) : un déploiement avec chevauchement, ou une seconde instance
// sur la même base, ne tue pas l'export vivant du pair. Conséquence : un orphelin laissé par un arrêt brutal reste
// PENDING/RUNNING jusqu'à sa péremption, puis la prochaine lecture de la liste (OrgExportService.list) ou le passage
// quotidien le clôt. Aucune récupération « tout ce qui n'est pas dans la file » au démarrage, pour la même raison.
@Injectable()
export class ExportMaintenanceJob implements OnApplicationBootstrap {
  private readonly logger = new Logger(ExportMaintenanceJob.name);
  private settleRecovery: () => void = () => undefined;
  /**
   * Réglée à la fin de la récupération du démarrage (réussie ou non). Le rattrapage de l'export mensuel des
   * factures l'attend : il s'appuie sur l'état des lignes après la récupération.
   */
  readonly recovered: Promise<void> = new Promise<void>((resolve) => {
    this.settleRecovery = resolve;
  });

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
    @Inject(ExportRunner) private readonly runner: ExportRunner,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const recovered = await this.recoverInterrupted();
      if (recovered > 0) this.logger.warn(`${recovered} export(s) périmé(s) passé(s) en échec au démarrage`);
    } catch (error: unknown) {
      // Un échec de récupération ne doit pas empêcher le démarrage : l'export orphelin reste périmable par une
      // nouvelle demande (OrgExportService.requestRgpd).
      this.logger.error(`Récupération des exports interrompus en échec (${formatError(error)})`);
    } finally {
      this.settleRecovery();
    }
  }

  /**
   * PENDING et RUNNING périmés (âge depuis startedAt, à défaut createdAt, borne incluse) passent FAILED INTERRUPTED (T-04-63),
   * le code et la borne de toute clôture pour péremption (liste, demande RGPD, ici : `staleExportWhere`), TIMED_OUT
   * restant réservé au délai réel de génération (04 IN-03) ;
   * les exports récents et terminés ne bougent pas, non plus qu'un PENDING encore dans la file de ce processus
   * (l'attente derrière d'autres orgs peut dépasser le seuil sans que l'export soit orphelin). La coupure est un objet Date passé par Prisma (colonnes
   * `timestamp` sans fuseau écrites en UTC), comme la relance mensuelle.
   */
  async recoverInterrupted(now: Date = new Date()): Promise<number> {
    const staleBefore = new Date(now.getTime() - EXPORT_STALE_AFTER_MS);
    const { count } = await basePrisma.orgExport.updateMany({
      where: staleExportWhere(staleBefore, this.runner.inFlightIds()),
      data: { status: "FAILED", errorCode: STALE_EXPORT_ERROR_CODE, finishedAt: now },
    });
    return count;
  }

  /**
   * Retire du stockage les archives DONE dont l'expiration est passée. La ligne reste (DONE, expirée, sans clé
   * d'objet) : l'historique et la preuve de téléchargement survivent. Ordre : objet d'abord, clé ensuite ; si le
   * retrait échoue la clé reste et le prochain passage réessaie. Retourne le nombre d'archives retirées.
   */
  async cleanupExpired(now: Date): Promise<number> {
    const candidates = await basePrisma.orgExport.findMany({
      where: { status: "DONE", objectKey: { not: null }, expiresAt: { lte: now } },
      select: { id: true, orgId: true, objectKey: true },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    });
    let cleaned = 0;
    for (const candidate of candidates) {
      const key = candidate.objectKey;
      if (key === null) continue;
      // Défense en profondeur : une archive d'export vit sous exports/{orgId}/. Toute autre clé est une ligne
      // altérée : on ne supprime pas un objet qui n'est pas une archive de cette org. Une clé qui contient « .. »
      // porte le préfixe mais sort du dossier de l'org une fois normalisée : refusée aussi.
      if (!key.startsWith(`exports/${candidate.orgId}/`) || key.includes("..")) {
        this.logger.error(`Export ${candidate.id} : clé d'objet hors du préfixe d'export, retrait refusé`);
        continue;
      }
      try {
        await this.storage.removeObjectKeys("signed", [key]);
      } catch (error: unknown) {
        this.logger.error(`Export ${candidate.id} : retrait de l'archive expirée en échec (${formatError(error)})`);
        continue;
      }
      const { count } = await basePrisma.orgExport.updateMany({
        where: { id: candidate.id, objectKey: key },
        data: { objectKey: null },
      });
      cleaned += count;
    }
    return cleaned;
  }

  // Quotidien à 04:00 heure de Paris, sous verrou consultatif : une seule instance nettoie. Récupère d'abord les
  // orphelins devenus périmés depuis le démarrage. Ne lève jamais (le planificateur journaliserait le message
  // brut) ; journal : nom et code seulement.
  @Cron("0 4 * * *", { name: "org-exports-cleanup", timeZone: "Europe/Paris", waitForCompletion: true })
  async cleanupDaily(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive("org-exports-cleanup", async () => {
        const now = new Date();
        const recovered = await this.recoverInterrupted(now);
        if (recovered > 0) this.logger.warn(`${recovered} export(s) périmé(s) passé(s) en échec`);
        return this.cleanupExpired(now);
      });
      if (outcome.ran && outcome.result > 0) this.logger.log(`${outcome.result} archive(s) d'export expirée(s) retirée(s)`);
    } catch (error: unknown) {
      this.logger.error(`Nettoyage des exports expirés en échec (${formatError(error)})`);
    }
  }
}

function formatError(error: unknown): string {
  const { name, code } = describeError(error);
  return code ? `${name} ${code}` : name;
}
