import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "@kessel/ai";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e AiGenerationService (D-16, D-12, D-05, D-06) : Postgres réel, seule I/O fakée : le générateur IA,
// dont le comportement est choisi par cas. Un seul boot ; chaque cas utilise une org fraîche (compteur nul).
// Les classes d'erreur de @kessel/ai sont chargées après le boot (le module lit DATABASE_URL au chargement).

const CREATE_ORG = "/api/auth/organization/create";
const NEUTRAL_503 = "Génération IA indisponible.";
const MALFORMED_MESSAGE = "Le modèle n'a pas rendu une proposition exploitable. Réessayez ou rédigez à la main.";
const NEUTRAL_503_EN = "AI generation is unavailable.";
const MALFORMED_MESSAGE_EN = "The model did not return a usable proposal. Try again or write it by hand.";
const BRIEF = "Brief confidentiel : refonte du site de Dupont SARL.";
const ENV_KEYS = ["QUOTA_AI_PER_MONTH", "AI_PROVIDER"] as const;
const RESULT_EVENT = "ai.generate.result";

const OUTPUT: GeneratedProposal = {
  scope: "Proposition de test",
  deliverables: ["Livrable"],
  effortNotes: "Notes",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte."], bullets: [] }],
  quoteLines: [{ description: "Prestation", quantity: 1, unitPrice: 100 }],
};

type Behavior = (onProviderResponse?: () => void) => Promise<GeneratedProposal>;

interface Tenant {
  user: SignedUp;
  orgId: string;
  dealId: string;
}

