import { ForbiddenException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Matrice du garde « rôle du créateur de la clé » sur CHAQUE route /api/v1 authentifiée par clé (INT-01, décision
// d'Anis du 2026-12-07). Test unitaire sans Docker : les contrôleurs sont construits avec de faux services et la
// lecture du rôle est un faux. Un refus doit survenir avant tout appel de service (aucun oracle d'existence).
//
// Règles : ex-membre refusé partout ; lecteur : lectures permises, écritures refusées ; clé historique (sans
// utilisateur) : lectures permises, TOUTES les écritures refusées ; membre : tout passe.

vi.mock("../rbac/member-role", () => ({ getMemberRole: vi.fn() }));
// Better Auth ouvre un pool Postgres et lit l'environnement à l'import : inutile ici.
vi.mock("@nolvi/auth", () => ({ auth: {} }));
// Le client de base de données exige DATABASE_URL à l'import ; aucune connexion n'est ouverte ici.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
});

import { getMemberRole } from "../rbac/member-role";
import { WebhookController } from "../webhooks/webhook.controller";
import { V1ContactsController } from "./v1-contacts.controller";
import { V1DealsController } from "./v1-deals.controller";
import { V1InvoicesController } from "./v1-invoices.controller";
import { V1ProjectsController } from "./v1-projects.controller";
import { V1ProposalsController } from "./v1-proposals.controller";
import { V1TimeEntriesController } from "./v1-time-entries.controller";

const getRole = vi.mocked(getMemberRole);
const ORG = "org-1";
const USER = "user-1";
const ID = "11111111-1111-4111-8111-111111111111";
const PAGE = { page: 1, limit: 20 };

// Faux service : toute méthode répond une valeur inoffensive (un tableau qui porte aussi items/total) et est tracée.
function fakeService(calls: string[]): object {
  const benign = Object.assign([], { items: [], total: 0, lines: [] });
  return new Proxy(
    {},
    {
      get: (_target, name: string) => async () => {
        calls.push(name);
        return benign;
      },
    },
  );
}

type Controllers = Record<string, object>;

// Les contrôleurs reçoivent trois faux services : les constructeurs qui en attendent moins ignorent les autres.
function build(calls: string[]): Controllers {
  const make = (Controller: unknown): object =>
    new (Controller as new (...services: object[]) => object)(fakeService(calls), fakeService(calls), fakeService(calls));
  return {
    contacts: make(V1ContactsController),
    deals: make(V1DealsController),
    projects: make(V1ProjectsController),
    proposals: make(V1ProposalsController),
    invoices: make(V1InvoicesController),
    timeEntries: make(V1TimeEntriesController),
    webhooks: make(WebhookController),
  };
}

interface Route {
  label: string;
  ctrl: string;
  method: string;
  write: boolean;
  args: (creator: string | null) => unknown[];
}

const status = { status: vi.fn() };
const PUSH = { name: "N", email: "n@x.test" };
const DEAL_PATCH = { title: "T" };
const ENTRY = { projectId: ID, date: "2026-01-02", durationMinutes: 30, description: "d" };

