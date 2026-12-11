import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { contentHashOf } from "../test-helpers/public-proposal";

// Une proposition n'est modifiable qu'en brouillon : chaque écriture est refusée (409) sur SENT et SIGNED. Rouvrir une
// proposition envoyée annule son lien. La signature refuse un contenu qui n'est plus celui affiché (409).
// SIGNED est posé en base : la signature réelle est couverte par public/sign-proposal.spec.ts.

const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };

type Line = { id: string };
type Proposal = { id: string; title: string; status: string; lines: Line[]; grandTotal: string };
type Prepared = { id: string; lineIds: string[] };

describe("statut de la proposition et écritures", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let otherCookie: string;
  let dealId: string;

  async function call(method: string, path: string, body?: unknown, as = cookie): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(as ? { cookie: as } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function signup(label: string): Promise<string> {
    const res = await call(
      "POST",
      "/api/auth/sign-up/email",
      { acceptTerms: true, email: `${label}-${Math.random().toString(36).slice(2)}@nolvi.test`, password: "Sup3r-Secret-Pw!", name: label },
      "",
    );
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") ?? "")
      .split(/,(?=[^;]+=[^;]+)/)
      .map((c) => c.split(";")[0].trim())
      .join("; ");
  }

  async function prepared(): Promise<Prepared> {
    const created = (await (await call("POST", "/api/proposals", { dealId, title: "Devis", bodyJson: DOC })).json()) as Proposal;
    for (const position of [0, 1]) {
      const res = await call("POST", `/api/proposals/${created.id}/lines`, {
        description: `Ligne ${position}`,
        quantity: 1,
        unitPrice: 50,
        position,
      });
      expect(res.status).toBe(201);
    }
    const proposal = (await (await call("GET", `/api/proposals/${created.id}`)).json()) as Proposal;
    return { id: created.id, lineIds: proposal.lines.map((l) => l.id) };
  }

  async function send(id: string): Promise<string> {
    const res = await call("POST", `/api/proposals/${id}/send`);
    expect(res.status).toBe(201);
    return ((await res.json()) as { token: string }).token;
  }

  async function read(id: string): Promise<Proposal> {
    return (await (await call("GET", `/api/proposals/${id}`)).json()) as Proposal;
  }

  async function sign(token: string, contentHash: string): Promise<Response> {
    return call(
      "POST",
      `/api/public/proposals/${token}/sign`,
      { signerName: "Alice", signerEmail: "alice@client.test", consent: true, contentHash },
      "",
    );
  }

  const WRITES: [string, (p: Prepared) => Promise<Response>][] = [
    ["titre et corps", (p) => call("PATCH", `/api/proposals/${p.id}`, { title: "Autre", bodyJson: DOC })],
    ["ajout de ligne", (p) => call("POST", `/api/proposals/${p.id}/lines`, { description: "X", quantity: 1, unitPrice: 8000, position: 2 })],
    ["modification de ligne", (p) => call("PATCH", `/api/proposals/${p.id}/lines/${p.lineIds[0]}`, { unitPrice: 8000 })],
    ["ordre des lignes", (p) => call("PATCH", `/api/proposals/${p.id}/lines/reorder`, { orderedIds: [...p.lineIds].reverse() })],
    ["suppression de ligne", (p) => call("DELETE", `/api/proposals/${p.id}/lines/${p.lineIds[0]}`)],
    ["suppression", (p) => call("DELETE", `/api/proposals/${p.id}`)],
  ];

  beforeAll(async () => {
    app = await bootTestApp();
    cookie = await signup("lock-a");
    otherCookie = await signup("lock-b");
    const contact = (await (await call("POST", "/api/contacts", { name: "Client", email: "client@x.test" })).json()) as { id: string };
    dealId = ((await (await call("POST", "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string }).id;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it.each(WRITES)("DRAFT : %s acceptée", async (_name, write) => {
    const proposal = await prepared();
    expect((await write(proposal)).ok).toBe(true);
  });

  it.each(WRITES)("SENT : %s refusée (409), contenu inchangé", async (_name, write) => {
    const proposal = await prepared();
    await send(proposal.id);
    const before = await read(proposal.id);
    expect((await write(proposal)).status).toBe(409);
    expect(await read(proposal.id)).toEqual(before);
  });

  it.each(WRITES)("SIGNED : %s refusée (409), contenu inchangé", async (_name, write) => {
    const proposal = await prepared();
    await send(proposal.id);
    await app.basePrisma.proposal.update({ where: { id: proposal.id }, data: { status: "SIGNED", signedAt: new Date() } });
    const before = await read(proposal.id);
    expect((await write(proposal)).status).toBe(409);
    expect(await read(proposal.id)).toEqual(before);
  });

  it("rouvrir une proposition envoyée : brouillon modifiable, ancien lien annulé, nouvel envoi avec un autre lien", async () => {
    const proposal = await prepared();
    const oldToken = await send(proposal.id);
    const oldHash = await contentHashOf(app.baseUrl, oldToken);

    expect((await call("POST", `/api/proposals/${proposal.id}/reopen`)).status).toBe(201);
    expect((await read(proposal.id)).status).toBe("DRAFT");
    expect((await call("GET", `/api/public/proposals/${oldToken}`, undefined, "")).status).toBe(404);
    expect((await sign(oldToken, oldHash)).status).toBe(404);
    expect((await call("PATCH", `/api/proposals/${proposal.id}`, { title: "Corrigé" })).status).toBe(200);

    const newToken = await send(proposal.id);
    expect(newToken).not.toBe(oldToken);
    expect(await contentHashOf(app.baseUrl, newToken)).not.toBe(oldHash);
  });

  it("rouvrir est refusé pour un brouillon, une proposition signée et une autre organisation", async () => {
    const proposal = await prepared();
    expect((await call("POST", `/api/proposals/${proposal.id}/reopen`)).status).toBe(409);
    await send(proposal.id);
    expect((await call("POST", `/api/proposals/${proposal.id}/reopen`, undefined, otherCookie)).status).toBe(404);
    await app.basePrisma.proposal.update({ where: { id: proposal.id }, data: { status: "SIGNED" } });
    expect((await call("POST", `/api/proposals/${proposal.id}/reopen`)).status).toBe(409);
  });

  it("signer un contenu qui a changé depuis l'affichage : 409, rien n'est signé", async () => {
    const proposal = await prepared();
    const token = await send(proposal.id);
    const shown = await contentHashOf(app.baseUrl, token);
    await app.basePrisma.quoteLine.update({ where: { id: proposal.lineIds[0] }, data: { unitPrice: 8000 } });

    const res = await sign(token, shown);
    expect(res.status).toBe(409);
    expect((await read(proposal.id)).status).toBe("SENT");
    expect(await app.basePrisma.signature.count({ where: { proposalId: proposal.id } })).toBe(0);
  });

  it("signer sans empreinte : 400", async () => {
    const proposal = await prepared();
    const token = await send(proposal.id);
    const res = await call(
      "POST",
      `/api/public/proposals/${token}/sign`,
      { signerName: "Alice", signerEmail: "alice@client.test", consent: true },
      "",
    );
    expect(res.status).toBe(400);
  });
});
