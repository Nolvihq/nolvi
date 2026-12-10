import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { UserSession } from "@thallesp/nestjs-better-auth";
import { APIError } from "better-auth/api";
import pg from "pg";
import { armInstallCode, auth, formatLoggedError } from "@nolvi/auth";
import { basePrisma } from "@nolvi/db";
import { StorageService } from "@nolvi/proposals";
import { ACCOUNT_ERROR_CODE, SSO_DOMAIN_VERIFICATION_PREFIX, type DeleteOrgInput } from "@nolvi/shared";
import {
  deletionExportReady,
  HISTORY_LIMIT,
  isStaleExport,
  OrgExportService,
  type ExportTiming,
} from "../data-exports/org-export.service";
import { InstanceConfigService } from "../instance/instance-config.service";
import { MAILER, type MailerPort } from "../mail/mailer.port";
import { resolveMailLocale, type MailLocale } from "../mail/templates/mail-helpers";
import { renderMembershipRemovedEmail } from "../mail/templates/membership-templates";
import { requireOrg } from "../shared/require-org";

const INVALID_PASSWORD_BETTER_AUTH_CODE = "INVALID_PASSWORD";
const HTTP_UNAUTHORIZED = 401;
// Codes Postgres : verrou non obtenu dans lock_timeout, instruction annulée par statement_timeout.
const PG_LOCK_NOT_AVAILABLE = "55P03";
const PG_QUERY_CANCELED = "57014";
// Bornes de la transaction de suppression. Le verrou de l'org n'attend qu'une insertion d'export ou une autre
// suppression : court. `DELETE FROM "organization"` emporte toute l'org en cascade dans une seule instruction :
// généreux (5 min), la base ne reste qu'un filet contre une instruction qui ne finit jamais.
const DELETION_LOCK_TIMEOUT_MS = 10_000;
const DELETION_STATEMENT_TIMEOUT_MS = 5 * 60_000;
// Limite d'une requête de suppression groupée du stockage objet (S3 DeleteObjects).
const REMOVE_BATCH_SIZE = 1000;

type StorageBucket = "signed" | "portal";

// Exécute une requête paramétrée : la connexion dédiée de la transaction ou le pool partagé (contrôles préalables).
interface Queryable {
  query<Row extends object>(text: string, values: unknown[]): Promise<{ rows: Row[] }>;
}

// Contrôles préalables sur le pool partagé : aucune connexion dédiée n'est tenue pendant la vérification du mot de passe.
const sharedPool: Queryable = {
  async query<Row extends object>(text: string, values: unknown[]) {
    return { rows: (await basePrisma.$queryRawUnsafe(text, ...values)) as Row[] };
  },
};

