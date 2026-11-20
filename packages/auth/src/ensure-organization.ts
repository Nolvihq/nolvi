import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

// Création idempotente de l'organisation d'un compte : org, adhésion owner, org active de ses sessions et,
// à l'inscription, acceptation datée des textes (RGPD-03, T-04-21). Appelée par le hook après création du
// user et, en réparation, à la connexion d'un compte resté sans adhésion (T-04-23).
//
// Les colonnes onboardingCompletedAt et aiEnabled ne sont pas insérées : les défauts de colonne font foi (D-25).

export interface AcceptVersions {
  terms: string;
  privacy: string;
}

export interface EnsureOrganizationInput {
  userId: string;
  name: string;
  acceptVersions: AcceptVersions | null;
}

const SLUG_ID_PREFIX_LENGTH = 12;

export async function ensureUserOrganization(pool: Pool, input: EnsureOrganizationInput): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Deux appels simultanés pour un même user (réparation + hook) ne doivent créer qu'une org.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [input.userId]);

    const existing = await client.query<{ organizationId: string }>(
      `SELECT "organizationId" FROM member WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1`,
      [input.userId],
    );
    let organizationId = existing.rows[0]?.organizationId;

    if (!organizationId) {
      organizationId = randomUUID();
      const slug = `org-${input.userId.slice(0, SLUG_ID_PREFIX_LENGTH).toLowerCase()}`;
      await client.query(`INSERT INTO organization (id, name, slug) VALUES ($1, $2, $3)`, [
        organizationId,
        input.name,
        slug,
      ]);
      await client.query(
        `INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, $4, now())`,
        [randomUUID(), organizationId, input.userId, "owner"],
      );
    }

    await client.query(
      `UPDATE session SET "activeOrganizationId" = $1 WHERE "userId" = $2 AND "activeOrganizationId" IS NULL`,
      [organizationId, input.userId],
    );

    if (input.acceptVersions) {
      await client.query(
        `INSERT INTO "LegalAcceptance" (id, "userId", document, version)
         VALUES ($1, $2, 'TERMS', $3), ($4, $2, 'PRIVACY', $5)
         ON CONFLICT DO NOTHING`,
        [randomUUID(), input.userId, input.acceptVersions.terms, randomUUID(), input.acceptVersions.privacy],
      );
    }

    await client.query("COMMIT");
    return organizationId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
