import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { UserSession } from "@thallesp/nestjs-better-auth";
import { APIError } from "better-auth/api";
import pg from "pg";
import { armInstallCode, auth } from "@kessel/auth";
import { StorageService } from "@kessel/proposals";
import { ACCOUNT_ERROR_CODE, type DeleteOrgInput } from "@kessel/shared";
import { formatError, isStaleExport, OrgExportService, type ExportTiming } from "../data-exports/org-export.service";
import { InstanceConfigService } from "../instance/instance-config.service";
import { MAILER, type MailerPort } from "../mail/mailer.port";
import { renderMembershipRemovedEmail } from "../mail/templates/membership-templates";
import { requireOrg } from "../shared/require-org";

const INVALID_PASSWORD_BETTER_AUTH_CODE = "INVALID_PASSWORD";
const HTTP_UNAUTHORIZED = 401;
// Limite d'une requête de suppression groupée du stockage objet (S3 DeleteObjects).
const REMOVE_BATCH_SIZE = 1000;

type StorageBucket = "signed" | "portal";

interface OrgIdentity {
  orgId: string;
  userId: string;
  orgName: string;
}

// Collecté avant la suppression (les lignes qui portent ces valeurs disparaissent avec l'org).
interface Collected {
  memberEmails: string[];
  signedKeys: string[];
  portalKeys: string[];
}

// Suppression immédiate de l'organisation et du compte de son owner (RGPD-02, D-16, D-17).
// Tout se joue dans UNE transaction sur une connexion `pg` dédiée (jamais le pool partagé) : une erreur annule
// tout. L'ordre compte : les lignes d'InvoiceLine de l'org partent AVANT l'org (reprises d'acompte, FK Restrict
// vers Invoice et Payment, quel que soit l'ordre des lignes). Après le COMMIT : purge du stockage, emails aux
// membres, réarmement du code d'installation ; aucune de ces étapes n'annule la suppression.
@Injectable()
export class OrgDeletionService {
  private readonly logger = new Logger(OrgDeletionService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(OrgExportService) private readonly exports: OrgExportService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(InstanceConfigService) private readonly instance: InstanceConfigService,
    @Inject(MAILER) private readonly mailer: MailerPort,
  ) {}

  async deleteOrg(session: UserSession<typeof auth>, input: DeleteOrgInput, headers: Headers): Promise<void> {
    const orgId = requireOrg(session);
    const userId = session.user.id;
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    let identity: OrgIdentity;
    let collected: Collected;
    try {
      const org = await client.query<{ name: string }>(`SELECT "name" FROM "organization" WHERE "id" = $1`, [orgId]);
      if (org.rows.length === 0) throw orgNotFound();
      identity = { orgId, userId, orgName: org.rows[0].name };
      await assertSoleOwner(client, orgId, userId);
      if (input.keepInvoices !== true) throw keepInvoicesRequired();
      if (input.orgName !== identity.orgName) throw orgNameMismatch();
      await assertPassword(input.password, headers);
      if (!(await this.exports.isDeletionExportReady(orgId))) throw exportNotDownloaded();
      collected = await deleteInTransaction(client, identity, this.exports.timing);
    } finally {
      await client.end();
    }
    await this.purgeStorage(identity.orgId, collected);
    this.notifyMembers(identity.orgName, collected.memberEmails);
    await this.rearmInstallCodeIfEmpty();
  }

  // Trois préfixes de l'org plus les clés signées collectées. Un échec par lot est compté, jamais une clé journalisée.
  private async purgeStorage(orgId: string, collected: Collected): Promise<void> {
    const targets: { bucket: StorageBucket; prefixes: string[]; keys: string[] }[] = [
      { bucket: "signed", prefixes: [`invoices/${orgId}/`, `exports/${orgId}/`], keys: collected.signedKeys },
      { bucket: "portal", prefixes: [`portal/${orgId}/`], keys: collected.portalKeys },
    ];
    let removed = 0;
    let failed = 0;
    let unlisted = 0;
    for (const target of targets) {
      const keys = new Set(target.keys);
      for (const prefix of target.prefixes) {
        try {
          for (const key of await this.storage.listObjectKeys(target.bucket, prefix)) keys.add(key);
        } catch {
          unlisted += 1;
        }
      }
      const all = [...keys];
      for (let start = 0; start < all.length; start += REMOVE_BATCH_SIZE) {
        const batch = all.slice(start, start + REMOVE_BATCH_SIZE);
        try {
          await this.storage.removeObjectKeys(target.bucket, batch);
          removed += batch.length;
        } catch {
          failed += batch.length;
        }
      }
    }
    if (failed > 0 || unlisted > 0) {
      this.logger.error(
        `Suppression d'organisation : ${failed} objet(s) non purgé(s), ${unlisted} préfixe(s) non listé(s), ${removed} objet(s) purgé(s)`,
      );
    } else {
      this.logger.log(`Suppression d'organisation : ${removed} objet(s) purgé(s)`);
    }
  }

  // Les membres perdent l'accès (D-18) : un email, avec SMTP seulement. Non bloquant et ne lève jamais : un SMTP
  // lent ne retarde pas la réponse, un échec est journalisé par code (jamais l'adresse).
  private notifyMembers(orgName: string, recipients: string[]): void {
    if (recipients.length === 0 || !this.instance.get().smtpConfigured) return;
    const mail = renderMembershipRemovedEmail({ orgName });
    for (const to of recipients) {
      this.mailer
        .send({ to, subject: mail.subject, text: mail.text, html: mail.html, meta: { kind: "membership-removed" } })
        .catch((error: unknown) => {
          this.logger.error(`Email d'accès supprimé non envoyé (${formatError(error)})`);
        });
    }
  }

