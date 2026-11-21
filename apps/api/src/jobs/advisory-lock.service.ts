import { Injectable, Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import pg from "pg";

// advisory-lock.service.ts — exclusion mutuelle entre instances via un verrou advisory Postgres.
//
// Piège du pool : un verrou advisory de SESSION pris sur une connexion du pool peut être
// "unlock" depuis une autre connexion (sans effet) et rester orphelin. On utilise donc une
// connexion DÉDIÉE par exécution : lock, fn, unlock et fermeture sur le même client.
// La clé est liée en paramètre (hashtext($1)), jamais concaténée dans le SQL.

export type ExclusiveResult<T> = { ran: true; result: T } | { ran: false };

@Injectable()
export class AdvisoryLockService {
  private readonly logger = new Logger(AdvisoryLockService.name);

  /** Exécute `fn` seulement si le verrou `key` est obtenu ; sinon retourne `{ ran: false }` sans attendre. */
  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<ExclusiveResult<T>> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    // Sans écouteur, une coupure de la connexion dédiée (redémarrage de Postgres) planterait le processus.
    client.on("error", (error: unknown) => {
      const { name, code } = describeError(error);
      this.logger.error(`Connexion dédiée du verrou advisory en erreur (${code ? `${name} ${code}` : name})`);
    });
    try {
      await client.connect();
      const { rows } = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
        [key],
      );
      if (!rows[0]?.locked) {
        return { ran: false };
      }
      try {
        return { ran: true, result: await fn() };
      } finally {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
        } catch (error: unknown) {
          this.logger.error(
            `Échec de libération du verrou advisory "${key}" : ${error instanceof Error ? error.message : "erreur inconnue"}`,
          );
        }
      }
    } finally {
      await client.end();
    }
  }
}