const onClient = (client: pg.Client): Queryable => ({
  query: <Row extends object>(text: string, values: unknown[]) => client.query<Row & pg.QueryResultRow>(text, values),
});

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
  // Modifiable pour les tests seulement : jamais écrit hors des specs.
  readonly timeouts = { lockMs: DELETION_LOCK_TIMEOUT_MS, statementMs: DELETION_STATEMENT_TIMEOUT_MS };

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
    const org = await sharedPool.query<{ name: string; defaultLocale: string }>(
      `SELECT "name", "defaultLocale" FROM "organization" WHERE "id" = $1`,
      [orgId],
    );
    if (org.rows.length === 0) throw orgNotFound();
    const identity: OrgIdentity = { orgId, userId, orgName: org.rows[0].name };
    await assertSoleOwner(sharedPool, orgId, userId);
    if (input.keepInvoices !== true) throw keepInvoicesRequired();
    if (input.orgName !== identity.orgName) throw orgNameMismatch();
    await assertPassword(input.password, headers);
    if (!(await this.exports.isDeletionExportReady(orgId))) throw exportNotDownloaded();
    const collected = await this.deleteInTransaction(identity);
    await this.purgeStorage(identity.orgId, collected);
    this.notifyMembers(identity.orgName, collected.memberEmails, resolveMailLocale(org.rows[0].defaultLocale));
    await this.rearmInstallCodeIfEmpty();
  }

  // Connexion dédiée ouverte seulement ici, une fois mot de passe et export prêt vérifiés (une requête refusée ne
  // tient aucune connexion). Délais posés en `SET LOCAL` (valeurs numériques, jamais en paramètre) : un verrou ou
  // une instruction qui traîne répond 503 sans toucher aux données (ROLLBACK), journalisé par code Postgres.
  private async deleteInTransaction(identity: OrgIdentity): Promise<Collected> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    // Sans écouteur, une coupure de la connexion dédiée (redémarrage de Postgres) planterait le processus.
    client.on("error", (error: unknown) => {
      this.logger.error(`Connexion dédiée de la suppression d'organisation en erreur (${formatLoggedError(error)})`);
    });
    try {
      await client.connect();
      return await runDeletion(client, identity, this.exports.timing, this.timeouts);
    } catch (error: unknown) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === PG_LOCK_NOT_AVAILABLE || code === PG_QUERY_CANCELED) {
        this.logger.error(`Suppression d'organisation interrompue par un délai Postgres (${String(code)})`);
        throw new ServiceUnavailableException({
          message: "La suppression n'a pas pu aboutir à temps : réessayez dans un instant.",
          i18nKey: "api.org_deletion.timeout",
        });
      }
      throw error;
    } finally {
      await client.end();
    }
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
  private notifyMembers(orgName: string, recipients: string[], locale: MailLocale): void {
    if (recipients.length === 0 || !this.instance.get().smtpConfigured) return;
    const mail = renderMembershipRemovedEmail({ orgName }, locale);
    for (const to of recipients) {
      this.mailer
        .send({ to, subject: mail.subject, text: mail.text, html: mail.html, meta: { kind: "membership-removed" } })
        .catch((error: unknown) => {
          this.logger.error(`Email d'accès supprimé non envoyé (${formatLoggedError(error)})`);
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
      this.logger.error(`Réarmement du code d'installation en échec (${formatLoggedError(error)})`);
    }
  }
}

async function runDeletion(
  client: pg.Client,
  { orgId, userId }: OrgIdentity,
  timing: ExportTiming,
  timeouts: { lockMs: number; statementMs: number },
): Promise<Collected> {
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL lock_timeout = ${Math.trunc(timeouts.lockMs)}`);
    await client.query(`SET LOCAL statement_timeout = ${Math.trunc(timeouts.statementMs)}`);
    // Le verrou sérialise avec toute insertion d'OrgExport de l'org (la clé étrangère prend un verrou partagé sur
    // la ligne) : un export demandé avant nous est vu ci-dessous, un export demandé après échoue sur la clé étrangère.
    const locked = await client.query(`SELECT "id" FROM "organization" WHERE "id" = $1 FOR UPDATE`, [orgId]);
    if (locked.rows.length === 0) throw orgNotFound();
    await assertSoleOwner(onClient(client), orgId, userId);
    await assertNoActiveExport(client, orgId, timing);
    // L'export prêt est relu sous le verrou : celui du contrôle préalable a pu cesser de l'être pendant l'attente
    // (expiré, remplacé). Une suppression irréversible ne s'appuie pas sur un état lu avant le verrou.
    if (!(await readDeletionExportReady(client, orgId))) throw exportNotDownloaded();
    const collected = await collectBeforeDeletion(client, orgId, userId);
    await client.query(
      `DELETE FROM "InvoiceLine" WHERE "invoiceId" IN (SELECT "id" FROM "Invoice" WHERE "orgId" = $1)`,
      [orgId],
    );
    // Membres de l'org sans autre adhésion (créés à la volée par le SSO) : l'org supprimée était leur seule porte, leurs
    // sessions ne mènent plus nulle part et sont fermées ici, dans la même transaction (WR-02, avant la cascade de `member`).
    await client.query(
      `DELETE FROM "session" WHERE "userId" IN (
         SELECT m."userId" FROM "member" m
         WHERE m."organizationId" = $1
           AND NOT EXISTS (SELECT 1 FROM "member" o WHERE o."userId" = m."userId" AND o."organizationId" <> $1)
       )`,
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
    // Jetons OAuth des assistants : les tables oauth* portent l'org en `referenceId` sans clé étrangère, y compris pour
    // les comptes des autres membres qui, eux, restent. McpConnection et McpAudit partent par cascade de l'org.
    await purgeOAuth(client, "referenceId", orgId);
    await purgeSso(client, orgId);
    await client.query(`DELETE FROM "organization" WHERE "id" = $1`, [orgId]);
    // Lignes sans clé étrangère vers le compte, dans les autres orgs où l'owner était membre : profil (capacité,
    // coût interne) et chrono en cours partent avec lui. Les saisies de temps (TimeEntry) restent : rétention liée
    // à la facturation de l'org qui les a facturées.
    await client.query(`DELETE FROM "MemberProfile" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "TimerSession" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "LegalAcceptance" WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "verification" WHERE "value" = $1`, [userId]);
    // Connexions d'assistants du compte dans d'autres orgs (userId sans clé étrangère) et ses jetons OAuth.
    await client.query(`DELETE FROM "McpConnection" WHERE "userId" = $1`, [userId]);
    await purgeOAuth(client, "userId", userId);
    // Journal d'audit MCP des autres orgs : les lignes restent pour l'organisation (outil, résultat, date), mais le
    // compte supprimé n'y est plus nommé (RGPD-02, 05 IN-08). La colonne n'a pas de clé étrangère vers le compte.
    await client.query(`UPDATE "McpAudit" SET "userId" = NULL WHERE "userId" = $1`, [userId]);
    await client.query(`DELETE FROM "user" WHERE "id" = $1`, [userId]);
    await client.query("COMMIT");
    return collected;
  } catch (error: unknown) {
    await rollback(client);
    throw error;
  }
}

// oauthConsent, oauthRefreshToken et oauthAccessToken (les jetons d'accès d'abord : ils référencent les refresh tokens), par org
// (referenceId) ou par compte (userId). Colonne fixée par le code appelant : jamais une valeur de requête.
async function purgeOAuth(client: pg.Client, column: "referenceId" | "userId", value: string): Promise<void> {
  for (const table of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) {
    await client.query(`DELETE FROM "${table}" WHERE "${column}" = $1`, [value]);
  }
}

// Fournisseur SSO de l'org et lignes `account` des utilisateurs liés à ce fournisseur (le compte par mot de passe de
// chaque membre reste). `ssoProvider.organizationId` n'a pas de clé étrangère : sans cette purge la ligne resterait pour
// toujours, et `ssoProvider.userId` référence l'owner, supprimé plus bas dans la même transaction. L'appel de suppression
// du plugin n'est pas utilisé : toute la suppression est une seule transaction SQL. Les comptes d'abord : ils sont
// retrouvés par le `providerId` du fournisseur, qui disparaît ensuite.
async function purgeSso(client: pg.Client, orgId: string): Promise<void> {
  // IN-04 : jeton de preuve DNS du fournisseur (ligne `verification` du plugin), lu par l'identifiant du fournisseur
  // avant que la ligne `ssoProvider` disparaisse. Même identifiant que le plugin (`ssoDomainVerificationIdentifier`).
  await client.query(
    `DELETE FROM "verification" WHERE "identifier" IN (SELECT $2::text || '-' || "providerId" FROM "ssoProvider" WHERE "organizationId" = $1)`,
    [orgId, `_${SSO_DOMAIN_VERIFICATION_PREFIX}`],
  );
  await client.query(
    `DELETE FROM "account" WHERE "providerId" IN (SELECT "providerId" FROM "ssoProvider" WHERE "organizationId" = $1)`,
    [orgId],
  );
  await client.query(`DELETE FROM "ssoProvider" WHERE "organizationId" = $1`, [orgId]);
}

// Plusieurs owners : la suppression retirerait l'org à un co-owner (409). Owner d'une autre org : la suppression du
// compte emporterait cette autre org (409). Cas atteignables hors interface seulement. Relu sous le verrou de l'org.
async function assertSoleOwner(client: Queryable, orgId: string, userId: string): Promise<void> {
  const others = await client.query(
    `SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "role" = 'owner' AND "userId" <> $2 LIMIT 1`,
    [orgId, userId],
  );
  if (others.rows.length > 0) {
    throw new ConflictException({
      code: ACCOUNT_ERROR_CODE.ORG_HAS_OTHER_OWNERS,
      message: "Cette organisation a un autre propriétaire.",
      i18nKey: "api.org_deletion.other_owner",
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
      i18nKey: "api.org_deletion.owns_other_org",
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
      i18nKey: "api.org_deletion.export_in_progress",
    });
  }
}

// Même règle que la liste et le contrôle préalable (`deletionExportReady`, une seule définition) sur les mêmes
// lignes (les HISTORY_LIMIT derniers exports RGPD). Dates lues en millisecondes d'époque (`extract(epoch ...)` sur
// des colonnes `timestamp` sans fuseau écrites en UTC par Prisma) : indépendantes du fuseau de la session, que
// le pilote `pg` interpréterait en heure locale.
async function readDeletionExportReady(client: pg.Client, orgId: string): Promise<boolean> {
  const { rows } = await client.query<{
    status: string;
    expiresMs: string | null;
    downloadedMs: string | null;
    createdMs: string;
  }>(
    `SELECT "status"::text AS "status",
            extract(epoch FROM "expiresAt") * 1000 AS "expiresMs",
            extract(epoch FROM "downloadedAt") * 1000 AS "downloadedMs",
            extract(epoch FROM "createdAt") * 1000 AS "createdMs"
     FROM "OrgExport" WHERE "orgId" = $1 AND "kind" = 'RGPD'
     ORDER BY "createdAt" DESC, "id" DESC LIMIT $2`,
    [orgId, HISTORY_LIMIT],
  );
  const toDate = (ms: string | null): Date | null => (ms === null ? null : new Date(Number(ms)));
  return deletionExportReady(
    rows.map((row) => ({
      status: row.status as "DONE",
      expiresAt: toDate(row.expiresMs),
      downloadedAt: toDate(row.downloadedMs),
      createdAt: new Date(Number(row.createdMs)),
    })),
    new Date(),
  );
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
        throw new ForbiddenException({
          code: ACCOUNT_ERROR_CODE.INVALID_PASSWORD,
          message: "Mot de passe incorrect.",
          i18nKey: "api.org_deletion.invalid_password",
        });
      }
      if (Number(error.statusCode) === HTTP_UNAUTHORIZED) throw new UnauthorizedException();
    }
    throw error;
  }
}

function orgNotFound(): NotFoundException {
  return new NotFoundException({ message: "Organisation introuvable.", i18nKey: "api.org_deletion.org_not_found" });
}

function keepInvoicesRequired(): BadRequestException {
  return new BadRequestException({
    code: ACCOUNT_ERROR_CODE.KEEP_INVOICES_REQUIRED,
    message: "Confirmez que vous avez conservé vos factures.",
    i18nKey: "api.org_deletion.keep_invoices_required",
  });
}

function orgNameMismatch(): BadRequestException {
  return new BadRequestException({
    code: ACCOUNT_ERROR_CODE.ORG_NAME_MISMATCH,
    message: "Le nom saisi ne correspond pas au nom de l'organisation.",
    i18nKey: "api.org_deletion.org_name_mismatch",
  });
}

function exportNotDownloaded(): ConflictException {
  return new ConflictException({
    code: ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED,
    message: "Téléchargez d'abord un export complet récent de vos données.",
    i18nKey: "api.org_deletion.export_not_downloaded",
  });
}
