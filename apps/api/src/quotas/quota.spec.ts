import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "@kessel/ai";
import { ORG_TIMEZONE, quotaPeriod, quotaResetAt, type OrgAiSettingsDto, type QuotaExceededBody } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e quotas mensuels IA et PDF de proposition (ONB-03, D-08, D-09, D-11) — Postgres réel, Chromium réel
// pour le PDF. Seule I/O fakée : le générateur IA. Un seul boot : les limites sont relues dans process.env
// à chaque appel ; chaque cas pose ses quotas et utilise une org fraîche (compteur nul).

const CREATE_ORG = "/api/auth/organization/create";
const OUTPUT: GeneratedProposal = {
  scope: "Proposition quota",
  deliverables: ["Livrable"],
  effortNotes: "Notes",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte."], bullets: [] }],
  quoteLines: [{ description: "Prestation", quantity: 1, unitPrice: 100 }],
};
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
const QUOTA_KEYS = ["QUOTA_AI_PER_MONTH", "QUOTA_PDF_PER_MONTH", "SIGNUP_MODE"] as const;

class QuotaSpyGenerator implements ProposalGenerator {
  failNext = false;
  unpersistableNext = false;
  async generate(_input: GenerateProposalInput): Promise<GeneratedProposal> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("panne fournisseur simulée");
    }
    if (this.unpersistableNext) {
      this.unpersistableNext = false;
      // Le fournisseur répond, mais la proposition ne se persiste pas (montant hors capacité de la colonne).
      return { ...OUTPUT, quoteLines: [{ description: "Hors capacité", quantity: 1, unitPrice: 1e15 }] };
    }
    return OUTPUT;
  }
}

interface Tenant {
  user: SignedUp;
  orgId: string;
  dealId: string;
}