const ROUTES: Route[] = [
  { label: "GET /contacts", ctrl: "contacts", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }] },
  { label: "GET /contacts/:id", ctrl: "contacts", method: "detail", write: false, args: (u) => [ORG, u, ID] },
  { label: "POST /contacts", ctrl: "contacts", method: "push", write: true, args: (u) => [ORG, u, PUSH, status] },
  { label: "GET /deals", ctrl: "deals", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }] },
  { label: "GET /deals/:id", ctrl: "deals", method: "detail", write: false, args: (u) => [ORG, u, ID] },
  { label: "POST /deals", ctrl: "deals", method: "create", write: true, args: (u) => [ORG, u, { title: "T" }] },
  { label: "PATCH /deals/:id", ctrl: "deals", method: "update", write: true, args: (u) => [ORG, u, ID, DEAL_PATCH] },
  { label: "GET /projects", ctrl: "projects", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }] },
  { label: "GET /projects/:id", ctrl: "projects", method: "detail", write: false, args: (u) => [ORG, u, ID] },
  { label: "GET /proposals", ctrl: "proposals", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }] },
  { label: "GET /proposals/:id", ctrl: "proposals", method: "detail", write: false, args: (u) => [ORG, u, ID] },
  { label: "POST /proposals", ctrl: "proposals", method: "create", write: true, args: (u) => [ORG, u, { dealId: ID, title: "T" }] },
  { label: "GET /invoices", ctrl: "invoices", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }] },
  { label: "GET /invoices/:id", ctrl: "invoices", method: "detail", write: false, args: (u) => [ORG, u, ID] },
  { label: "GET /time-entries", ctrl: "timeEntries", method: "list", write: false, args: (u) => [ORG, u, { ...PAGE }, {}] },
  { label: "POST /time-entries", ctrl: "timeEntries", method: "create", write: true, args: (u) => [ORG, u, ENTRY] },
  { label: "GET /webhooks", ctrl: "webhooks", method: "list", write: false, args: (u) => [ORG, u] },
  { label: "GET /webhooks/deliveries", ctrl: "webhooks", method: "deliveries", write: false, args: (u) => [ORG, u] },
  { label: "POST /webhooks", ctrl: "webhooks", method: "create", write: true, args: (u) => [ORG, u, { url: "https://x.test", events: [] }] },
  { label: "PATCH /webhooks/:id", ctrl: "webhooks", method: "toggle", write: true, args: (u) => [ORG, u, ID, { active: true }] },
  { label: "DELETE /webhooks/:id", ctrl: "webhooks", method: "remove", write: true, args: (u) => [ORG, u, ID] },
  { label: "POST /webhooks/deliveries/:id/replay", ctrl: "webhooks", method: "replay", write: true, args: (u) => [ORG, u, ID] },
];

async function run(route: Route, creator: string | null): Promise<{ error: unknown; calls: string[] }> {
  const calls: string[] = [];
  const controller = build(calls)[route.ctrl] as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const error = await controller[route.method](...route.args(creator)).then(
    () => null,
    (e: unknown) => e,
  );
  return { error, calls };
}

function i18nKeyOf(error: unknown): string | undefined {
  return (error as ForbiddenException).getResponse
    ? ((error as ForbiddenException).getResponse() as { i18nKey?: string }).i18nKey
    : undefined;
}

describe("garde du rôle du créateur sur toutes les routes /api/v1", () => {
  beforeEach(() => {
    getRole.mockReset();
  });

  describe.each(ROUTES)("$label", (route) => {
    it("créateur ex-membre : 403 creator_not_member, aucun service appelé", async () => {
      getRole.mockResolvedValue(null);

      const { error, calls } = await run(route, USER);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect(i18nKeyOf(error)).toBe("api.v1.creator_not_member");
      expect(calls).toEqual([]);
    });

    it(
      route.write
        ? "créateur lecteur : 403 viewer_creator, aucun service appelé"
        : "créateur lecteur : la lecture est permise",
      async () => {
        getRole.mockResolvedValue("viewer");

        const { error, calls } = await run(route, USER);

        if (route.write) {
          expect(error).toBeInstanceOf(ForbiddenException);
          expect(i18nKeyOf(error)).toBe("api.v1.viewer_creator");
          expect(calls).toEqual([]);
        } else {
          expect(error).not.toBeInstanceOf(ForbiddenException);
        }
      },
    );

    it(
      route.write
        ? "clé historique : 403 legacy_key_no_user, aucun service appelé"
        : "clé historique : la lecture est permise",
      async () => {
        const { error, calls } = await run(route, null);

        if (route.write) {
          expect(error).toBeInstanceOf(ForbiddenException);
          expect(i18nKeyOf(error)).toBe("api.v1.legacy_key_no_user");
          expect(calls).toEqual([]);
        } else {
          expect(error).not.toBeInstanceOf(ForbiddenException);
        }
      },
    );

    it("créateur membre : permis", async () => {
      getRole.mockResolvedValue("member");

      const { error } = await run(route, USER);

      expect(error).not.toBeInstanceOf(ForbiddenException);
    });
  });
});
