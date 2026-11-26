import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FirstRunChecklistDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e checklist de premier lancement (ONB-06, D-14) : état calculé à chaque lecture, jamais coché à la
// main. Postgres réel, un seul boot ; l'env modifié (mode d'inscription) est restauré en afterAll.

const BOOT_TIMEOUT_MS = 180_000;
const CHECKLIST = "/api/orgs/me/checklist";
const STEP_ORDER = ["legalIdentity", "firstClient", "firstProposalSent", "firstInvoiceIssued"];
const NEW_ORG_MISSING = [
  { scope: "seller", field: "siret", kind: "missing", group: "legal" },
  { scope: "seller", field: "legalStreet", kind: "missing", group: "legal" },
  { scope: "seller", field: "legalPostalCode", kind: "missing", group: "legal" },
  { scope: "seller", field: "legalCity", kind: "missing", group: "legal" },
  // Une org neuve est NORMAL sans numéro de TVA (R5, 07-06).
  { scope: "seller", field: "vatNumber", kind: "missing", group: "legal" },
];
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };

describe("e2e GET /api/orgs/me/checklist (ONB-06 — real PG)", () => {
  let app: TestApp;
  let savedSignupMode: string | undefined;

  const readChecklist = async (user: SignedUp): Promise<FirstRunChecklistDto> => {
    const res = await fetch(`${app.baseUrl}${CHECKLIST}`, { headers: { cookie: user.cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as FirstRunChecklistDto;
  };
  const orgOf = async (user: SignedUp): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${user.userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const post = (cookie: string, path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const createProposal = async (user: SignedUp): Promise<string> => {
    const contact = (await (await post(user.cookie, "/api/contacts", { name: "Client", email: `c+${Date.now()}@x.test` })).json()) as { id: string };
    const deal = (await (await post(user.cookie, "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    const proposal = (await (await post(user.cookie, "/api/proposals", { dealId: deal.id, title: "Prop", bodyJson: DOC })).json()) as { id: string };
    return proposal.id;
  };
  const restoreEnv = (key: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  const withSignupMode = async (mode: string, run: () => Promise<void>): Promise<void> => {
    process.env.SIGNUP_MODE = mode;
    try {
      await run();
    } finally {
      if (savedSignupMode === undefined) delete process.env.SIGNUP_MODE;
      else process.env.SIGNUP_MODE = savedSignupMode;
    }
  };

  beforeAll(async () => {
    app = await bootTestApp({ env: { AI_PROVIDER: undefined, ANTHROPIC_API_KEY: undefined } });
    savedSignupMode = process.env.SIGNUP_MODE;
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    if (savedSignupMode === undefined) delete process.env.SIGNUP_MODE;
    else process.env.SIGNUP_MODE = savedSignupMode;
    await app?.stop();
  });

  it("org neuve : 0 étape faite, quatre étapes dans l'ordre, champs vendeur manquants dans leur ordre, org de session", async () => {
    const user = await signup(app, "chk-new");

    const checklist = await readChecklist(user);

    expect(checklist.orgId).toBe(await orgOf(user));
    expect(checklist.doneCount).toBe(0);
    expect(checklist.total).toBe(4);
    expect(Object.keys(checklist.steps)).toEqual(STEP_ORDER);
    expect(checklist.steps.legalIdentity).toEqual({ done: false, missing: NEW_ORG_MISSING });
    expect(checklist.steps.firstClient.done).toBe(false);
    expect(checklist.steps.firstProposalSent.done).toBe(false);
    expect(checklist.steps.firstInvoiceIssued.done).toBe(false);
    expect(checklist.instance).toBeNull();
  });

  it("l'identité légale complétée est faite et vide la liste des manquants", async () => {
    const user = await signup(app, "chk-identity");
    await seedIssuableIdentity(app, await orgOf(user));

    const checklist = await readChecklist(user);

    expect(checklist.steps.legalIdentity).toEqual({ done: true, missing: [] });
    expect(checklist.doneCount).toBe(1);
  });

  it("une identité partielle reste à faire et ne liste que les champs manquants", async () => {
    const user = await signup(app, "chk-partial");
    await app.basePrisma.organization.update({
      where: { id: await orgOf(user) },
      data: { legalStreet: "12 rue de la Paix", legalCity: "Paris" },
    });

    const checklist = await readChecklist(user);

    expect(checklist.steps.legalIdentity.done).toBe(false);
    expect(checklist.steps.legalIdentity.missing).toEqual([
      { scope: "seller", field: "siret", kind: "missing", group: "legal" },
      { scope: "seller", field: "legalPostalCode", kind: "missing", group: "legal" },
      { scope: "seller", field: "vatNumber", kind: "missing", group: "legal" },
    ]);
    expect(checklist.doneCount).toBe(0);
  });

  describe("numéro de TVA vendeur (R5, 07-06)", () => {
    const VAT_ITEM = { scope: "seller", field: "vatNumber", kind: "missing", group: "legal" };

    it("org NORMAL sans numéro de TVA : étape d'identité à faire, avec l'item vatNumber", async () => {
      const user = await signup(app, "chk-vat-missing");
      const orgId = await orgOf(user);
      await seedIssuableIdentity(app, orgId);
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: "NORMAL", vatNumber: null } });

      const { steps } = await readChecklist(user);

      expect(steps.legalIdentity).toEqual({ done: false, missing: [VAT_ITEM] });
    });

    it("org NORMAL avec numéro de TVA : étape faite", async () => {
      const user = await signup(app, "chk-vat-present");
      const orgId = await orgOf(user);
      await seedIssuableIdentity(app, orgId);
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: "NORMAL" } });

      expect((await readChecklist(user)).steps.legalIdentity).toEqual({ done: true, missing: [] });
    });

    it("org FRANCHISE sans numéro de TVA : étape faite", async () => {
      const user = await signup(app, "chk-vat-franchise");
      const orgId = await orgOf(user);
      await seedIssuableIdentity(app, orgId);
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: "FRANCHISE", vatNumber: null } });

      expect((await readChecklist(user)).steps.legalIdentity).toEqual({ done: true, missing: [] });
    });

    it("surcharge de routage vendeur sans le SIREN du SIRET en préfixe : item routingAddress invalide", async () => {
      const user = await signup(app, "chk-routing");
      const orgId = await orgOf(user);
      await seedIssuableIdentity(app, orgId);
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { routingAddress: "999999999" } });

      expect((await readChecklist(user)).steps.legalIdentity.missing).toEqual([
        { scope: "seller", field: "routingAddress", kind: "invalid", group: "legal" },
      ]);
    });
  });

  it("un client créé fait la deuxième étape, sans toucher aux autres", async () => {
    const user = await signup(app, "chk-client");
    await createIssuableClient(app, await orgOf(user));

    const checklist = await readChecklist(user);

    expect(checklist.steps.firstClient.done).toBe(true);
    expect(checklist.steps.legalIdentity.done).toBe(false);
    expect(checklist.doneCount).toBe(1);
  });

  it("une proposition DRAFT n'est pas envoyée ; SENT puis SIGNED comptent", async () => {
    const user = await signup(app, "chk-proposal");
    const proposalId = await createProposal(user);

    expect((await readChecklist(user)).steps.firstProposalSent.done).toBe(false);

    await app.basePrisma.proposal.update({ where: { id: proposalId }, data: { status: "SENT" } });
    expect((await readChecklist(user)).steps.firstProposalSent.done).toBe(true);

    await app.basePrisma.proposal.update({ where: { id: proposalId }, data: { status: "SIGNED" } });
    expect((await readChecklist(user)).steps.firstProposalSent.done).toBe(true);
  });

  it("une facture DRAFT n'est pas émise ; ISSUED puis PAID comptent", async () => {
    const user = await signup(app, "chk-invoice");
    const orgId = await orgOf(user);
    const invoice = await app.basePrisma.invoice.create({ data: { orgId, docType: "INVOICE", status: "DRAFT" } });

    expect((await readChecklist(user)).steps.firstInvoiceIssued.done).toBe(false);

    await app.basePrisma.invoice.update({ where: { id: invoice.id }, data: { status: "ISSUED" } });
    expect((await readChecklist(user)).steps.firstInvoiceIssued.done).toBe(true);

    await app.basePrisma.invoice.update({ where: { id: invoice.id }, data: { status: "PAID" } });
    expect((await readChecklist(user)).steps.firstInvoiceIssued.done).toBe(true);
  });

  it("un avoir seul ne compte pas comme facture émise", async () => {
    const user = await signup(app, "chk-credit");
    await app.basePrisma.invoice.create({
      data: { orgId: await orgOf(user), docType: "CREDIT_NOTE", series: "AV", status: "ISSUED" },
    });

    const checklist = await readChecklist(user);

    expect(checklist.steps.firstInvoiceIssued.done).toBe(false);
    expect(checklist.doneCount).toBe(0);
  });

  it("doneCount compte exactement les étapes faites : quatre quand tout est fait", async () => {
    const user = await signup(app, "chk-all");
    const orgId = await orgOf(user);
    await seedIssuableIdentity(app, orgId);
    await createIssuableClient(app, orgId);
    const proposalId = await createProposal(user);
    await app.basePrisma.proposal.update({ where: { id: proposalId }, data: { status: "SENT" } });
    await app.basePrisma.invoice.create({ data: { orgId, docType: "INVOICE", status: "ISSUED" } });

    const checklist = await readChecklist(user);

    expect(checklist.doneCount).toBe(4);
    expect(Object.values(checklist.steps).every((step) => step.done)).toBe(true);
  });

  it("isolation : les données d'une autre org ne cochent aucune étape (T-04-44)", async () => {
    const busy = await signup(app, "chk-busy");
    const busyOrg = await orgOf(busy);
    await seedIssuableIdentity(app, busyOrg);
    await createIssuableClient(app, busyOrg);
    await app.basePrisma.invoice.create({ data: { orgId: busyOrg, docType: "INVOICE", status: "ISSUED" } });
    const quiet = await signup(app, "chk-quiet");

    const checklist = await readChecklist(quiet);

    expect(checklist.doneCount).toBe(0);
    expect(checklist.orgId).not.toBe(busyOrg);
  });

  it("bloc instance : réservé à l'owner d'une instance en mode fermé, relu par requête", async () => {
    const owner = await signup(app, "chk-inst-owner");
    const orgId = await orgOf(owner);
    const member = await signup(app, "chk-inst-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);

    // Mode ouvert (défaut du harnais) : null pour tous.
    expect((await readChecklist(owner)).instance).toBeNull();

    await withSignupMode("closed", async () => {
      const ownerView = await readChecklist(owner);
      expect(ownerView.instance).toEqual({
        smtp: false,
        stripe: expect.any(Boolean),
        ai: { configured: false, provider: null, model: null, modelStatus: null },
        publicUrlIsLocal: true,
      });
      expect((await readChecklist(member)).instance).toBeNull();

      const saved = { provider: process.env.AI_PROVIDER, model: process.env.KESSEL_AI_MODEL, key: process.env.ANTHROPIC_API_KEY };
      process.env.AI_PROVIDER = "anthropic";
      process.env.KESSEL_AI_MODEL = "claude-test";
      process.env.ANTHROPIC_API_KEY = "sk-ant-api03-test";
      try {
        expect((await readChecklist(owner)).instance?.ai).toEqual({
          configured: true,
          provider: "anthropic",
          model: "claude-test",
          modelStatus: "untested",
        });
      } finally {
        restoreEnv("AI_PROVIDER", saved.provider);
        restoreEnv("KESSEL_AI_MODEL", saved.model);
        restoreEnv("ANTHROPIC_API_KEY", saved.key);
      }
    });

    expect((await readChecklist(owner)).instance).toBeNull();
  });

  it("sans session : 401 ; aucune route d'écriture sur la checklist", async () => {
    expect((await fetch(`${app.baseUrl}${CHECKLIST}`)).status).toBe(401);

    const user = await signup(app, "chk-write");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await fetch(`${app.baseUrl}${CHECKLIST}`, {
        method,
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: method === "DELETE" ? undefined : JSON.stringify({ firstClient: { done: true } }),
      });
      expect(res.status).toBe(404);
    }
    expect((await readChecklist(user)).steps.firstClient.done).toBe(false);
  });
});
