import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { EXPORT_STALE_AFTER_MS } from "./export-timing";

export interface ExportJob {
  /** Identifiant d'export : seule information de la tâche qui peut apparaître dans un journal. */
  id: string;
  run: () => Promise<void>;
}

/** Rejet interne du plafond dur : distingue l'abandon d'une tâche de son propre échec. */
class JobCapExceededError extends Error {}

// File en processus, une génération à la fois (T-04-53). `enqueue` rend la main sans attendre la tâche ; la promesse
// qu'il renvoie se règle quand `execute` a fini avec elle (fin, échec ou abandon au plafond), jamais en rejet.
// Une erreur de tâche est journalisée par l'id d'export et un code, jamais avec un message pouvant contenir
// des données de l'org.
@Injectable()
export class ExportRunner implements OnModuleDestroy {
  private readonly logger = new Logger(ExportRunner.name);
  private tail: Promise<void> = Promise.resolve();
  private readonly inFlight = new Set<string>();
  // Plafond dur d'une tâche, jamais inférieur au seuil de péremption : une tâche qui ne rend jamais la main (appel
  // sans délai propre, connexion muette) ne doit pas geler la file ni garder son id dans `inFlight`, ce qui exclurait
  // ses voisins de la récupération pour toujours. Modifiable pour les tests seulement : jamais écrit hors des specs.
  readonly limits = { hardCapMs: EXPORT_STALE_AFTER_MS };

  /**
   * Met la tâche en file. La promesse rendue se règle à la fin de son exécution par le runner, plafond compris :
   * un appelant qui attend la fin de la tâche (passage mensuel) ne dépend donc pas de la tâche elle-même, qui peut
   * ne jamais rendre la main (W12-WR03).
   */
  enqueue(job: ExportJob): Promise<void> {
    this.inFlight.add(job.id);
    const done = this.tail.then(() => this.execute(job));
    this.tail = done;
    return done;
  }

  /**
   * Identifiants des exports de ce processus encore en file ou en cours. Un PENDING de cette liste attend son tour :
   * il n'est ni récupéré ni jugé périmé, quelle que soit la durée de l'attente (le seuil de péremption ne
   * s'applique qu'aux orphelins d'un processus mort). Ne voit que ce processus : une ligne en file chez une autre
   * instance reste périmable (hypothèse : une instance par client, l'export mensuel s'exécute sous verrou).
   * Une tâche abandonnée au plafond en sort : sa ligne devient périmable, comme celle d'un processus mort.
   */
  inFlightIds(): string[] {
    return [...this.inFlight];
  }

  /** Attend la fin des tâches déjà en file (arrêt propre : le pool ne se ferme pas sous une génération). */
  async onModuleDestroy(): Promise<void> {
    await this.tail;
  }

  private async execute(job: ExportJob): Promise<void> {
    const cap = capAfter(this.limits.hardCapMs);
    // Le rejet tardif d'une tâche abandonnée ne doit pas devenir un rejet non géré. Cette tâche ne touche plus
    // à `inFlight` : seule `execute` y retire l'id (une relance de la même ligne n'est donc pas affectée). Ses
    // transitions de statut restent conditionnelles : une ligne déjà close par la péremption ne repasse pas DONE.
    const running = Promise.resolve().then(job.run);
    running.catch(() => undefined);
    try {
      await Promise.race([running, cap.promise]);
    } catch (error: unknown) {
      if (error instanceof JobCapExceededError) {
        this.logger.error(`Export ${job.id} abandonné : plafond de ${this.limits.hardCapMs} ms dépassé`);
      } else {
        this.logger.error(`Export ${job.id} en échec (${errorCode(error)})`);
      }
    } finally {
      cap.clear();
      this.inFlight.delete(job.id);
    }
  }
}

// Rejette avec JobCapExceededError après `ms` ; le minuteur n'empêche pas l'arrêt du processus et s'annule.
function capAfter(ms: number): { promise: Promise<never>; clear: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new JobCapExceededError()), ms);
    timer.unref();
  });
  promise.catch(() => undefined);
  return { promise, clear: () => clearTimeout(timer) };
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { code: unknown };
    if (typeof code === "string") return code;
  }
  return error instanceof Error ? error.name : "UNKNOWN";
}
