import { afterAll, beforeAll, describe, expect, it } from "vitest";
import frApi from "../i18n/fr/api.json";
import { bootTestApp } from "../test-app";
import { createMcpApiKey, createTestOrg } from "../test-helpers/mcp-client";
import { addMember, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e INT-01 : matrice du rôle du créateur sur CHAQUE route /api/v1 authentifiée par clé (Postgres réel).
//
// Décision d'Anis du 2026-12-07 : un ex-membre est refusé (403) partout ; un lecteur lit mais n'écrit pas ; une clé
// historique (sans utilisateur) lit mais n'écrit pas ; un membre passe. Le refus survient avant toute lecture, donc les
// identifiants de la table n'ont pas besoin d'exister : une route permise répond autre chose que 403 (200 ou 404).
// Les corps d'écriture sont valides, sinon le ValidationPipe répondrait 400 avant le garde.

const UNKNOWN = "11111111-1111-4111-8111-111111111111";

interface Route {
  label: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  write: boolean;
}

const ROUTES: Route[] = [
  { label: "GET /contacts", method: "GET", path: "/api/v1/contacts", write: false },
  { label: "GET /contacts/:id", method: "GET", path: `/api/v1/contacts/${UNKNOWN}`, write: false },
  { label: "POST /contacts", method: "POST", path: "/api/v1/contacts", body: { name: "Lead", email: "lead@matrix.test" }, write: true },
  { label: "GET /deals", method: "GET", path: "/api/v1/deals", write: false },
  { label: "GET /deals/:id", method: "GET", path: `/api/v1/deals/${UNKNOWN}`, write: false },
  { label: "POST /deals", method: "POST", path: "/api/v1/deals", body: { title: "Deal", contactId: UNKNOWN, status: "LEAD" }, write: true },
  { label: "PATCH /deals/:id", method: "PATCH", path: `/api/v1/deals/${UNKNOWN}`, body: { title: "Deal 2" }, write: true },
  { label: "GET /projects", method: "GET", path: "/api/v1/projects", write: false },
  { label: "GET /projects/:id", method: "GET", path: `/api/v1/projects/${UNKNOWN}`, write: false },
  { label: "GET /proposals", method: "GET", path: "/api/v1/proposals", write: false },
  { label: "GET /proposals/:id", method: "GET", path: `/api/v1/proposals/${UNKNOWN}`, write: false },
  {
    label: "POST /proposals",
    method: "POST",
    path: "/api/v1/proposals",
    body: { dealId: UNKNOWN, title: "Offre", bodyJson: { type: "doc", content: [] } },
    write: true,
  },
  { label: "GET /invoices", method: "GET", path: "/api/v1/invoices", write: false },
  { label: "GET /invoices/:id", method: "GET", path: `/api/v1/invoices/${UNKNOWN}`, write: false },
  { label: "GET /time-entries", method: "GET", path: "/api/v1/time-entries", write: false },
  {
    label: "POST /time-entries",
    method: "POST",
    path: "/api/v1/time-entries",
    body: { projectId: UNKNOWN, date: "2026-01-02", durationMinutes: 30, description: "Travail" },
    write: true,
  },
  { label: "GET /webhooks", method: "GET", path: "/api/v1/webhooks", write: false },
  { label: "GET /webhooks/deliveries", method: "GET", path: "/api/v1/webhooks/deliveries", write: false },
  {
    label: "POST /webhooks",
    method: "POST",
    path: "/api/v1/webhooks",
    body: { url: "https://hooks.matrix.test/in", events: ["deal.created"] },
    write: true,
  },
  { label: "PATCH /webhooks/:id", method: "PATCH", path: `/api/v1/webhooks/${UNKNOWN}`, body: { active: false }, write: true },
  { label: "DELETE /webhooks/:id", method: "DELETE", path: `/api/v1/webhooks/${UNKNOWN}`, write: true },
  { label: "POST /webhooks/deliveries/:id/replay", method: "POST", path: `/api/v1/webhooks/deliveries/${UNKNOWN}/replay`, write: true },
];

interface ErrorBody {
  success: boolean;
  error?: { code: string; message: string };
}

describe("e2e matrice du rôle du créateur de la clé sur /api/v1 (INT-01 — Postgres réel)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  const keys: Record<"member" | "viewer" | "legacy" | "leaver", string> = { member: "", viewer: "", legacy: "", leaver: "" };

  async function call(route: Route, key: string): Promise<Response> {
    return fetch(`${app.baseUrl}${route.path}`, {
      method: route.method,
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: route.body === undefined ? undefined : JSON.stringify(route.body),
    });
  }

  beforeAll(async () => {
    // Une requête par route et par clé : la limite par défaut suffit, relevée par prudence.
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();
    owner = await signup(app, "matrix-owner");
    orgId = await createTestOrg(app, owner.cookie, "MatrixOrg");

    const member = await signup(app, "matrix-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    keys.member = (await createMcpApiKey(app, orgId, member.userId)).key;

    const viewer = await signup(app, "matrix-viewer");
    await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
    keys.viewer = (await createMcpApiKey(app, orgId, viewer.userId)).key;

    keys.legacy = (await createMcpApiKey(app, orgId, null)).key;

    const leaver = await signup(app, "matrix-leaver");
    await addMember(app, owner.cookie, orgId, leaver.userId, "member");
    keys.leaver = (await createMcpApiKey(app, orgId, leaver.userId)).key;
    await app.basePrisma.$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgId} AND "userId" = ${leaver.userId}`;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe.each(ROUTES)("$label", (route) => {
    it("clé d'un ex-membre : 403 avec le message creator_not_member", async () => {
      const res = await call(route, keys.leaver);

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorBody;
      expect(body.error?.code).toBe("forbidden");
      expect(body.error?.message).toBe(frApi.v1.creator_not_member);
    });

    it(route.write ? "clé d'un lecteur : 403 viewer_creator" : "clé d'un lecteur : la lecture est permise", async () => {
      const res = await call(route, keys.viewer);

      if (route.write) {
        expect(res.status).toBe(403);
        expect(((await res.json()) as ErrorBody).error?.message).toBe(frApi.v1.viewer_creator);
      } else {
        expect(res.status).not.toBe(403);
        expect(res.status).toBeLessThan(500);
      }
    });

    it(route.write ? "clé historique : 403 legacy_key_no_user" : "clé historique : la lecture est permise", async () => {
      const res = await call(route, keys.legacy);

      if (route.write) {
        expect(res.status).toBe(403);
        expect(((await res.json()) as ErrorBody).error?.message).toBe(frApi.v1.legacy_key_no_user);
      } else {
        expect(res.status).not.toBe(403);
        expect(res.status).toBeLessThan(500);
      }
    });

    // Un identifiant inconnu dans une écriture peut finir en 4xx ou en refus du domaine : seul le 403 du garde compte ici.
    it("clé d'un membre : jamais 403", async () => {
      const res = await call(route, keys.member);

      expect(res.status).not.toBe(403);
    });
  });
});
