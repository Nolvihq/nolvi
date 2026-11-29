import type { ClientBase } from "pg";

// Reprise unique D-06 (v1.3 Phase 4) : à la bascule vers une version qui exige l'email vérifié,
// les comptes déjà présents sont marqués vérifiés, une seule fois. Le marqueur InstanceState est
// inséré dans la même transaction que l'UPDATE : une reprise ultérieure ne trouve plus de ligne à
// insérer et ne touche à rien, donc un compte créé après la bascule reste non vérifié (T-04-01).
//
// N'importe pas auth.ts : aucune lecture d'env à l'import, le client est fourni par l'appelant.
export const GRANDFATHER_MARKER = "signup-verification-grandfathered";

export async function grandfatherExistingUsers(client: ClientBase): Promise<number> {
  await client.query("BEGIN");
  try {
    // Installation neuve avant les migrations Better Auth : la table user n'existe pas, rien à reprendre.
    const table = await client.query<{ name: string | null }>(`SELECT to_regclass('"user"') AS name`);
    if (table.rows[0]?.name == null) {
      await client.query("ROLLBACK");
      return 0;
    }

    const marker = await client.query(
      `INSERT INTO "InstanceState" ("key") VALUES ($1) ON CONFLICT DO NOTHING RETURNING "key"`,
      [GRANDFATHER_MARKER],
    );
    if (marker.rowCount === 0) {
      await client.query("COMMIT");
      return 0;
    }

    const updated = await client.query(`UPDATE "user" SET "emailVerified" = true WHERE "emailVerified" = false`);
    await client.query("COMMIT");
    return updated.rowCount ?? 0;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
