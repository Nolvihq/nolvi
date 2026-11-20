import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNT_ERROR_CODE, DEFAULT_LEGAL_VERSION, type AccessStateDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e état d'accès et acceptation des textes légaux (RGPD-03, D-07, D-23) — Postgres réel.
// Un seul boot ; la version courante du texte varie par process.env entre deux requêtes (relue par requête).

const BOOT_TIMEOUT_MS = 180_000;
const ACCESS = "/api/me/access";
const ACCEPT = "/api/me/legal-acceptances";
const NEW_VERSION = "2026-12-01";

describe("e2e /api/me/access et /api/me/legal-acceptances (RGPD-03 — real PG)", () => {
  let app: TestApp;
  let savedTermsVersion: string | undefined;

  const getAccess = (cookie?: string) => fetch(`${app.baseUrl}${ACCESS}`, { headers: cookie ? { cookie } : {} });
  const accept = (cookie: string | undefined, body: unknown) =>
    fetch(`${app.baseUrl}${ACCEPT}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  const readAccess = async (user: SignedUp): Promise<AccessStateDto> => {
    const res = await getAccess(user.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as AccessStateDto;
  };
  const withTermsVersion = async (version: string, run: () => Promise<void>): Promise<void> => {
    process.env.LEGAL_TERMS_VERSION = version;
    try {
      await run();
    } finally {
      if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
      else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    }
  };

  beforeAll(async () => {
    // Throttle désactivé : la série de requêtes dépasserait 10/min ; la limite a sa spec (acceptance-throttle).
    app = await bootTestApp({ disableThrottle: true });
    savedTermsVersion = process.env.LEGAL_TERMS_VERSION;
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    if (savedTermsVersion === undefined) delete process.env.LEGAL_TERMS_VERSION;
    else process.env.LEGAL_TERMS_VERSION = savedTermsVersion;
    await app?.stop();
  });

  it("(a) un nouvel inscrit n'a aucun texte en attente, assistant non terminé, owner de son org", async () => {
    const user = await signup(app, "acc-new");

    const state = await readAccess(user);

    expect(state.pendingTerms).toEqual([]);
    expect(state.onboardingCompleted).toBe(false);
    expect(state.role).toBe("owner");
    expect(state.isFirstAcceptance).toBe(false);
    expect(state.orgName).toBe("acc-new");
  });

  it("(b) une nouvelle version des CGU fait réapparaître les seules CGU, comparées en chaîne exacte", async () => {
    const user = await signup(app, "acc-bump");

    await withTermsVersion(NEW_VERSION, async () => {
      const state = await readAccess(user);

      expect(state.pendingTerms).toEqual([{ document: "terms", version: NEW_VERSION }]);
      expect(state.isFirstAcceptance).toBe(false);
    });
    // Version courante revenue à l'acceptée : plus rien en attente.
    expect((await readAccess(user)).pendingTerms).toEqual([]);
  });

  it("(b2) une version acceptée ne vaut pas pour la version du lendemain", async () => {
    const user = await signup(app, "acc-next-day");

    await withTermsVersion("2026-11-21", async () => {
      expect((await readAccess(user)).pendingTerms).toEqual([{ document: "terms", version: "2026-11-21" }]);
    });
  });

  it("(c) une acceptation de la version périmée répond 409, celle de la courante enregistre la ligne datée", async () => {
    const user = await signup(app, "acc-accept");

    await withTermsVersion(NEW_VERSION, async () => {
      const stale = await accept(user.cookie, { documents: [{ document: "terms", version: DEFAULT_LEGAL_VERSION }] });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { code: string }).code).toBe(ACCOUNT_ERROR_CODE.LEGAL_VERSION_MISMATCH);
      expect((await readAccess(user)).pendingTerms).toHaveLength(1);

      const fresh = await accept(user.cookie, { documents: [{ document: "terms", version: NEW_VERSION }] });
      expect(fresh.status).toBe(200);
      expect(((await fresh.json()) as AccessStateDto).pendingTerms).toEqual([]);

      const row = await app.basePrisma.legalAcceptance.findFirst({
        where: { userId: user.userId, document: "TERMS", version: NEW_VERSION },
      });
      expect(row).not.toBeNull();
      expect(row?.acceptedAt).toBeInstanceOf(Date);
    });
  });

  it("(c2) une acceptation rejouée reste 200 sans doublon", async () => {
    const user = await signup(app, "acc-replay");
    const body = { documents: [{ document: "terms", version: DEFAULT_LEGAL_VERSION }] };

    expect((await accept(user.cookie, body)).status).toBe(200);
    expect((await accept(user.cookie, body)).status).toBe(200);

    const rows = await app.basePrisma.legalAcceptance.count({
      where: { userId: user.userId, document: "TERMS", version: DEFAULT_LEGAL_VERSION },
    });
    expect(rows).toBe(1);
  });

  it("(d) liste vide, document inconnu, version mal formée ou corps absent : 400", async () => {
    const user = await signup(app, "acc-bad");

    expect((await accept(user.cookie, { documents: [] })).status).toBe(400);
    expect((await accept(user.cookie, { documents: [{ document: "cookies", version: DEFAULT_LEGAL_VERSION }] })).status).toBe(400);
    expect((await accept(user.cookie, { documents: [{ document: "terms", version: "20261120" }] })).status).toBe(400);
    expect((await accept(user.cookie, {})).status).toBe(400);
    expect(
      (
        await accept(user.cookie, {
          documents: [
            { document: "terms", version: DEFAULT_LEGAL_VERSION },
            { document: "privacy", version: DEFAULT_LEGAL_VERSION },
            { document: "terms", version: DEFAULT_LEGAL_VERSION },
          ],
        })
      ).status,
    ).toBe(400);
  });

  it("(e) un compte sans aucune ligne LegalAcceptance a les deux textes en attente, première acceptation", async () => {
    const user = await signup(app, "acc-legacy");
    await app.basePrisma.legalAcceptance.deleteMany({ where: { userId: user.userId } });

    const state = await readAccess(user);

    expect(state.pendingTerms).toEqual([
      { document: "terms", version: DEFAULT_LEGAL_VERSION },
      { document: "privacy", version: DEFAULT_LEGAL_VERSION },
    ]);
    expect(state.isFirstAcceptance).toBe(true);

    const res = await accept(user.cookie, { documents: state.pendingTerms });
    expect(res.status).toBe(200);
    expect(((await res.json()) as AccessStateDto).pendingTerms).toEqual([]);
  });

  it("(g) l'acceptation d'un utilisateur ne touche jamais l'état d'un autre (filtre userId, IDOR)", async () => {
    const alice = await signup(app, "acc-alice");
    const bob = await signup(app, "acc-bob");
    await app.basePrisma.legalAcceptance.deleteMany({ where: { userId: { in: [alice.userId, bob.userId] } } });

    const res = await accept(alice.cookie, {
      documents: [
        { document: "terms", version: DEFAULT_LEGAL_VERSION },
        { document: "privacy", version: DEFAULT_LEGAL_VERSION },
      ],
    });

    expect(res.status).toBe(200);
    expect((await readAccess(alice)).pendingTerms).toEqual([]);
    expect((await readAccess(bob)).pendingTerms).toHaveLength(2);
  });

  it("(f) sans session : 401", async () => {
    expect((await getAccess()).status).toBe(401);
    expect((await accept(undefined, { documents: [{ document: "terms", version: DEFAULT_LEGAL_VERSION }] })).status).toBe(401);
  });
});
