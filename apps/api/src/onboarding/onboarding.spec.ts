import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AccessStateDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e nom de l'org et fin de l'assistant (ONB-05, D-06b, D-12) — Postgres réel, aucun mock.

const BOOT_TIMEOUT_MS = 180_000;
const SETTINGS = "/api/orgs/me/settings";
const COMPLETE = "/api/orgs/me/onboarding/complete";
const ACCESS = "/api/me/access";
const ORG_NAME_MAX = 120;
const SIGNUP_MIGRATION = resolve(
  __dirname,
  "../../../../packages/shared/db/prisma/migrations/20261121120000_v1_3_signup_onboarding_rgpd/migration.sql",
);
const BACKFILL_MARKER = "-- reprise de données";

interface SettingsBody {
  name: string;
  logo: string | null;
  onboardingCompletedAt: string | null;
}

describe("e2e nom de l'org et fin de l'assistant (ONB-05 — real PG)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let member: SignedUp;

  const patchSettings = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}${SETTINGS}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const getSettings = async (cookie: string): Promise<SettingsBody> => {
    const res = await fetch(`${app.baseUrl}${SETTINGS}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as SettingsBody;
  };
  const complete = (cookie: string) => fetch(`${app.baseUrl}${COMPLETE}`, { method: "POST", headers: { cookie } });
  const readAccess = async (cookie: string): Promise<AccessStateDto> =>
    (await (await fetch(`${app.baseUrl}${ACCESS}`, { headers: { cookie } })).json()) as AccessStateDto;

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "onb-owner");
    const membership = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${owner.userId} LIMIT 1`;
    orgId = membership[0].organizationId;
    member = await signup(app, "onb-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("GET /settings renvoie le nom et onboardingCompletedAt nul pour une org neuve", async () => {
    const settings = await getSettings(owner.cookie);

    expect(settings.name).toBe("onb-owner");
    expect(settings.onboardingCompletedAt).toBeNull();
  });

  it("PATCH { name } rogne le nom et conserve accents et emoji", async () => {
    const res = await patchSettings(owner.cookie, { name: "  Agence Été 🌿  " });

    expect(res.status).toBe(200);
    expect(((await res.json()) as SettingsBody).name).toBe("Agence Été 🌿");
    expect((await getSettings(owner.cookie)).name).toBe("Agence Été 🌿");
  });

  it("un nom vide, fait de blancs, null ou non texte répond 400 et le nom reste inchangé", async () => {
    const before = (await getSettings(owner.cookie)).name;

    for (const name of ["", "   ", null, 123]) {
      expect((await patchSettings(owner.cookie, { name })).status).toBe(400);
    }

    expect((await getSettings(owner.cookie)).name).toBe(before);
  });

  it("compte les points de code : 121 refusés, 120 dont un emoji acceptés", async () => {
    const before = (await getSettings(owner.cookie)).name;
    const tooLong = "a".repeat(ORG_NAME_MAX + 1);
    const exactWithEmoji = `${"a".repeat(ORG_NAME_MAX - 1)}🌿`;

    expect((await patchSettings(owner.cookie, { name: tooLong })).status).toBe(400);
    expect((await getSettings(owner.cookie)).name).toBe(before);

    expect([...exactWithEmoji]).toHaveLength(ORG_NAME_MAX);
    const ok = await patchSettings(owner.cookie, { name: exactWithEmoji });
    expect(ok.status).toBe(200);
    expect((await getSettings(owner.cookie)).name).toBe(exactWithEmoji);
  });

  it("refuse les caractères de contrôle et ne modifie rien", async () => {
    const before = (await getSettings(owner.cookie)).name;

    for (const name of ["Agence\u0007", "Agence\nLigne", "Agence\u007F", "\u0000"]) {
      expect((await patchSettings(owner.cookie, { name })).status).toBe(400);
    }

    expect((await getSettings(owner.cookie)).name).toBe(before);
  });

  it("refuse les caractères de format Unicode (bidi, zéro-largeur) et ne modifie rien", async () => {
    const before = (await getSettings(owner.cookie)).name;

    const forbidden = [
      "Agence\u202Eexe.fdp", "\u2066Agence", "Age\u200Bnce", "Age\uFEFFnce", "Age\u2028nce", "Age\u2029nce",
      "Age\u200ence", "Age\u200fnce", "Age\u061cnce", "Age\u2060nce",
    ];
    for (const name of forbidden) {
      expect((await patchSettings(owner.cookie, { name })).status).toBe(400);
    }

    expect((await getSettings(owner.cookie)).name).toBe(before);
  });

  it("accepte ZWNJ (nom persan) et ZWJ (emoji compos\u00E9) dans le nom d'org", async () => {
    const persian = "\u0634\u0631\u06A9\u062A\u200C\u0645\u0646";
    expect((await patchSettings(owner.cookie, { name: persian })).status).toBe(200);
    expect((await getSettings(owner.cookie)).name).toBe(persian);

    const family = "Studio \u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect((await patchSettings(owner.cookie, { name: family })).status).toBe(200);
    expect((await getSettings(owner.cookie)).name).toBe(family);
  });

  it("un membre ne peut pas renommer l'org : 403, nom inchangé", async () => {
    const before = (await getSettings(owner.cookie)).name;

    const res = await patchSettings(member.cookie, { name: "Piraté" });

    expect(res.status).toBe(403);
    expect((await getSettings(owner.cookie)).name).toBe(before);
  });

  it("un PATCH sans name laisse le nom intact (mise à jour partielle)", async () => {
    const before = (await getSettings(owner.cookie)).name;

    expect((await patchSettings(owner.cookie, { defaultLocale: "en" })).status).toBe(200);

    expect((await getSettings(owner.cookie)).name).toBe(before);
  });

  it("le logo n'accepte qu'une URL https absolue : javascript:, data:, http:, ftp: et sans schéma répondent 400", async () => {
    const before = (await getSettings(owner.cookie)).logo;

    for (const logo of [
      "javascript:alert(1)", "data:image/png;base64,AAAA", "http://exemple.fr/logo.png", "ftp://exemple.fr/logo.png",
      "exemple.fr/logo.png", "//exemple.fr/logo.png",
    ]) {
      expect((await patchSettings(owner.cookie, { logo })).status).toBe(400);
    }
    expect((await getSettings(owner.cookie)).logo).toBe(before);

    expect((await patchSettings(owner.cookie, { logo: "https://exemple.fr/logo.png" })).status).toBe(200);
    expect((await getSettings(owner.cookie)).logo).toBe("https://exemple.fr/logo.png");
  });

  it("un membre ne peut pas terminer l'assistant : 403, état inchangé", async () => {
    const res = await complete(member.cookie);

    expect(res.status).toBe(403);
    expect((await readAccess(owner.cookie)).onboardingCompleted).toBe(false);
  });

  it("sans session : 401", async () => {
    expect((await fetch(`${app.baseUrl}${COMPLETE}`, { method: "POST" })).status).toBe(401);
  });

  it("l'owner termine l'assistant, l'appel est rejouable et la date ne bouge plus", async () => {
    const first = await complete(owner.cookie);
    expect(first.status).toBe(200);
    expect(((await first.json()) as AccessStateDto).onboardingCompleted).toBe(true);
    const doneAt = (await getSettings(owner.cookie)).onboardingCompletedAt;
    expect(doneAt).not.toBeNull();

    const replay = await complete(owner.cookie);

    expect(replay.status).toBe(200);
    expect((await getSettings(owner.cookie)).onboardingCompletedAt).toBe(doneAt);
    expect((await readAccess(member.cookie)).onboardingCompleted).toBe(true);
  });

  it("D-06b : une org antérieure à la phase est déjà terminée après la reprise de la migration, sans appel", async () => {
    const legacy = await signup(app, "onb-legacy");
    expect((await readAccess(legacy.cookie)).onboardingCompleted).toBe(false);

    // Reprise simulée : on rejoue le bloc de reprise de la migration, comme le fait migrate deploy sur
    // une base qui contenait déjà des orgs (l'org du compte ci-dessus joue le rôle de l'org antérieure).
    const sql = readFileSync(SIGNUP_MIGRATION, "utf8");
    const markerAt = sql.indexOf(BACKFILL_MARKER);
    expect(markerAt).toBeGreaterThan(-1);
    await app.basePrisma.$executeRawUnsafe(sql.slice(markerAt));

    expect((await readAccess(legacy.cookie)).onboardingCompleted).toBe(true);
  });
});
