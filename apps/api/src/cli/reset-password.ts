import { randomInt } from "node:crypto";
import type { Pool } from "pg";
import type { Auth } from "@kessel/auth";
import { INSTALL_CODE_ALPHABET, isConfiguredValue } from "@kessel/shared";

// Réinitialisation de mot de passe hors email (D-03, ONB-02) : seule voie d'une instance fermée sans SMTP.
//
// Le mot de passe régénéré n'est écrit que par `deps.out` (stdout du terminal de l'opérateur) : jamais par
// le Logger de l'application ni par console (T-04-24). Le hash vient de Better Auth lui-même, donc la
// connexion le reconnaît (même algorithme). Les sessions du compte sont supprimées dans la même transaction
// que le remplacement du hash (T-04-26). Les jetons de réinitialisation en attente (table `verification`,
// valeur = id du compte) sont purgés aussi : un lien envoyé avant la commande ne doit pas rouvrir le compte.

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;

const COMMAND_NAME = "reset-password";
const GENERATED_PASSWORD_LENGTH = 16;
const PASSWORD_ALPHABET = `${INSTALL_CODE_ALPHABET}abcdefghijkmnpqrstuvwxyz`;

const USAGE = `Usage : node apps/api/dist/cli.js ${COMMAND_NAME} <email>`;
const SMTP_REFUSAL = "Le SMTP est configuré : utilisez « Mot de passe oublié » sur la page de connexion.";

export interface ResetPasswordDeps {
  auth: Auth;
  db: Pool;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

function generatePassword(): string {
  let password = "";
  for (let i = 0; i < GENERATED_PASSWORD_LENGTH; i += 1) {
    password += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return password;
}

/** Renvoie le code de sortie : 0 succès, 1 refus, 2 usage. */
export async function resetPasswordCommand(args: string[], deps: ResetPasswordDeps): Promise<number> {
  const [command, rawEmail] = args;
  const email = rawEmail?.trim().toLowerCase();
  if (command !== COMMAND_NAME || !email) {
    deps.err(USAGE);
    return EXIT_USAGE;
  }
  if (isConfiguredValue(deps.env.SMTP_HOST)) {
    deps.err(SMTP_REFUSAL);
    return EXIT_REFUSED;
  }

  const client = await deps.db.connect();
  try {
    const found = await client.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
    const userId = found.rows[0]?.id;
    if (!userId) {
      deps.err(`Aucun compte pour ${email}.`);
      return EXIT_REFUSED;
    }

    const password = generatePassword();
    const hash = await (await deps.auth.$context).password.hash(password);

    await client.query("BEGIN");
    try {
      const updated = await client.query(
        `UPDATE account SET password = $1, "updatedAt" = now() WHERE "userId" = $2 AND "providerId" = 'credential'`,
        [hash, userId],
      );
      if (updated.rowCount === 0) {
        await client.query("ROLLBACK");
        deps.err(`Le compte ${email} n'a pas de mot de passe (connexion externe).`);
        return EXIT_REFUSED;
      }
      await client.query(`DELETE FROM session WHERE "userId" = $1`, [userId]);
      await client.query(`DELETE FROM verification WHERE value = $1 OR identifier = $2`, [userId, email]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }

    deps.out(`Nouveau mot de passe pour ${email} : ${password}`);
    return EXIT_OK;
  } finally {
    client.release();
  }
}
