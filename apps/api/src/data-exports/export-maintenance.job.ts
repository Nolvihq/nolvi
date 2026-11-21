import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { describeError } from "@kessel/auth";
import { basePrisma } from "@kessel/db";
import { StorageService } from "@kessel/proposals";
import { AdvisoryLockService } from "../jobs/advisory-lock.service";

const INTERRUPTED = "INTERRUPTED";

// Entretien des exports RGPD : récupération au démarrage et nettoyage quotidien des archives expirées.
// Hypothèse d'exploitation : une instance par client (une seule file ExportRunner, en processus). Au démarrage,
// aucune génération ne peut donc être légitimement en cours : tout PENDING ou RUNNING est l'orphelin d'un
// processus interrompu. Avec plusieurs instances sur la même base, un démarrage ferait échouer l'export vivant
// d'une autre instance : à revoir avant d'en autoriser plusieurs.
@Injectable()
export class ExportMaintenanceJob implements OnApplicationBootstrap {
  private readonly logger = new Logger(ExportMaintenanceJob.name);
  private settleRecovery: () => void = () => undefined;
  /**
   * Réglée à la fin de la récupération du démarrage (réussie ou non). Le rattrapage de l'export mensuel des
   * factures l'attend : la récupération passe en échec tout PENDING/RUNNING, y compris ce qu'il vient d'insérer.
   */
  readonly recovered: Promise<void> = new Promise<void>((resolve) => {
    this.settleRecovery = resolve;
  });

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(AdvisoryLockService) private readonly lock: AdvisoryLockService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const recovered = await this.recoverInterrupted();
      if (recovered > 0) this.logger.warn(`${recovered} export(s) interrompu(s) passé(s) en échec au démarrage`);
    } catch (error: unknown) {
      // Un échec de récupération ne doit pas empêcher le démarrage : l'export orphelin reste périmable par une
      // nouvelle demande (OrgExportService.requestRgpd).
      this.logger.error(`Récupération des exports interrompus en échec (${formatError(error)})`);
    } finally {
      this.settleRecovery();
    }
  }

  /** PENDING et RUNNING passent FAILED INTERRUPTED (T-04-63) ; les exports terminés ne bougent pas. */
  async recoverInterrupted(): Promise<number> {
    const { count } = await basePrisma.orgExport.updateMany({
      where: { status: { in: ["PENDING", "RUNNING"] } },
      data: { status: "FAILED", errorCode: INTERRUPTED, finishedAt: new Date() },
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
      // altérée : on ne supprime pas un objet qui n'est pas une archive de cette org.
      if (!key.startsWith(`exports/${candidate.orgId}/`)) {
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

  // Quotidien à 04:00 heure de Paris, sous verrou consultatif : une seule instance nettoie. Ne lève jamais
  // (le planificateur journaliserait le message brut) ; journal : nom et code seulement.
  @Cron("0 4 * * *", { name: "org-exports-cleanup", timeZone: "Europe/Paris", waitForCompletion: true })
  async cleanupDaily(): Promise<void> {
    try {
      const outcome = await this.lock.runExclusive("org-exports-cleanup", () => this.cleanupExpired(new Date()));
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