describe("e2e AiGenerationService : unité rendue sur sortie inexploitable, 502 et 503 neutres (D-16, D-12)", () => {
  const savedEnv = new Map<string, string | undefined>();
  let app: TestApp;
  let behavior: Behavior = async () => OUTPUT;
  let generatorCalls = 0;
  let lastInput: GenerateProposalInput | undefined;
  let ai: typeof import("@kessel/ai");
  let quotas: typeof import("../quotas/usage.service");

  const generator: ProposalGenerator = {
    async generate(input: GenerateProposalInput, onProviderResponse?: () => void): Promise<GeneratedProposal> {
      generatorCalls += 1;
      lastInput = input;
      return behavior(onProviderResponse);
    },
  };

  const post = (cookie: string, path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  async function freshTenant(label: string): Promise<Tenant> {
    const user = await signup(app, label);
    const orgRes = await post(user.cookie, CREATE_ORG, {
      name: label,
      slug: `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(orgRes.status);
    const org = (await orgRes.json()) as { id: string };
    await setActive(app, user.cookie, org.id);
    const contact = (await (await post(user.cookie, "/api/contacts", { name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` })).json()) as { id: string };
    const deal = (await (await post(user.cookie, "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    return { user, orgId: org.id, dealId: deal.id };
  }

  const generate = (t: Tenant, dealId: string = t.dealId, language?: string) =>
    fetch(`${app.baseUrl}/api/proposals/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: t.user.cookie, ...(language ? { "accept-language": language } : {}) },
      body: JSON.stringify({ dealId, brief: BRIEF }),
    });

  async function unitsUsed(t: Tenant): Promise<number> {
    const rows = await app.basePrisma.usageCounter.findMany({ where: { orgId: t.orgId, kind: "AI" } });
    return rows.reduce((sum, row) => sum + row.count, 0);
  }

  const proposalCount = (t: Tenant) => app.basePrisma.proposal.count({ where: { orgId: t.orgId } });

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
    app = await bootTestApp({
      proposalGenerator: generator,
      env: { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "claude-test", ANTHROPIC_API_KEY: "sk-ant-api03-test" },
    });
    ai = await import("@kessel/ai");
    quotas = await import("../quotas/usage.service");
  });

  afterAll(async () => {
    await app?.stop();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("(a) sortie mal formée après le réessai : 502 MODEL_OUTPUT_MALFORMED, aucune proposition, quota intact", async () => {
    const t = await freshTenant("gen-malformed");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      onProviderResponse?.();
      throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
    };
    const proposalsBefore = await proposalCount(t);
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(502);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("MODEL_OUTPUT_MALFORMED");
    expect(body.message).toBe(MALFORMED_MESSAGE);
    expect(await proposalCount(t)).toBe(proposalsBefore);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(a2) le remboursement échoue : l'erreur d'origine (502) reste celle de la réponse, le journal sort quand même (WR-05)", async () => {
    const t = await freshTenant("gen-release-fails");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
    };
    const release = vi.spyOn(quotas.UsageService.prototype, "release").mockRejectedValue(new Error("base indisponible"));
    const logged: unknown[] = [];
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation((message: unknown) => {
      logged.push(message);
    });
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    try {
      const res = await generate(t);

      expect(res.status).toBe(502);
      expect(((await res.json()) as { code: string }).code).toBe("MODEL_OUTPUT_MALFORMED");
      expect(release).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: "ai.generate.release_failed" }));
      expect(logged).toContainEqual(expect.objectContaining({ event: RESULT_EVENT, outcome: "malformed_final", unitConsumed: true }));
    } finally {
      release.mockRestore();
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("(b) erreur de transport sans réponse : 503 neutre, quota intact", async () => {
    const t = await freshTenant("gen-transport");
    behavior = async () => {
      throw new ai.AiProviderError(429);
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("AI_PROVIDER_UNAVAILABLE");
    expect(body.message).toBe(NEUTRAL_503);
    expect(JSON.stringify(body)).not.toMatch(/anthropic|API_KEY|429|AI_PROVIDER\b/i);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(c) sortie valide : proposition créée, une unité consommée", async () => {
    const t = await freshTenant("gen-ok");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(201);
    expect(await unitsUsed(t)).toBe(unitsBefore + 1);
    expect(await proposalCount(t)).toBe(1);
  });

  it("(d) le fournisseur répond puis la persistance échoue (deal d'une autre org) : erreur existante, unité gardée", async () => {
    const t = await freshTenant("gen-persist");
    const other = await freshTenant("gen-persist-other");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t, other.dealId);

    expect(res.status).toBe(404);
    expect(await unitsUsed(t)).toBe(unitsBefore + 1);
    expect(await proposalCount(t)).toBe(0);
  });

  it("(e) IA non configurée sur l'instance : 503 AI_NOT_CONFIGURED, générateur jamais appelé, aucune unité", async () => {
    const t = await freshTenant("gen-not-configured");
    delete process.env.AI_PROVIDER;
    const callsBefore = generatorCalls;
    const unitsBefore = await unitsUsed(t);

    try {
      const res = await generate(t);

      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "AI_NOT_CONFIGURED", message: NEUTRAL_503 });
    } finally {
      process.env.AI_PROVIDER = "anthropic";
    }
    expect(generatorCalls).toBe(callsBefore);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(f) IA coupée pour l'org : 403 AI_DISABLED_FOR_ORG, générateur jamais appelé, compteur inchangé", async () => {
    const t = await freshTenant("gen-disabled");
    const patch = await fetch(`${app.baseUrl}/api/orgs/me/ai`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: t.user.cookie },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patch.status).toBe(200);
    const callsBefore = generatorCalls;
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("AI_DISABLED_FOR_ORG");
    expect(generatorCalls).toBe(callsBefore);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(g) quota 1 atteint : 429 QUOTA_EXCEEDED, générateur non rappelé", async () => {
    const t = await freshTenant("gen-quota");
    process.env.QUOTA_AI_PER_MONTH = "1";
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    expect((await generate(t)).status).toBe(201);
    const callsBefore = generatorCalls;

    const res = await generate(t);

    expect(res.status).toBe(429);
    expect(((await res.json()) as { code: string }).code).toBe("QUOTA_EXCEEDED");
    expect(generatorCalls).toBe(callsBefore);
    expect(await unitsUsed(t)).toBe(1);
  });

  describe("langue de l'organisation et des refus (I18N-01)", () => {
    it("(h) une organisation anglophone envoie locale en au générateur, une organisation française envoie fr", async () => {
      const english = await freshTenant("gen-locale-en");
      await app.basePrisma.organization.update({ where: { id: english.orgId }, data: { defaultLocale: "en" } });
      const french = await freshTenant("gen-locale-fr");
      behavior = async () => OUTPUT;

      expect((await generate(english)).status).toBe(201);
      expect(lastInput?.locale).toBe("en");
      expect((await generate(french)).status).toBe(201);
      expect(lastInput?.locale).toBe("fr");
    });

    it("(i) le refus 502 et le refus 503 sont servis en anglais pour une requête en anglais, en français sinon", async () => {
      const t = await freshTenant("gen-refusals-en");
      behavior = async (onProviderResponse) => {
        onProviderResponse?.();
        throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
      };
      const malformed = await generate(t, t.dealId, "en-GB");
      expect(malformed.status).toBe(502);
      expect(((await malformed.json()) as { message: string }).message).toBe(MALFORMED_MESSAGE_EN);

      behavior = async () => {
        throw new ai.AiProviderError(500);
      };
      const unavailable = await generate(t, t.dealId, "en");
      expect(unavailable.status).toBe(503);
      expect(((await unavailable.json()) as { code: string; message: string })).toMatchObject({
        code: "AI_PROVIDER_UNAVAILABLE",
        message: NEUTRAL_503_EN,
      });

      const french = await generate(t, t.dealId, "fr-FR");
      expect(((await french.json()) as { message: string }).message).toBe(NEUTRAL_503);
    });
  });

  describe("journal ai.generate.result (métadonnées seulement)", () => {
    // Remplace Logger.prototype.log le temps du cas et renvoie tout ce qui a été journalisé.
    async function captureLogs(run: () => Promise<void>): Promise<unknown[]> {
      const logged: unknown[] = [];
      const spy = vi.spyOn(Logger.prototype, "log").mockImplementation((message: unknown) => {
        logged.push(message);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
      return logged;
    }

    const resultOf = (logged: unknown[]) =>
      logged.find((entry) => (entry as { event?: string } | null)?.event === RESULT_EVENT) as Record<string, unknown>;

    it("sortie mal formée : outcome malformed_final, unité rendue, ni brief ni texte de ligne", async () => {
      const t = await freshTenant("gen-log-malformed");
      behavior = async (onProviderResponse) => {
        onProviderResponse?.();
        onProviderResponse?.();
        throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
      };

      const logged = await captureLogs(async () => {
        expect((await generate(t)).status).toBe(502);
      });

      expect(resultOf(logged)).toMatchObject({
        event: RESULT_EVENT,
        provider: "anthropic",
        model: "claude-test",
        orgId: t.orgId,
        dealId: t.dealId,
        via: "web",
        outcome: "malformed_final",
        providerResponses: 2,
        unitConsumed: false,
        lineCount: 0,
        flaggedLineCount: 0,
      });
      const serialized = JSON.stringify(logged);
      expect(serialized).not.toContain("Dupont");
      expect(serialized).not.toContain(BRIEF);
    });

    it("sortie valide : outcome ok, unité consommée, nombre de lignes, sans texte de ligne", async () => {
      const t = await freshTenant("gen-log-ok");
      behavior = async (onProviderResponse) => {
        onProviderResponse?.();
        return OUTPUT;
      };

      let flagged = -1;
      const logged = await captureLogs(async () => {
        const res = await generate(t);
        expect(res.status).toBe(201);
        const body = (await res.json()) as { lines: { needsReview: boolean }[] };
        flagged = body.lines.filter((line) => line.needsReview).length;
      });

      expect(resultOf(logged)).toMatchObject({
        outcome: "ok",
        unitConsumed: true,
        lineCount: 1,
        flaggedLineCount: flagged,
      });
      expect(JSON.stringify(logged)).not.toContain("Prestation");
    });

    it("refus avant l'appel (IA coupée) : une ligne outcome disabled, aucune unité", async () => {
      const t = await freshTenant("gen-log-disabled");
      await fetch(`${app.baseUrl}/api/orgs/me/ai`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: t.user.cookie },
        body: JSON.stringify({ enabled: false }),
      });

      const logged = await captureLogs(async () => {
        expect((await generate(t)).status).toBe(403);
      });

      expect(resultOf(logged)).toMatchObject({ outcome: "disabled", unitConsumed: false, providerResponses: 0 });
    });
  });
});
