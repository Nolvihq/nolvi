import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";

export interface ExportJob {
  /** Identifiant d'export : seule information de la tâche qui peut apparaître dans un journal. */
  id: string;
  run: () => Promise<void>;
}

// File en processus, une génération à la fois (T-04-53). `enqueue` rend la main sans attendre la tâche.
// Une erreur de tâche est journalisée par l'id d'export et un code, jamais avec un message pouvant contenir
// des données de l'org.
@Injectable()
export class ExportRunner implements OnModuleDestroy {
  private readonly logger = new Logger(ExportRunner.name);
  private tail: Promise<void> = Promise.resolve();

  enqueue(job: ExportJob): void {
    this.tail = this.tail.then(async () => {
      try {
        await job.run();
      } catch (error: unknown) {
        this.logger.error(`Export ${job.id} en échec (${errorCode(error)})`);
      }
    });
  }

  /** Attend la fin des tâches déjà en file (arrêt propre : le pool ne se ferme pas sous une génération). */
  async onModuleDestroy(): Promise<void> {
    await this.tail;
  }
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { code: unknown };
    if (typeof code === "string") return code;
  }
  return error instanceof Error ? error.name : "UNKNOWN";
}
