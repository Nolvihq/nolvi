import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { signIn, setActive, type TestApp } from "../test-helpers/time-fixtures";
import { mcpRpc } from "../test-helpers/mcp-client";
import { authorizeWithConsent, exchangeCode, mcpResource, obtainToken, pkcePair, refreshToken, registerClient } from "../test-helpers/oauth-flow";

// Mise à niveau Better Auth 1.6.18 -> 1.7.x sur une base existante (propriétaire : voir UPGRADE.md, « Better Auth 1.7 »).
//
// Les specs habituelles partent d'une base vide : elles ne prouvent pas qu'une instance déjà en service survit à la
// montée. Ici la base est d'abord mise dans l'état d'une instance 1.6.18 (migrations Prisma, puis schéma et lignes
// Better Auth), puis on déroule la séquence de migrate-entrypoint.ts (prisma migrate deploy, migrations Better Auth 1.7,
// reprise D-06), on démarre l'API et on rejoue ce qu'un utilisateur et un connecteur déjà enregistré font.
//
// Fixtures (fixtures/better-auth-1.6.18/) : générées avec better-auth 1.6.18 lui-même (sur un Postgres embarqué), pas
// écrites à la main : `schema.sql` est le DDL que cette version crée, `data.json` les lignes d'un vrai parcours
// (inscription avec mot de passe, enregistrement dynamique de « Claude », autorisation PKCE, consentement, échange du
// code). Le secret, le mot de passe et les jetons sont factices et ne servent qu'ici (le secret chiffre la clé jwks).

interface LegacyFixture {
  secret: string;
  email: string;
  password: string;
  userId: string;
  orgId: string;
  clientId: string;
  redirectUri: string;
  refreshToken: string;
  rows: Record<string, Array<Record<string, unknown>>>;
}

const FIXTURE_DIR = resolve(__dirname, "fixtures/better-auth-1.6.18");
const fixture = JSON.parse(readFileSync(resolve(FIXTURE_DIR, "data.json"), "utf8")) as LegacyFixture;
const legacySchemaSql = readFileSync(resolve(FIXTURE_DIR, "schema.sql"), "utf8");

// Ordre des clés étrangères.
const INSERT_ORDER = ["user", "account", "session", "member", "jwks", "oauthClient", "oauthConsent", "oauthRefreshToken"] as const;
const DAY_MS = 86_400_000;
const SESSION_TTL_DAYS = 7;
const REFRESH_TTL_DAYS = 30;

// Les dates d'expiration du fixture sont celles de sa génération : on les repousse pour que la spec ne vieillisse pas.
function withFreshExpiry(table: string, row: Record<string, unknown>): Record<string, unknown> {
  if (table === "session") return { ...row, expiresAt: new Date(Date.now() + SESSION_TTL_DAYS * DAY_MS).toISOString() };
  // 1.6 stocke le jeton de rafraîchissement haché (SHA-256, base64url) : on le recalcule depuis la valeur que le client détient.
  if (table === "oauthRefreshToken") {
    const token = createHash("sha256").update(fixture.refreshToken).digest("base64url");
    return { ...row, token, expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * DAY_MS).toISOString() };
  }
  return row;
}

async function insertRows(client: Client, table: string, rows: Array<Record<string, unknown>>): Promise<void> {
  const jsonColumns = new Set(
    (
      await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND data_type = 'jsonb'`,
        [table],
      )
    ).rows.map((row) => row.column_name),
  );
  for (const row of rows.map((candidate) => withFreshExpiry(table, candidate))) {
    const columns = Object.keys(row);
    const values = columns.map((column) => (row[column] !== null && jsonColumns.has(column) ? JSON.stringify(row[column]) : row[column]));
    await client.query(
      `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      values,
    );
  }
}

// État d'une instance 1.6.18 : appelé par bootTestApp après `prisma migrate deploy`, avant les migrations Better Auth 1.7.
async function seedLegacyDatabase(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(legacySchemaSql);
    // `organization` appartient à Prisma : le fixture n'en porte que l'identifiant, le reste vient des valeurs par défaut.
    await client.query(`INSERT INTO organization (id, name, slug) VALUES ($1, 'Organisation héritée', 'organisation-heritee')`, [fixture.orgId]);
    for (const table of INSERT_ORDER) await insertRows(client, table, fixture.rows[table] ?? []);
  } finally {
    await client.end();
  }
}

