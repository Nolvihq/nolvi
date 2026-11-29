import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { bootTestApp } from "../test-app";

// Reprise D-06 (v1.3 Phase 4) : au passage à une version qui exige l'email vérifié, les comptes
// antérieurs sont marqués vérifiés UNE seule fois (marqueur InstanceState). Postgres réel, aucun mock.

const BOOT_TIMEOUT_MS = 180_000;

type App = Awaited<ReturnType<typeof bootTestApp>>;
type AuthModule = typeof import("@kessel/auth");

// @kessel/auth lit DATABASE_URL à l'import : chargé APRÈS bootTestApp (qui fixe l'URL du conteneur).
let grandfatherExistingUsers: AuthModule["grandfatherExistingUsers"];
let GRANDFATHER_MARKER: AuthModule["GRANDFATHER_MARKER"];

async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function insertUser(client: Client, id: string, verified: boolean): Promise<void> {
  await client.query(
    `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, $1, $2, $3, now(), now())`,
    [id, `${id}@example.test`, verified],
  );
}

async function verifiedOf(client: Client, id: string): Promise<boolean> {
  const res = await client.query<{ emailVerified: boolean }>(
    `SELECT "emailVerified" FROM "user" WHERE "id" = $1`,
    [id],
  );
  return res.rows[0].emailVerified;
}

async function markerCount(client: Client): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "InstanceState" WHERE "key" = $1`,
    [GRANDFATHER_MARKER],
  );
  return Number(res.rows[0].n);
}

describe("grandfatherExistingUsers (D-06)", () => {
  let app: App;

  beforeAll(async () => {
    app = await bootTestApp();
    ({ grandfatherExistingUsers, GRANDFATHER_MARKER } = await import("@kessel/auth"));
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  }, BOOT_TIMEOUT_MS);

  it("(a) installation neuve : pose le marqueur sans rien modifier", async () => {
    await withClient(async (client) => {
      // bootTestApp a déjà joué la reprise : on repart d'une base où le marqueur n'est pas posé.
      await client.query(`DELETE FROM "InstanceState" WHERE "key" = $1`, [GRANDFATHER_MARKER]);
      expect(await markerCount(client)).toBe(0);
      expect(await grandfatherExistingUsers(client)).toBe(0);
      expect(await markerCount(client)).toBe(1);
    });
  });

  it("(b) mise à niveau simulée : les comptes existants non vérifiés sont vérifiés, une fois", async () => {
    await withClient(async (client) => {
      await client.query(`DELETE FROM "InstanceState" WHERE "key" = $1`, [GRANDFATHER_MARKER]);
      await insertUser(client, "gf-old-1", false);
      await insertUser(client, "gf-old-2", false);

      expect(await grandfatherExistingUsers(client)).toBe(2);

      expect(await verifiedOf(client, "gf-old-1")).toBe(true);
      expect(await verifiedOf(client, "gf-old-2")).toBe(true);
      expect(await markerCount(client)).toBe(1);
    });
  });

  it("(c) second appel : renvoie 0 et un compte créé après la bascule reste non vérifié", async () => {
    await withClient(async (client) => {
      expect(await grandfatherExistingUsers(client)).toBe(0);

      await insertUser(client, "gf-new-1", false);
      expect(await grandfatherExistingUsers(client)).toBe(0);
      expect(await verifiedOf(client, "gf-new-1")).toBe(false);
    });
  });

  it("(d) table user absente du search_path : renvoie 0 sans lever ni poser de marqueur", async () => {
    await withClient(async (client) => {
      await client.query(`DELETE FROM "InstanceState" WHERE "key" = $1`, [GRANDFATHER_MARKER]);
      await client.query(`CREATE SCHEMA IF NOT EXISTS gf_empty`);
      await client.query(`SET search_path TO gf_empty`);
      try {
        expect(await grandfatherExistingUsers(client)).toBe(0);
      } finally {
        await client.query(`SET search_path TO public`);
        await client.query(`DROP SCHEMA gf_empty`);
      }
      expect(await markerCount(client)).toBe(0);
    });
  });
});
