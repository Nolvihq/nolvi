import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { contentHashOf } from "../test-helpers/public-proposal";

// e2e CR-01 / D-GAP-04 — le Total du devis suit la règle de la facture (HT = Σ bases par taux arrondies
// en NORMAL), de bout en bout : rendu public (GET :token) ET base de l'acompte Stripe (sign()).
// Cas : 0.25 x 33.33 à 20 % + 0.25 x 33.33 à 5,5 % -> NORMAL 16.66, FRANCHISE 16.67.
// WR-01 : l'acompte est calculé sur le TTC (services : TVA exigible à l'encaissement). NORMAL : TTC 18.79
// (16.66 HT + 1.67 + 0.46 de TVA) ; FRANCHISE : TTC = HT = 16.67. Acompte à 100 % pour que le centime
// soit visible dans amountCents (1879 vs 1667). Le total affiché (grandTotal) reste HT.
// Prouve aussi que le régime est RÉELLEMENT lu sur l'org de la proposition (le repli "NORMAL" ne peut
// pas masquer un select erroné : l'org FRANCHISE doit donner 16.67).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }],
};

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e quote grandTotal = règle facture (CR-01 / D-GAP-04 : rendu public + acompte, real PG)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  const stripeStub = {
    paymentIntents: {
      create: async (_params: unknown) => ({
        id: `pi_test_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        client_secret: `pi_test_secret_${Date.now()}`,
      }),
    },
    webhooks: {
      constructEvent: () => {
        throw new Error("not used in deposit spec");
      },
      generateTestHeaderString: () => "not used",
    },
  };

  async function post(path: string, cookie: string, body: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  // Org + deal + devis CR-01 envoyé -> { orgId, token }. Le régime est posé via basePrisma (pas d'UI ici).
  async function sentCr01Quote(
    label: string,
    regime: "NORMAL" | "FRANCHISE",
  ): Promise<{ orgId: string; token: string }> {
    const rnd = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const signup = await post(SIGNUP, "", {
      acceptTerms: true,
      email: `${label}+${rnd}@nolvi.test`,
      password: "Sup3r-Secret-Pw!",
      name: label,
    });
    expect([200, 201]).toContain(signup.status);
    const cookie = cookieFrom(signup);

    const orgRes = await post(CREATE_ORG, cookie, { name: label, slug: `${label.toLowerCase()}-${rnd}` });
    expect([200, 201]).toContain(orgRes.status);
    const org = (await orgRes.json()) as { id: string };
    await post(SET_ACTIVE, cookie, { organizationId: org.id });

    await app.basePrisma.organization.update({
      where: { id: org.id },
      data: { vatRegime: regime, defaultDepositPercent: 100 } as never,
    });

    const contact = (await (await post("/api/contacts", cookie, { name: "Client", email: `c+${rnd}@x.test` })).json()) as {
      id: string;
    };
    const deal = (await (
      await post("/api/deals", cookie, { title: "Deal", contactId: contact.id, status: "LEAD" })
    ).json()) as { id: string };
    const proposal = (await (
      await post("/api/proposals", cookie, { dealId: deal.id, title: "Devis CR-01", bodyJson: DOC })
    ).json()) as { id: string };

    for (const [position, vatRate] of [
      [0, 0.2],
      [1, 0.055],
    ] as const) {
      const lineRes = await post(`/api/proposals/${proposal.id}/lines`, cookie, {
        description: `Quart d'heure ${position}`,
        quantity: 0.25,
        unitPrice: 33.33,
        position,
        vatRate,
      });
      expect(lineRes.status).toBe(201);
    }

    const sendRes = await post(`/api/proposals/${proposal.id}/send`, cookie, {});
    expect([200, 201]).toContain(sendRes.status);
    const { token } = (await sendRes.json()) as { token: string };
    return { orgId: org.id, token };
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripeStub });
  });

  afterAll(async () => {
    await app.stop();
  });

  it("org NORMAL : rendu public grandTotal 16.66 HT, acompte 100 % sur TTC 18.79 = 1879 centimes", async () => {
    const { orgId, token } = await sentCr01Quote("VatNormal", "NORMAL");

    const view = await fetch(`${app.baseUrl}/api/public/proposals/${token}`);
    expect(view.status).toBe(200);
    const body = (await view.json()) as { grandTotal: string; vatTotals: { ht: string } };
    expect(body.grandTotal).toBe("16.66");
    expect(body.vatTotals.ht).toBe("16.66");

    const sign = await post(`/api/public/proposals/${token}/sign`, "", {
      signerName: "Jean Dupont",
      signerEmail: "jean@dupont.fr",
      consent: true, contentHash: await contentHashOf(app.baseUrl, token),
    });
    expect(sign.status).toBe(200);

    const payments = await app.basePrisma.payment.findMany({ where: { orgId, kind: "DEPOSIT" } });
    expect(payments).toHaveLength(1);
    expect(payments[0].amountCents).toBe(1879);

    // Base du solde figée à la signature : TTC (WR-01), le total HT reste disponible à part.
    const project = await app.basePrisma.project.findFirst({ where: { orgId } });
    const snapshot = project?.budgetSnapshot as { total: string; ttcTotal: string };
    expect(snapshot.ttcTotal).toBe("18.79");
    expect(snapshot.total).toBe("16.66"); // Σ lineTotal arrondis (8.33 + 8.33), HT sans TVA
  });

  it("org FRANCHISE : le régime est lu sur l'org -> grandTotal 16.67, acompte 100 % = 1667 centimes (TTC = HT)", async () => {
    const { orgId, token } = await sentCr01Quote("VatFranchise", "FRANCHISE");

    const view = await fetch(`${app.baseUrl}/api/public/proposals/${token}`);
    expect(view.status).toBe(200);
    const body = (await view.json()) as { grandTotal: string; vatTotals: { ht: string } };
    expect(body.grandTotal).toBe("16.67");
    expect(body.vatTotals.ht).toBe("16.67");

    const sign = await post(`/api/public/proposals/${token}/sign`, "", {
      signerName: "Jean Dupont",
      signerEmail: "jean@dupont.fr",
      consent: true, contentHash: await contentHashOf(app.baseUrl, token),
    });
    expect(sign.status).toBe(200);

    const payments = await app.basePrisma.payment.findMany({ where: { orgId, kind: "DEPOSIT" } });
    expect(payments).toHaveLength(1);
    expect(payments[0].amountCents).toBe(1667);
  });
});
