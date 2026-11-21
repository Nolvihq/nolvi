import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { UserSession } from "@thallesp/nestjs-better-auth";
import { APIError } from "better-auth/api";
import pg from "pg";
import { auth } from "@kessel/auth";
import { ACCOUNT_ERROR_CODE, type DeleteOrgInput } from "@kessel/shared";
import { OrgExportService } from "../data-exports/org-export.service";
import { requireOrg } from "../shared/require-org";

const INVALID_PASSWORD_BETTER_AUTH_CODE = "INVALID_PASSWORD";
const HTTP_UNAUTHORIZED = 401;

interface OrgIdentity {
  orgId: string;
  userId: string;
  orgName: string;
}

// Suppression immédiate de l'organisation et du compte de son owner (RGPD-02, D-16, D-17).
// Tout se joue dans UNE transaction sur une connexion `pg` dédiée (jamais le pool partagé) : une erreur annule
// tout. L'ordre compte : les lignes d'InvoiceLine de l'org partent AVANT l'org (reprises d'acompte, FK Restrict
// vers Invoice et Payment, quel que soit l'ordre des lignes).
@Injectable()
export class OrgDeletionService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(OrgExportService) private readonly exports: OrgExportService) {}

  async deleteOrg(session: UserSession<typeof auth>, input: DeleteOrgInput, headers: Headers): Promise<void> {
    const orgId = requireOrg(session);
    const userId = session.user.id;
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      const org = await client.query<{ name: string }>(`SELECT "name" FROM "organization" WHERE "id" = $1`, [orgId]);
      if (org.rows.length === 0) throw orgNotFound();
      const identity: OrgIdentity = { orgId, userId, orgName: org.rows[0].name };
      if (input.keepInvoices !== true) throw keepInvoicesRequired();
      if (input.orgName !== identity.orgName) throw orgNameMismatch();
      await assertPassword(input.password, headers);
      if (!(await this.exports.isDeletionExportReady(orgId))) throw exportNotDownloaded();
      await deleteInTransaction(client, identity);
    } finally {
      await client.end();
    }
  }
}

async function deleteInTransaction(client: pg.Client, { orgId, userId }: OrgIdentity): Promise<void> {
  try {
    await client.query("BEGIN");
    const locked = await client.query(`SELECT "id" FROM "organization" WHERE "id" = $1 FOR UPDATE`, [orgId]);
    if (locked.rows.length === 0) throw orgNotFound();
    await client.query(
      `DELETE FROM "InvoiceLine" WHERE "invoiceId" IN (SELECT "id" FROM "Invoice" WHERE "orgId" = $1)`,
      [orgId],
    );
    await client.query(
      `UPDATE "session" SET "activeOrganizationId" = (
         SELECT "organizationId" FROM "member"
         WHERE "userId" = "session"."userId" AND "organizationId" <> $1
         ORDER BY "createdAt" LIMIT 1
       ) WHERE "activeOrganizationId" = $1`,
      [orgId],
    );
    await client.query(`DELETE FROM "organization" WHERE "id" = $1`, [orgId]);
    await client.query(`DELETE FROM "LegalAcceptance" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "verification" WHERE "value" = $1`, [userId]);
    await client.query(`DELETE FROM "user" WHERE "id" = $1`, [userId]);
    await client.query("COMMIT");
  } catch (error: unknown) {
    await rollback(client);
    throw error;
  }
}

// Ne masque pas l'erreur d'origine : un ROLLBACK qui échoue (connexion morte) ferme de toute façon la transaction.
async function rollback(client: pg.Client): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // connexion déjà fermée : la base annule la transaction ouverte.
  }
}

// Mot de passe ressaisi (D-17) : vérifié par Better Auth sur la session de la requête (scope serveur).
async function assertPassword(password: string, headers: Headers): Promise<void> {
  try {
    await auth.api.verifyPassword({ body: { password }, headers });
  } catch (error: unknown) {
    if (error instanceof APIError) {
      if ((error.body as { code?: string } | undefined)?.code === INVALID_PASSWORD_BETTER_AUTH_CODE) {
        throw new ForbiddenException({ code: ACCOUNT_ERROR_CODE.INVALID_PASSWORD, message: "Mot de passe incorrect." });
      }
      if (Number(error.statusCode) === HTTP_UNAUTHORIZED) throw new UnauthorizedException();
    }
    throw error;
  }
}

function orgNotFound(): NotFoundException {
  return new NotFoundException("Organisation introuvable.");
}

function keepInvoicesRequired(): BadRequestException {
  return new BadRequestException({
    code: ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED,
    message: "Confirmez que vous avez conservé vos factures.",
  });
}

function orgNameMismatch(): BadRequestException {
  return new BadRequestException({
    code: ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH,
    message: "Le nom saisi ne correspond pas au nom de l'organisation.",
  });
}

function exportNotDownloaded(): ConflictException {
  return new ConflictException({
    code: ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED,
    message: "Téléchargez d'abord un export complet récent de vos données.",
  });
}
