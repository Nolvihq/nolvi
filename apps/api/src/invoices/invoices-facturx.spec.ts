import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e Factur-X côté NestJS (FX-03, Plan 03-06) — Postgres RÉEL, MinIO stubbé en mémoire (comme invoices.spec),
// service Python remplacé par un serveur HTTP local (seule I/O simulée : le vrai service est couvert par
// services/facturx/tests ; ici on prouve le câblage, la garde IDOR, le gate owner et la dégradation).
//
// Prouve :
//  - émission avec service UP -> facturxStatus DONE, facturx.pdf stocké, GET :id/facturx -> 200 (octets du service)
//  - T-3-16 (IDOR) : GET :id/facturx / regenerate par une AUTRE org -> 404
//  - 404 tant que status != DONE (DRAFT, FAILED)
//  - T-3-17 : regenerate par un member -> 403 ; DRAFT -> 400
//  - T-3-20 : regenerate repart des snapshots FIGÉS (renommer l'org après émission ne change pas le payload)
//  - regenerate rejoue après FAILED ; un échec de régénération ne dégrade pas un DONE
//  - FX-03 : service DOWN / en erreur -> facture ISSUED + FAILED, jamais de 500, /health 200

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DEAD_FACTURX_URL = "http://127.0.0.1:1"; // port 1 : connexion refusée
const FAKE_PDF = Buffer.from("%PDF-1.7 fake factur-x bytes");

const DRAFT_BODY = {
  dueDate: "2035-01-01T00:00:00.000Z",
  freeLines: [
    {
      sourceType: "FREE",
      description: "Prestation de conseil",
      quantity: "2",
      unitPrice: "50",
      vatRate: 0.2,
      position: 0,
    },
  ],
};

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

type FakeMode = "ok" | "error";