describe("mise à niveau Better Auth 1.6.18 vers 1.7 sur une base existante", () => {
  let app: TestApp;

  async function rows<T>(query: string, ...params: unknown[]): Promise<T[]> {
    return app.basePrisma.$queryRawUnsafe<T[]>(query, ...params);
  }

  beforeAll(async () => {
    // Le secret du fixture chiffre la clé jwks : une autre valeur rendrait la clé illisible (comme une rotation du secret).
    app = await bootTestApp({ env: { BETTER_AUTH_SECRET: fixture.secret }, legacyDatabase: seedLegacyDatabase });
    // Acceptation des textes en vigueur : sans elle, le TermsGuard refuse le consentement (comportement indépendant de la montée).
    const { resolveInstanceConfig } = await import("@nolvi/shared");
    const { terms, privacy } = resolveInstanceConfig(process.env).legalVersions;
    await app.basePrisma.$executeRawUnsafe(
      `INSERT INTO "LegalAcceptance" (id, "userId", document, version) VALUES (gen_random_uuid()::text, $1, 'TERMS', $2), (gen_random_uuid()::text, $1, 'PRIVACY', $3)`,
      fixture.userId,
      terms,
      privacy,
    );
    // Ce que le consentement d'origine avait créé côté Nolvi (table Prisma, hors Better Auth).
    await app.basePrisma.mcpConnection.create({
      data: { orgId: fixture.orgId, userId: fixture.userId, clientId: fixture.clientId, clientName: "Claude", readOnly: false },
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("garde les lignes existantes, laisse les colonnes retirées par 1.7 et ajoute les nouvelles", async () => {
    const [user] = await rows<{ email: string }>(`SELECT email FROM "user" WHERE id = $1`, fixture.userId);
    expect(user?.email).toBe(fixture.email);
    const [account] = await rows<{ password: string }>(`SELECT password FROM account WHERE "userId" = $1`, fixture.userId);
    expect(account?.password).toBe(fixture.rows.account?.[0]?.password);
    const [client] = await rows<{ redirectUris: string[]; tokenEndpointAuthMethod: string; public: boolean | null }>(
      `SELECT "redirectUris", "tokenEndpointAuthMethod", "public" FROM "oauthClient" WHERE "clientId" = $1`,
      fixture.clientId,
    );
    expect(client).toMatchObject({ redirectUris: [fixture.redirectUri], tokenEndpointAuthMethod: "none", public: true });
    // Aucune clé jwks recréée : le jeton émis en 1.6 reste vérifiable (voir plus bas).
    expect(await rows(`SELECT id FROM jwks`)).toHaveLength(1);

    const columns = (name: string) =>
      rows<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, name).then((r) =>
        r.map((c) => c.column_name),
      );
    // `type` et `public` ne sont plus lues par 1.7 mais restent (nullable) : la migration est additive, un retour en 1.6 reste possible.
    expect(await columns("oauthClient")).toEqual(expect.arrayContaining(["type", "public", "applicationType", "clientCredentialsScopes", "dpopBoundAccessTokens"]));
    expect(await columns("oauthRefreshToken")).toEqual(expect.arrayContaining(["resources", "rotatedAt", "confirmation"]));
    const tables = (await rows<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).map((t) => t.table_name);
    expect(tables).toEqual(expect.arrayContaining(["oauthResource", "oauthClientResource", "oauthClientAssertion"]));
    // Plugin SSO : la table est créée à la montée, avec les champs de provisionnement à la première connexion (D3).
    expect(tables).toContain("ssoProvider");
    expect(await columns("ssoProvider")).toEqual(
      expect.arrayContaining(["providerId", "issuer", "domain", "oidcConfig", "organizationId", "userId", "jitEnabled", "jitRole", "trustIdpEmail", "domainVerified"]),
    );
  });

  // D9 : la vérification de domaine est active, ses points d'entrée existent côté serveur. Sans eux, les lignes 404
  // ci-dessous testeraient une route absente et non une route fermée.
  it("expose requestDomainVerification et verifyDomain sur auth.api (appelés par le contrôleur du propriétaire)", () => {
    expect(typeof app.auth.api.requestDomainVerification).toBe("function");
    expect(typeof app.auth.api.verifyDomain).toBe("function");
  });

  // Les routes natives de gestion du plugin SSO sont fermées : seul le contrôleur Nest réservé au propriétaire gère un fournisseur.
  it.each([
    ["POST", "/api/auth/sso/register"],
    ["GET", "/api/auth/sso/providers"],
    ["GET", "/api/auth/sso/get-provider"],
    ["POST", "/api/auth/sso/update-provider"],
    ["POST", "/api/auth/sso/delete-provider"],
    ["POST", "/api/auth/sso/request-domain-verification"],
    ["POST", "/api/auth/sso/verify-domain"],
    ["GET", "/api/auth/sso/saml2/sp/metadata"],
    ["GET", "/api/auth/sso/callback"],
  ])("la route native SSO %s %s répond 404", async (method, path) => {
    const res = await fetch(`${app.baseUrl}${path}`, {
      method,
      headers: method === "POST" ? { "content-type": "application/json", origin: app.baseUrl } : undefined,
      body: method === "POST" ? "{}" : undefined,
      redirect: "manual",
    });
    expect(res.status).toBe(404);
  });

  it("rejouer la migration Better Auth est sans effet (idempotence au redémarrage)", async () => {
    const { runBetterAuthMigrations } = await import("@nolvi/auth");
    await expect(runBetterAuthMigrations()).resolves.toBeUndefined();
    await expect(runBetterAuthMigrations()).resolves.toBeUndefined();
  });

  it("le mot de passe d'un compte créé en 1.6 ouvre une session, avec son organisation", async () => {
    const cookie = await signIn(app, fixture.email, fixture.password);
    const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
    const body = (await res.json()) as { user: { id: string }; session: { activeOrganizationId: string } };
    expect(body.user.id).toBe(fixture.userId);
    expect(body.session.activeOrganizationId).toBe(fixture.orgId);
  });

  it("un jeton signé avec la clé jwks créée en 1.6 passe /mcp (clé déchiffrée, émetteur et audience inchangés)", async () => {
    const now = Math.floor(Date.now() / 1000);
    const { token } = await app.auth.api.signJWT({
      body: {
        payload: {
          iat: now,
          exp: now + 600,
          iss: `${process.env.BETTER_AUTH_URL}/api/auth`,
          aud: mcpResource(),
          sub: fixture.userId,
          azp: fixture.clientId,
          org_id: fixture.orgId,
          scope: "nolvi:read nolvi:write offline_access",
        },
      },
    });
    const list = await mcpRpc(app, token, "tools/list");
    const names = ((list.result?.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toContain("list_projects");
  });

  it("le jeton de rafraîchissement émis en 1.6 donne un JWT d'audience /mcp, sans reconnexion", async () => {
    const res = await refreshToken(app, { clientId: fixture.clientId, refreshToken: fixture.refreshToken });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.access_token.split(".")).toHaveLength(3);
    const list = await mcpRpc(app, res.json.access_token, "tools/list");
    expect(list.result?.tools).toBeDefined();

    // La ressource /mcp est amorcée depuis `resources` au premier usage (table créée par la migration 1.7).
    const resources = await rows<{ identifier: string }>(`SELECT identifier FROM "oauthResource"`);
    expect(resources.map((r) => r.identifier)).toEqual([mcpResource()]);
  });

  it("le client enregistré en 1.6 refait un parcours complet (autorisation PKCE, consentement, code, jeton) sans lien client-ressource", async () => {
    const cookie = await signIn(app, fixture.email, fixture.password);
    await setActive(app, cookie, fixture.orgId);
    const { verifier, challenge } = pkcePair();
    const outcome = await authorizeWithConsent(app, cookie, { clientId: fixture.clientId, challenge, redirectUri: fixture.redirectUri });
    expect(outcome.code).toBeTruthy();
    const token = await exchangeCode(app, { clientId: fixture.clientId, code: outcome.code as string, verifier, redirectUri: fixture.redirectUri });
    expect(token.status, JSON.stringify(token.json)).toBe(200);
    expect(token.json.access_token.split(".")).toHaveLength(3);
    expect((await mcpRpc(app, token.json.access_token, "tools/list")).result?.tools).toBeDefined();
    // Aucune ligne de liaison : l'accès à /mcp ne dépend pas de oauthClientResource (enforcePerClientResources désactivé).
    expect(await rows(`SELECT id FROM "oauthClientResource"`)).toHaveLength(0);
  });

  it("un nouveau client enregistré après la montée (redirection en boucle locale, sans application_type) obtient un jeton", async () => {
    const cookie = await signIn(app, fixture.email, fixture.password);
    await setActive(app, cookie, fixture.orgId);
    const client = await registerClient(app);
    const { token } = await obtainToken(app, cookie, { client });
    expect(token.access_token.split(".")).toHaveLength(3);
    const [row] = await rows<{ applicationType: string | null }>(`SELECT "applicationType" FROM "oauthClient" WHERE "clientId" = $1`, client.client_id);
    expect(row?.applicationType).toBe("native");
  });
});