  // Instance fermée sans plus aucun compte : le code d'installation est réarmé tout de suite (D-02, T-04-76), sans
  // attendre le prochain démarrage. Ne lève jamais : la suppression est déjà validée.
  private async rearmInstallCodeIfEmpty(): Promise<void> {
    try {
      if (this.instance.get().signupMode !== "closed") return;
      if ((await this.instance.countUsers()) > 0) return;
      // Même sortie que InstallCodeBootstrap : la ligne est destinée à l'opérateur, hors journal applicatif.
      armInstallCode((line) => console.log(line));
    } catch (error: unknown) {
      this.logger.error(`Réarmement du code d'installation en échec (${formatError(error)})`);
    }
  }
}

async function deleteInTransaction(client: pg.Client, { orgId, userId }: OrgIdentity, timing: ExportTiming): Promise<Collected> {
  try {
    await client.query("BEGIN");
    // Le verrou sérialise avec toute insertion d'OrgExport de l'org (la clé étrangère prend un verrou partagé sur
    // la ligne) : un export demandé avant nous est vu ci-dessous, un export demandé après échoue sur la clé étrangère.
    const locked = await client.query(`SELECT "id" FROM "organization" WHERE "id" = $1 FOR UPDATE`, [orgId]);
    if (locked.rows.length === 0) throw orgNotFound();
    await assertSoleOwner(client, orgId, userId);
    await assertNoActiveExport(client, orgId, timing);
    const collected = await collectBeforeDeletion(client, orgId, userId);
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
    // Lignes sans clé étrangère vers le compte, dans les autres orgs où l'owner était membre : profil (capacité,
    // coût interne) et chrono en cours partent avec lui. Les saisies de temps (TimeEntry) restent : rétention liée
    // à la facturation de l'org qui les a facturées.
    await client.query(`DELETE FROM "MemberProfile" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "TimerSession" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "LegalAcceptance" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "verification" WHERE "value" = $1`, [userId]);
    await client.query(`DELETE FROM "user" WHERE "id" = $1`, [userId]);
    await client.query("COMMIT");
    return collected;
  } catch (error: unknown) {
    await rollback(client);
    throw error;
  }
}

// Plusieurs owners : la suppression retirerait l'org à un co-owner (409). Owner d'une autre org : la suppression du
// compte emporterait cette autre org (409). Cas atteignables hors interface seulement. Relu sous le verrou de l'org.
async function assertSoleOwner(client: pg.Client, orgId: string, userId: string): Promise<void> {
  const others = await client.query(
    `SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "role" = 'owner' AND "userId" <> $2 LIMIT 1`,
    [orgId, userId],
  );
  if (others.rows.length > 0) {
    throw new ConflictException({
      code: ACCOUNT_ERROR_CODE.ORG_HAS_OTHER_OWNERS,
      message: "Cette organisation a un autre propriétaire.",
    });
  }
  const owned = await client.query(
    `SELECT 1 FROM "member" WHERE "userId" = $1 AND "role" = 'owner' AND "organizationId" <> $2 LIMIT 1`,
    [userId, orgId],
  );
  if (owned.rows.length > 0) {
    throw new ConflictException({
      code: ACCOUNT_ERROR_CODE.USER_OWNS_OTHER_ORG,
      message: "Ce compte est aussi propriétaire d'une autre organisation.",
    });
  }
}

// Un export (RGPD ou mensuel des factures) en cours de génération bloque la suppression (409). Un actif plus vieux
// que `staleAfterMs` (génération, grâce, email, marge) est mort (même seuil que la demande d'export) : il ne bloque
// pas, la suppression l'emporte. Âge lu en secondes d'époque (`extract(epoch ...)` sur un `timestamp` sans fuseau
// écrit en UTC par Prisma), donc indépendant du fuseau de la session.
async function assertNoActiveExport(client: pg.Client, orgId: string, timing: ExportTiming): Promise<void> {
  const active = await client.query<{ referenceMs: string }>(
    `SELECT extract(epoch FROM COALESCE("startedAt", "createdAt")) * 1000 AS "referenceMs"
     FROM "OrgExport" WHERE "orgId" = $1 AND "status" IN ('PENDING', 'RUNNING')`,
    [orgId],
  );
  const now = Date.now();
  if (active.rows.some((row) => !isStaleExport(Number(row.referenceMs), now, timing))) {
    throw new ConflictException({
      code: ACCOUNT_ERROR_CODE.EXPORT_IN_PROGRESS,
      message: "Un export est en cours : attendez sa fin.",
    });
  }
}

// Emails des autres membres et clés d'objet que seules les lignes de l'org portent (PDF signés des propositions,
// fichiers de portail). Lu sous le verrou de l'org, avant que les lignes disparaissent.
async function collectBeforeDeletion(client: pg.Client, orgId: string, userId: string): Promise<Collected> {
  const members = await client.query<{ email: string }>(
    `SELECT u."email" AS "email" FROM "member" m JOIN "user" u ON u."id" = m."userId"
     WHERE m."organizationId" = $1 AND m."userId" <> $2`,
    [orgId, userId],
  );
  const signed = await client.query<{ key: string }>(
    `SELECT s."signedPdfKey" AS "key" FROM "Signature" s JOIN "Proposal" p ON p."id" = s."proposalId" WHERE p."orgId" = $1`,
    [orgId],
  );
  const portal = await client.query<{ key: string }>(
    `SELECT "objectKey" AS "key" FROM "PortalFile" WHERE "orgId" = $1`,
    [orgId],
  );
  return {
    memberEmails: members.rows.map((row) => row.email),
    signedKeys: signed.rows.map((row) => row.key),
    portalKeys: portal.rows.map((row) => row.key),
  };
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