describe("e2e Factur-X wiring (FX-03 — real Postgres, service Python simulé)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let memberCookie: string;
  let otherCookie: string;
  let orgAId: string;

  let fake: Server;
  let fakeUrl: string;
  let fakeMode: FakeMode = "ok";
  const received: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any

  async function signup(label: string): Promise<{ cookie: string; userId: string }> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const body = (await res.json()) as { user: { id: string } };
    return { cookie: cookieFrom(res), userId: body.user.id };
  }

  async function createOrgAndActivate(cookie: string, name: string): Promise<string> {
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}` }),
    });
    expect([200, 201]).toContain(createRes.status);
    const orgId = ((await createRes.json()) as { id: string }).id;
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: orgId }),
    });
    return orgId;
  }

  async function createDraft(cookie: string): Promise<{ id: string }> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(DRAFT_BODY),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string };
  }

  async function issue(cookie: string, id: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie } });
  }

  async function issuedInvoice(): Promise<{ id: string; facturxStatus: string | null }> {
    const draft = await createDraft(ownerCookie);
    const res = await issue(ownerCookie, draft.id);
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; facturxStatus: string | null };
  }

  const getFacturx = (cookie: string, id: string): Promise<Response> =>
    fetch(`${app.baseUrl}/api/invoices/${id}/facturx`, { headers: { cookie } });
  const regenerate = (cookie: string, id: string): Promise<Response> =>
    fetch(`${app.baseUrl}/api/invoices/${id}/facturx/regenerate`, { method: "POST", headers: { cookie } });
  const dbStatus = async (id: string): Promise<string | null> =>
    ((await app.basePrisma.invoice.findUnique({ where: { id } })) as { facturxStatus: string | null })
      .facturxStatus;

  beforeAll(async () => {
    // Boot SANS service Factur-X ni FACTURX_URL : l'API doit démarrer (FX-03, T-3-18).
    delete process.env.FACTURX_URL;
    app = await bootTestApp();

    fake = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.method !== "POST" || req.url !== "/facturx/generate") {
          res.writeHead(404).end();
          return;
        }
        received.push(JSON.parse(body));
        if (fakeMode === "error") {
          res.writeHead(422, { "content-type": "application/json" }).end('{"detail":"invalid"}');
          return;
        }
        res.writeHead(200, { "content-type": "application/pdf" }).end(FAKE_PDF);
      });
    });
    await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    const owner = await signup("fx-owner");
    ownerCookie = owner.cookie;
    orgAId = await createOrgAndActivate(ownerCookie, "FxOrgA");

    const member = await signup("fx-member");
    memberCookie = member.cookie;
    await app.auth.api.addMember({
      body: { userId: member.userId, organizationId: orgAId, role: "member" },
      headers: new Headers({ cookie: ownerCookie }),
    });
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ organizationId: orgAId }),
    });

    const other = await signup("fx-other");
    otherCookie = other.cookie;
    await createOrgAndActivate(otherCookie, "FxOrgB");
  });

  afterAll(async () => {
    delete process.env.FACTURX_URL;
    fake?.closeAllConnections();
    await new Promise<void>((ok) => (fake ? fake.close(() => ok()) : ok()));
    await app?.stop();
  });

  it("service UP : émission -> facturxStatus DONE, persisté, GET :id/facturx -> 200 avec les octets du service", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("DONE");
    expect(await dbStatus(inv.id)).toBe("DONE");

    const res = await getFacturx(ownerCookie, inv.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/pdf");
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_PDF)).toBe(true);
  });

  it("le payload envoyé reprend les totaux figés et un lineTotal cohérent (BR-CO-10)", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    received.length = 0;
    const inv = await issuedInvoice();
    expect(received).toHaveLength(1);
    const p = received[0];
    expect(p.htTotal).toBe("100.00");
    expect(p.lines[0]).toMatchObject({ quantity: "2", unitPrice: "50", vatRate: 20, lineTotal: "100.00" });
    expect(p.vatSnapshot.tva[0]).toMatchObject({ rate: 20, base: "100.00" });
    expect(p.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect(p.seller.name).toBe("FxOrgA");
    expect(inv.id).toBeTruthy();
  });

  it("T-3-16 (IDOR) : GET :id/facturx et regenerate par une AUTRE org -> 404", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const inv = await issuedInvoice();
    expect((await getFacturx(otherCookie, inv.id)).status).toBe(404);
    expect((await regenerate(otherCookie, inv.id)).status).toBe(404);
  });

  it("GET :id/facturx -> 404 tant que le statut n'est pas DONE (DRAFT)", async () => {
    const draft = await createDraft(ownerCookie);
    expect((await getFacturx(ownerCookie, draft.id)).status).toBe(404);
  });

  it("T-3-17 : regenerate par un member -> 403 ; sur un DRAFT (owner) -> 400", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const inv = await issuedInvoice();
    expect((await regenerate(memberCookie, inv.id)).status).toBe(403);

    const draft = await createDraft(ownerCookie);
    expect((await regenerate(ownerCookie, draft.id)).status).toBe(400);
  });

  it("regenerate rejoue après FAILED : service rétabli -> DONE et GET :id/facturx -> 200", async () => {
    process.env.FACTURX_URL = DEAD_FACTURX_URL;
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("FAILED");
    expect((await getFacturx(ownerCookie, inv.id)).status).toBe(404);

    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const res = await regenerate(ownerCookie, inv.id);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { facturxStatus: string }).facturxStatus).toBe("DONE");
    expect(await dbStatus(inv.id)).toBe("DONE");
    expect((await getFacturx(ownerCookie, inv.id)).status).toBe(200);
  });

  it("une régénération qui échoue ne dégrade pas un artefact DONE", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("DONE");

    fakeMode = "error";
    const res = await regenerate(ownerCookie, inv.id);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { facturxStatus: string }).facturxStatus).toBe("DONE");
    expect((await getFacturx(ownerCookie, inv.id)).status).toBe(200);
  });

  it("T-3-20 : regenerate repart des snapshots figés (org renommée après émission, payload inchangé)", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "ok";
    const inv = await issuedInvoice();

    await app.basePrisma.organization.update({ where: { id: orgAId }, data: { name: "Renamed Org" } });
    received.length = 0;
    expect((await regenerate(ownerCookie, inv.id)).status).toBe(201);
    expect(received).toHaveLength(1);
    expect(received[0].seller.name).toBe("FxOrgA");
    expect(received[0].htTotal).toBe("100.00");
  });

  // === FX-03 (MANDATORY) : dégradation gracieuse ===

  it("FX-03 : boot sans FACTURX_URL -> GET /health 200", async () => {
    // L'app a été bootée (beforeAll) sans FACTURX_URL ni conteneur facturx.
    delete process.env.FACTURX_URL;
    const res = await fetch(`${app.baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("FX-03 : service DOWN -> émission 2xx, facture ISSUED, facturxStatus FAILED, jamais de 500", async () => {
    process.env.FACTURX_URL = DEAD_FACTURX_URL;
    const draft = await createDraft(ownerCookie);
    const res = await issue(ownerCookie, draft.id);
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { status: string; invoiceNumber: string; facturxStatus: string };
    expect(body.status).toBe("ISSUED");
    expect(body.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect(body.facturxStatus).toBe("FAILED");

    const row = (await app.basePrisma.invoice.findUnique({ where: { id: draft.id } })) as {
      status: string;
      invoiceNumber: string;
      facturxStatus: string;
    };
    expect(row.status).toBe("ISSUED");
    expect(row.invoiceNumber).toBe(body.invoiceNumber); // numéro FA alloué et conservé
    expect(row.facturxStatus).toBe("FAILED");
  });

  it("FX-03 : FACTURX_URL absent à l'émission -> ISSUED + FAILED", async () => {
    delete process.env.FACTURX_URL;
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("FAILED");
  });

  it("FX-03 : service qui répond 422 -> ISSUED + FAILED (payload refusé = pas de 500)", async () => {
    process.env.FACTURX_URL = fakeUrl;
    fakeMode = "error";
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("FAILED");
    expect(await dbStatus(inv.id)).toBe("FAILED");
  });

  it("FX-03 : GET :id/facturx -> 404 quand le statut est FAILED, /health reste 200", async () => {
    process.env.FACTURX_URL = DEAD_FACTURX_URL;
    const inv = await issuedInvoice();
    expect(inv.facturxStatus).toBe("FAILED");
    expect((await getFacturx(ownerCookie, inv.id)).status).toBe(404);
    expect((await fetch(`${app.baseUrl}/health`)).status).toBe(200);
  });

  it("FX-03 : le PDF visuel reste disponible quand Factur-X a échoué (facture légale intacte)", async () => {
    process.env.FACTURX_URL = DEAD_FACTURX_URL;
    const inv = await issuedInvoice();
    const res = await fetch(`${app.baseUrl}/api/invoices/${inv.id}/pdf`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString("latin1")).toBe("%PDF");
  });
});