describe("e2e quotas IA et PDF (ONB-03 : bornes, atomicité, release, isolation — real PG)", () => {
  const generator = new QuotaSpyGenerator();
  const savedEnv = new Map<string, string | undefined>();
  let app: TestApp;

  function setQuotas(values: { ai?: string; pdf?: string; mode?: string }): void {
    const next: Record<string, string | undefined> = {
      QUOTA_AI_PER_MONTH: values.ai,
      QUOTA_PDF_PER_MONTH: values.pdf,
      SIGNUP_MODE: values.mode ?? "open",
    };
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const post = (cookie: string, path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  async function freshTenant(label: string): Promise<Tenant> {
    setQuotas({ mode: "open" });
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

  const generate = (t: Tenant) =>
    post(t.user.cookie, "/api/proposals/generate", { dealId: t.dealId, brief: "Brief du client." });

  async function createProposal(t: Tenant): Promise<string> {
    const res = await post(t.user.cookie, "/api/proposals", { dealId: t.dealId, title: "Proposition PDF", bodyJson: DOC });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  const pdf = (t: Tenant, proposalId: string) =>
    fetch(`${app.baseUrl}/api/proposals/${proposalId}/pdf`, { headers: { cookie: t.user.cookie } });

  async function usageOf(t: Tenant): Promise<OrgAiSettingsDto["usage"]> {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/ai`, { headers: { cookie: t.user.cookie } });
    expect(res.status).toBe(200);
    return ((await res.json()) as OrgAiSettingsDto).usage;
  }

  beforeAll(async () => {
    for (const key of QUOTA_KEYS) savedEnv.set(key, process.env[key]);
    app = await bootTestApp({ proposalGenerator: generator, env: { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "claude-test", ANTHROPIC_API_KEY: "sk-ant-api03-test" } });
  });

  afterAll(async () => {
    await app?.stop();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("QUOTA_AI_PER_MONTH=2 : deux générations 201, la troisième 429 QUOTA_EXCEEDED avec used, limit et resetAt", async () => {
    const t = await freshTenant("quota-ai");
    setQuotas({ ai: "2" });
    expect((await generate(t)).status).toBe(201);
    expect((await generate(t)).status).toBe(201);
    const refused = await generate(t);
    expect(refused.status).toBe(429);
    const body = (await refused.json()) as QuotaExceededBody;
    expect(body).toMatchObject({
      code: "QUOTA_EXCEEDED",
      kind: "AI",
      used: 2,
      limit: 2,
      resetAt: quotaResetAt(quotaPeriod(new Date())),
    });
    expect((await usageOf(t)).ai).toEqual({ used: 2, limit: 2 });
  });

  it("QUOTA_PDF_PER_MONTH=1 : un PDF de proposition 200, le second 429 kind PDF", async () => {
    const t = await freshTenant("quota-pdf");
    setQuotas({ pdf: "1" });
    const proposalId = await createProposal(t);
    expect((await pdf(t, proposalId)).status).toBe(200);
    const refused = await pdf(t, proposalId);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as QuotaExceededBody).kind).toBe("PDF");
  });

  it("I18N-01 : le message du quota suit la langue de la requête, la date de remise à zéro aussi", async () => {
    const t = await freshTenant("quota-lang");
    setQuotas({ ai: "0" });
    const resetAt = quotaResetAt(quotaPeriod(new Date()));
    const resetOn = (tag: string) => new Date(resetAt).toLocaleDateString(tag, { timeZone: ORG_TIMEZONE, day: "numeric", month: "long" });
    const generateWith = (headers: Record<string, string>) =>
      fetch(`${app.baseUrl}/api/proposals/generate`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: t.user.cookie, ...headers },
        body: JSON.stringify({ dealId: t.dealId, brief: "Brief du client." }),
      });

    const english = await generateWith({ "accept-language": "en" });
    expect(english.status).toBe(429);
    const englishBody = (await english.json()) as QuotaExceededBody;
    expect(englishBody).toMatchObject({ code: "QUOTA_EXCEEDED", kind: "AI", used: 0, limit: 0, resetAt });
    expect(englishBody.message).toBe(`Monthly quota reached (0/0). It resets on ${resetOn("en-GB")}.`);
    expect(englishBody).not.toHaveProperty("i18nKey");
    expect(englishBody).not.toHaveProperty("i18nArgs");

    const french = (await (await generateWith({})).json()) as QuotaExceededBody;
    expect(french.message).toBe(`Quota du mois atteint (0/0), remis à zéro le ${resetOn("fr-FR")}.`);
  });

  it("QUOTA_AI_PER_MONTH=0 : la première génération est refusée, compteur à 0", async () => {
    const t = await freshTenant("quota-zero");
    setQuotas({ ai: "0" });
    const refused = await generate(t);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as QuotaExceededBody).limit).toBe(0);
    expect((await usageOf(t)).ai).toEqual({ used: 0, limit: 0 });
  });

  it("quota vide en mode fermé : illimité mais compté", async () => {
    const t = await freshTenant("quota-unlimited");
    setQuotas({ mode: "closed" });
    for (let i = 0; i < 3; i += 1) expect((await generate(t)).status).toBe(201);
    expect((await usageOf(t)).ai).toEqual({ used: 3, limit: null });
  });

  it("générateur en échec : l'erreur est propagée et l'unité de quota est rendue", async () => {
    const t = await freshTenant("quota-release");
    setQuotas({ ai: "5" });
    generator.failNext = true;
    const failed = await generate(t);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect((await usageOf(t)).ai.used).toBe(0);
    expect((await generate(t)).status).toBe(201);
    expect((await usageOf(t)).ai.used).toBe(1);
  });

  it("erreur de persistance après la réponse du fournisseur : l'unité reste consommée (appel facturé)", async () => {
    const t = await freshTenant("quota-billed");
    setQuotas({ ai: "5" });
    generator.unpersistableNext = true;

    const failed = await generate(t);

    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect((await usageOf(t)).ai.used).toBe(1);
  });

  it("10 réservations parallèles avec une limite de 5 : exactement 5 acceptées, compteur à 5", async () => {
    const t = await freshTenant("quota-parallel");
    setQuotas({ ai: "5" });
    const { UsageService, QuotaExceededException } = await import("./usage.service");
    const usage = app._nestApp.get(UsageService, { strict: false }) as InstanceType<typeof UsageService>;
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => usage.reserve(t.orgId, "AI")));
    const accepted = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(accepted).toHaveLength(5);
    expect(refused).toHaveLength(5);
    for (const r of refused) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(QuotaExceededException);
    expect((await usageOf(t)).ai.used).toBe(5);
  });

  it("release rend l'unité de la période réservée, pas celle du mois courant (changement de mois en cours d'appel)", async () => {
    const t = await freshTenant("quota-release-period");
    setQuotas({ ai: "5" });
    const { UsageService } = await import("./usage.service");
    const usage = app._nestApp.get(UsageService, { strict: false }) as InstanceType<typeof UsageService>;
    const previousMonth = new Date("2026-10-15T10:00:00Z");
    const reservedPeriod = await usage.reserve(t.orgId, "AI", previousMonth);
    await usage.reserve(t.orgId, "AI");

    await usage.release(t.orgId, "AI", reservedPeriod);

    const rows = await app.basePrisma.$queryRaw<{ period: string; count: number }[]>`SELECT period, count FROM "UsageCounter" WHERE "orgId" = ${t.orgId} AND kind = 'AI'::"UsageKind" ORDER BY period`;
    expect(reservedPeriod).toBe("2026-10");
    expect(rows).toEqual([
      { period: "2026-10", count: 0 },
      { period: quotaPeriod(new Date()), count: 1 },
    ]);
  });

  it("PDF d'une proposition d'une autre org : 404 et compteur inchangé", async () => {
    const owner = await freshTenant("quota-iso-a");
    const intruder = await freshTenant("quota-iso-b");
    setQuotas({ pdf: "5" });
    const proposalId = await createProposal(owner);
    expect((await pdf(intruder, proposalId)).status).toBe(404);
    expect((await usageOf(intruder)).pdf.used).toBe(0);
  });

  it("GET /api/orgs/me/ai expose l'usage { period, resetAt, ai, pdf }", async () => {
    const t = await freshTenant("quota-summary");
    setQuotas({ ai: "3", pdf: "4" });
    const usage = await usageOf(t);
    expect(usage).toEqual({
      period: quotaPeriod(new Date()),
      resetAt: quotaResetAt(quotaPeriod(new Date())),
      ai: { used: 0, limit: 3 },
      pdf: { used: 0, limit: 4 },
    });
  });
});
