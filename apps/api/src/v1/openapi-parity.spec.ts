import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { createMcpApiKey, createTestOrg } from "../test-helpers/mcp-client";
import { seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { WEBHOOK_EVENTS } from "../webhooks/webhook-events";

// Parité entre les routes /api/v1 réellement montées et docs/api/openapi.v1.json (INT-05, côté vérification).
//
// Les routes sont lues dans les métadonnées Nest de l'application démarrée (ModulesContainer), pas dans le texte des
// contrôleurs : une route ajoutée n'importe où sous /api/v1, dans n'importe quel module, sans entrée dans la spec,
// fait échouer le test ; une entrée de spec sans route aussi. Le contrôleur de session `api/settings/api-keys`, que
// V1Module porte aussi, est exclu par le filtre sur /api/v1/.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SPEC_FILE = resolve(ROOT, "docs/api/openapi.v1.json");
const V1_PREFIX = "/api/v1/";
const HTTP_METHODS = ["get", "put", "post", "delete", "patch"] as const;
const METHOD_NAMES: Partial<Record<number, string>> = {
  [RequestMethod.GET]: "GET",
  [RequestMethod.POST]: "POST",
  [RequestMethod.PUT]: "PUT",
  [RequestMethod.DELETE]: "DELETE",
  [RequestMethod.PATCH]: "PATCH",
};

// "GET /api/v1/deals/{id}" : méthode, puis chemin sans barre finale, `:id` écrit `{id}` comme dans OpenAPI.
export function normaliseRoute(method: number, controllerPath: string, methodPath: string): string {
  const path = `/${[controllerPath, methodPath].join("/").split("/").filter(Boolean).join("/")}`;
  return `${METHOD_NAMES[method] ?? `METHOD_${method}`} ${path.replace(/:(\w+)/g, "{$1}")}`;
}

// Nest accepte une chaîne ou un tableau de chaînes pour le chemin d'un contrôleur comme d'une méthode.
export function expandRoutes(
  method: number,
  controllerPath: string | string[] | undefined,
  methodPath: string | string[] | undefined,
): string[] {
  const bases = ([] as string[]).concat(controllerPath ?? "");
  const leaves = ([] as string[]).concat(methodPath ?? "/");
  return bases.flatMap((base) => leaves.map((leaf) => normaliseRoute(method, base, leaf)));
}

export function nestV1Routes(app: { get: (token: unknown, options?: object) => unknown }): string[] {
  const modules = app.get(ModulesContainer, { strict: false }) as ModulesContainer;
  const routes = new Set<string>();
  for (const mod of modules.values()) {
    for (const wrapper of mod.controllers.values()) {
      const controller = wrapper.metatype;
      if (!controller) continue;
      const controllerPath = Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined;
      for (const key of Object.getOwnPropertyNames(controller.prototype)) {
        if (key === "constructor") continue;
        const handler = (controller.prototype as Record<string, unknown>)[key];
        if (typeof handler !== "function") continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (method === undefined) continue;
        const methodPath = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        for (const route of expandRoutes(method, controllerPath, methodPath)) routes.add(route);
      }
    }
  }
  return [...routes].filter((route) => route.split(" ")[1].startsWith(V1_PREFIX)).sort();
}

interface SpecDoc {
  paths?: Record<string, Partial<Record<(typeof HTTP_METHODS)[number], unknown>>>;
}

export function specRoutes(doc: SpecDoc): string[] {
  const routes: string[] = [];
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      if (item[method]) routes.push(`${method.toUpperCase()} /${path.split("/").filter(Boolean).join("/")}`);
    }
  }
  return routes.sort();
}

// Les deux sens, séparés : une route sans entrée de spec, une entrée de spec sans route.
export function diffRoutes(nest: string[], spec: string[]): { missingFromSpec: string[]; unknownInSpec: string[] } {
  return {
    missingFromSpec: nest.filter((route) => !spec.includes(route)),
    unknownInSpec: spec.filter((route) => !nest.includes(route)),
  };
}

const readSpec = (): SpecDoc => JSON.parse(readFileSync(SPEC_FILE, "utf8")) as SpecDoc;

// --- Forme des réponses : les clés vivantes d'une route contre le schéma documenté ---------------------------------

interface OpenApiSchema {
  $ref?: string;
  allOf?: OpenApiSchema[];
  type?: string | string[];
  properties?: Record<string, OpenApiSchema>;
  required?: string[];
  items?: OpenApiSchema;
  enum?: unknown[];
}

interface ShapeDoc {
  paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: OpenApiSchema }> }> }>>;
  components?: { schemas?: Record<string, OpenApiSchema> };
}

const SCHEMA_REF_PREFIX = "#/components/schemas/";

// Déplie $ref et allOf en un seul schéma objet : propriétés fusionnées (la dernière gagne), required réunis.
export function resolveSchema(doc: ShapeDoc, schema: OpenApiSchema): OpenApiSchema {
  if (schema.$ref) {
    const target = doc.components?.schemas?.[schema.$ref.replace(SCHEMA_REF_PREFIX, "")];
    if (!target) throw new Error(`$ref introuvable : ${schema.$ref}`);
    return resolveSchema(doc, target);
  }
  const parts = [...(schema.allOf ?? []).map((part) => resolveSchema(doc, part)), { ...schema, allOf: undefined }];
  const merged: OpenApiSchema = {};
  for (const part of parts) {
    if (part.properties) merged.properties = { ...merged.properties, ...part.properties };
    if (part.required) merged.required = [...(merged.required ?? []), ...part.required];
    if (part.type) merged.type = part.type;
    if (part.items) merged.items = part.items;
  }
  return merged;
}

function isArraySchema(schema: OpenApiSchema): boolean {
  return schema.type === "array" || (Array.isArray(schema.type) && schema.type.includes("array"));
}

const isEnvelopeSchema = (schema: OpenApiSchema): boolean => Boolean(schema.properties?.success && schema.properties.data);

// Schéma d'un élément de données documenté pour `method route` et le statut `status` : la charge utile de l'enveloppe
// quand il y en a une, sinon la réponse brute des routes webhook ; l'élément d'un tableau quand c'est une liste.
export function documentedItemSchema(doc: ShapeDoc, route: string, method: string, status: number): OpenApiSchema {
  const schema = doc.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.["application/json"]?.schema;
  if (!schema) throw new Error(`aucune réponse JSON ${status} documentée pour ${method} ${route}`);
  let root = resolveSchema(doc, schema);
  if (isEnvelopeSchema(root)) root = resolveSchema(doc, root.properties!.data);
  if (isArraySchema(root)) root = resolveSchema(doc, root.items ?? {});
  return root;
}

export interface ShapeDiff {
  undocumented: string[];
  missingRequired: string[];
}

// Deux règles : toute clé vivante est une propriété documentée ; toute propriété `required` est présente en vivant.
// Une propriété facultative absente du vivant (omise quand elle vaut undefined) n'est pas une erreur.
export function shapeDiff(schema: OpenApiSchema, live: Record<string, unknown>): ShapeDiff {
  const documented = Object.keys(schema.properties ?? {});
  return {
    undocumented: Object.keys(live).filter((key) => !documented.includes(key)),
    missingRequired: (schema.required ?? []).filter((key) => !(key in live)),
  };
}

// Données vivantes d'une réponse : celles de l'enveloppe { success, data } ou le corps brut, toujours en liste d'éléments.
export function liveItems(body: unknown): Array<Record<string, unknown>> {
  const payload = body !== null && typeof body === "object" && "success" in body && "data" in body ? (body as { data: unknown }).data : body;
  return (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
}

describe("règles de forme sur des contre-exemples en mémoire (sans démarrage)", () => {
  const doc: ShapeDoc = {
    paths: {
      "/things": {
        get: {
          responses: {
            "200": {
              content: {
                "application/json": {
                  schema: { allOf: [{ $ref: "#/components/schemas/Env" }, { type: "object", properties: { data: { type: "array", items: { $ref: "#/components/schemas/Thing" } } } }] },
                },
              },
            },
          },
        },
      },
      "/raw": { get: { responses: { "200": { content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Thing" } } } } } } } },
    },
    components: {
      schemas: {
        Env: { type: "object", required: ["success", "data"], properties: { success: {}, data: {} } },
        Thing: { type: "object", required: ["id", "name"], properties: { id: { type: "string" }, name: { type: "string" }, note: { type: "string" } } },
      },
    },
  };

  it("déplie l'enveloppe et l'élément de liste, et la réponse brute d'une route webhook", () => {
    expect(Object.keys(documentedItemSchema(doc, "/things", "GET", 200).properties ?? {})).toEqual(["id", "name", "note"]);
    expect(Object.keys(documentedItemSchema(doc, "/raw", "GET", 200).properties ?? {})).toEqual(["id", "name", "note"]);
  });

  it("une clé vivante non documentée et une propriété requise absente sont signalées, une facultative absente non", () => {
    const schema = documentedItemSchema(doc, "/things", "GET", 200);
    expect(shapeDiff(schema, { id: "1", name: "a" })).toEqual({ undocumented: [], missingRequired: [] });
    expect(shapeDiff(schema, { id: "1", name: "a", hourlyRate: "80" })).toEqual({ undocumented: ["hourlyRate"], missingRequired: [] });
    expect(shapeDiff(schema, { id: "1" })).toEqual({ undocumented: [], missingRequired: ["name"] });
  });

  it("une réponse sans schéma documenté fait échouer, une charge utile vide aussi", () => {
    expect(() => documentedItemSchema(doc, "/things", "GET", 201)).toThrow(/aucune réponse JSON 201/);
    expect(shapeDiff(resolveSchema(doc, {}), { id: "1" }).undocumented).toEqual(["id"]);
  });

  it("liveItems lit l'enveloppe, le corps brut et un objet seul", () => {
    expect(liveItems({ success: true, data: [{ a: 1 }], meta: {} })).toEqual([{ a: 1 }]);
    expect(liveItems([{ a: 1 }, { a: 2 }])).toHaveLength(2);
    expect(liveItems({ success: true, data: { a: 1 } })).toEqual([{ a: 1 }]);
  });
});

describe("normalisation des routes (sans démarrage)", () => {
  it("écrit :id en {id} et joint contrôleur et méthode", () => {
    expect(normaliseRoute(RequestMethod.GET, "api/v1/deals", ":id")).toBe("GET /api/v1/deals/{id}");
    expect(normaliseRoute(RequestMethod.PATCH, "api/v1/deals", ":id")).toBe("PATCH /api/v1/deals/{id}");
  });

  it("un chemin de méthode vide ou \"/\" donne le chemin du contrôleur", () => {
    expect(normaliseRoute(RequestMethod.GET, "api/v1/contacts", "")).toBe("GET /api/v1/contacts");
    expect(normaliseRoute(RequestMethod.POST, "api/v1/contacts", "/")).toBe("POST /api/v1/contacts");
  });

  it("retire les barres finales et les barres doubles", () => {
    expect(normaliseRoute(RequestMethod.GET, "/api/v1/deals/", "/:id/")).toBe("GET /api/v1/deals/{id}");
  });

  it("un tableau de chemins de contrôleur donne une route par élément", () => {
    expect(expandRoutes(RequestMethod.GET, ["api/v1/a", "api/v1/b"], ":id")).toEqual([
      "GET /api/v1/a/{id}",
      "GET /api/v1/b/{id}",
    ]);
  });

  it("un tableau de chemins de méthode donne une route par élément, sans chemin de méthode on lit \"/\"", () => {
    expect(expandRoutes(RequestMethod.POST, "api/v1/x", ["one", "two"])).toEqual(["POST /api/v1/x/one", "POST /api/v1/x/two"]);
    expect(expandRoutes(RequestMethod.GET, "api/v1/x", undefined)).toEqual(["GET /api/v1/x"]);
  });

  it("une route sans entrée de spec et une entrée sans route sont signalées chacune dans leur sens", () => {
    const nest = ["GET /api/v1/a", "POST /api/v1/a"];
    const spec = ["GET /api/v1/a", "DELETE /api/v1/a"];
    expect(diffRoutes(nest, spec)).toEqual({ missingFromSpec: ["POST /api/v1/a"], unknownInSpec: ["DELETE /api/v1/a"] });
    expect(diffRoutes(nest, nest)).toEqual({ missingFromSpec: [], unknownInSpec: [] });
  });
});

describe("parité des routes et forme des réponses de la spec OpenAPI (Postgres réel)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let key: string;
  let nest: string[];
  let contactId: string;
  let dealId: string;
  let projectId: string;
  let proposalId: string;
  let webhookId: string;
  let invoiceId: string;

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const res = await fetch(`${app.baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  // Appelle la route, vérifie le statut puis compare chaque élément vivant au schéma documenté pour ce statut.
  async function probe(
    method: string,
    template: string,
    path: string,
    status: number,
    body?: unknown,
  ): Promise<{ failures: string[]; items: Array<Record<string, unknown>> }> {
    const res = await call(method, path, body);
    expect(res.status, `${method} ${path} : ${JSON.stringify(res.json)}`).toBe(status);
    const schema = documentedItemSchema(readSpec() as unknown as ShapeDoc, template, method, status);
    const items = liveItems(res.json);
    const failures = items.flatMap((item) => {
      const diff = shapeDiff(schema, item);
      return [
        ...diff.undocumented.map((name) => `${method} ${template} ${status} : clé vivante non documentée "${name}"`),
        ...diff.missingRequired.map((name) => `${method} ${template} ${status} : propriété requise absente du vivant "${name}"`),
      ];
    });
    return { failures, items };
  }

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();
    nest = nestV1Routes(app._nestApp);

    owner = await signup(app, "parity-owner");
    orgId = await createTestOrg(app, owner.cookie, "ParityOrg");
    projectId = await seedProject(app, owner.cookie);
    const project = await app.basePrisma.project.findFirstOrThrow({ where: { id: projectId } });
    dealId = project.dealId;
    const deal = await app.basePrisma.deal.findFirstOrThrow({ where: { id: dealId } });
    contactId = deal.contactId;
    const proposal = await app.basePrisma.proposal.findFirstOrThrow({ where: { dealId } });
    proposalId = proposal.id;
    key = (await createMcpApiKey(app, orgId, owner.userId)).key;

    const created = await call("POST", "/api/v1/webhooks", { url: "https://example.test/hook", events: ["deal.created"] });
    webhookId = (created.json as { id: string }).id;
    await app.basePrisma.webhookDelivery.create({
      data: { webhookEndpointId: webhookId, event: "deal.created", payload: { dealId }, status: "DELIVERED", responseCode: 200, attemptCount: 1, deliveredAt: new Date() },
    });
    await app.basePrisma.webhookDelivery.create({ data: { webhookEndpointId: webhookId, event: "deal.created", payload: { dealId }, status: "PENDING" } });

    // Un brouillon de facture et une saisie de temps du créateur de la clé, pour lire les routes factures et temps.
    await seedIssuableIdentity(app, orgId);
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        clientOrgId: await createIssuableClient(app, orgId),
        dueDate: "2035-01-01T00:00:00.000Z",
        freeLines: [{ sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 }],
      }),
    });
    expect(draft.status).toBe(201);
    invoiceId = ((await draft.json()) as { id: string }).id;
    await app.basePrisma.timeEntry.create({
      data: {
        orgId,
        projectId,
        userId: owner.userId,
        date: new Date("2026-04-06T00:00:00.000Z"),
        durationMinutes: 30,
        hourlyRate: "80",
        status: "DRAFT",
        description: "saisie parité",
      },
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("parité des routes", () => {
    it("l'énumération contient les routes attendues et rien sous /api/settings", () => {
      expect(nest).toEqual(
        expect.arrayContaining([
          "PATCH /api/v1/deals/{id}",
          "GET /api/v1/time-entries",
          "POST /api/v1/webhooks/deliveries/{id}/replay",
          "GET /api/v1/openapi.json",
        ]),
      );
      expect(nest.some((route) => route.includes("/api/settings"))).toBe(false);
      expect(nest.every((route) => route.split(" ")[1].startsWith(V1_PREFIX))).toBe(true);
    });

    it("chaque route montée sous /api/v1 est décrite dans la spec", () => {
      expect(diffRoutes(nest, specRoutes(readSpec())).missingFromSpec).toEqual([]);
    });

    it("chaque opération de la spec correspond à une route montée", () => {
      expect(diffRoutes(nest, specRoutes(readSpec())).unknownInSpec).toEqual([]);
    });
  });

  describe("forme des réponses CRM, projets, propositions et webhooks", () => {
    it("contacts : liste, détail, création et contact déjà connu", async () => {
      const failures = [
        ...(await probe("GET", "/api/v1/contacts", "/api/v1/contacts", 200)).failures,
        ...(await probe("GET", "/api/v1/contacts/{id}", `/api/v1/contacts/${contactId}`, 200)).failures,
        ...(await probe("POST", "/api/v1/contacts", "/api/v1/contacts", 201, { name: "Lead Parité", email: "lead.parite@example.test" })).failures,
        ...(await probe("POST", "/api/v1/contacts", "/api/v1/contacts", 200, { name: "Lead Parité", email: "lead.parite@example.test" })).failures,
      ];
      expect(failures).toEqual([]);
    });

    it("deals : liste, détail, création et modification", async () => {
      const failures = [
        ...(await probe("GET", "/api/v1/deals", "/api/v1/deals", 200)).failures,
        ...(await probe("GET", "/api/v1/deals/{id}", `/api/v1/deals/${dealId}`, 200)).failures,
        ...(await probe("POST", "/api/v1/deals", "/api/v1/deals", 201, { title: "Deal parité", contactId, status: "LEAD", amount: 1500 })).failures,
        ...(await probe("PATCH", "/api/v1/deals/{id}", `/api/v1/deals/${dealId}`, 200, { title: "Deal parité modifié", amount: null })).failures,
      ];
      expect(failures).toEqual([]);
    });

    it("projets : liste et détail", async () => {
      const list = await probe("GET", "/api/v1/projects", "/api/v1/projects", 200);
      const detail = await probe("GET", "/api/v1/projects/{id}", `/api/v1/projects/${projectId}`, 200);
      expect(list.items.length).toBeGreaterThan(0);
      expect([...list.failures, ...detail.failures]).toEqual([]);
    });

    it("propositions : liste, détail et création", async () => {
      const list = await probe("GET", "/api/v1/proposals", "/api/v1/proposals", 200);
      const detail = await probe("GET", "/api/v1/proposals/{id}", `/api/v1/proposals/${proposalId}`, 200);
      const created = await probe("POST", "/api/v1/proposals", "/api/v1/proposals", 201, {
        dealId,
        title: "Proposition parité",
        bodyJson: { type: "doc", content: [] },
      });
      expect(list.items.length).toBeGreaterThan(0);
      expect([...list.failures, ...detail.failures, ...created.failures]).toEqual([]);
    });

    it("webhooks : liste, livraisons et création (secret une seule fois)", async () => {
      const list = await probe("GET", "/api/v1/webhooks", "/api/v1/webhooks", 200);
      const deliveries = await probe("GET", "/api/v1/webhooks/deliveries", "/api/v1/webhooks/deliveries", 200);
      const created = await probe("POST", "/api/v1/webhooks", "/api/v1/webhooks", 201, {
        url: "https://example.test/other",
        events: ["proposal.signed"],
      });
      expect(list.items.length).toBeGreaterThan(0);
      expect(deliveries.items).toHaveLength(2);
      expect([...list.failures, ...deliveries.failures, ...created.failures]).toEqual([]);
      expect(list.items.every((item) => !("secret" in item))).toBe(true);
      expect(created.items[0]).toHaveProperty("secret");
    });

    it("la spec documente le secret à la création seulement et les quatre événements", () => {
      const doc = readSpec() as unknown as ShapeDoc;
      const createdProps = Object.keys(documentedItemSchema(doc, "/api/v1/webhooks", "POST", 201).properties ?? {});
      const listProps = Object.keys(documentedItemSchema(doc, "/api/v1/webhooks", "GET", 200).properties ?? {});
      expect(createdProps).toContain("secret");
      expect(listProps).not.toContain("secret");
      const request = resolveSchema(doc, { $ref: "#/components/schemas/CreateWebhookRequest" });
      expect(request.properties!.events.items!.enum).toEqual([...WEBHOOK_EVENTS]);
    });

  describe("forme des réponses factures et temps, limites documentées", () => {
    const spec = (): ShapeDoc => readSpec() as unknown as ShapeDoc;
    const operation = (route: string, method: string): string =>
      JSON.stringify((readSpec().paths as Record<string, Record<string, unknown>>)[route][method]);

    it("factures : liste et détail", async () => {
      const list = await probe("GET", "/api/v1/invoices", "/api/v1/invoices", 200);
      const detail = await probe("GET", "/api/v1/invoices/{id}", `/api/v1/invoices/${invoiceId}`, 200);
      expect(list.items.length).toBeGreaterThan(0);
      expect([...list.failures, ...detail.failures]).toEqual([]);
    });

    it("temps : liste et saisie, sans taux horaire", async () => {
      const list = await probe("GET", "/api/v1/time-entries", "/api/v1/time-entries", 200);
      const created = await probe("POST", "/api/v1/time-entries", "/api/v1/time-entries", 201, {
        projectId,
        date: "2026-04-07",
        durationMinutes: 45,
        description: "saisie par la sonde",
      });
      expect(list.items.length).toBeGreaterThan(0);
      expect([...list.failures, ...created.failures]).toEqual([]);
      expect([...list.items, ...created.items].some((item) => "hourlyRate" in item)).toBe(false);
      // La spec décrit date comme un date-time (minuit UTC du jour), pas comme une date seule.
      expect([...list.items, ...created.items].every((item) => /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(String(item.date)))).toBe(true);
    });

    it("ni transmission, ni les cinq champs réservés au web, ni taux horaire dans les schémas", () => {
      const keys = (route: string, method: string, status: number): string[] =>
        Object.keys(documentedItemSchema(spec(), route, method, status).properties ?? {});
      expect(keys("/api/v1/invoices", "GET", 200)).not.toContain("transmission");
      for (const hidden of ["transmissionRulesApply", "dueDateRequired", "publicRoutingMode", "refundPlan", "creditNoteRefund"]) {
        expect(keys("/api/v1/invoices/{id}", "GET", 200)).not.toContain(hidden);
      }
      expect(keys("/api/v1/time-entries", "GET", 200)).not.toContain("hourlyRate");
      expect(keys("/api/v1/time-entries", "POST", 201)).not.toContain("hourlyRate");
      expect(keys("/api/v1/projects", "GET", 200)).not.toContain("hourlyRate");
    });

    it("la liste du temps documente le plafond de 1000 lignes sur meta.total", () => {
      expect(operation("/api/v1/time-entries", "get")).toMatch(/capped at 1000 entries[^"]*meta\.total/);
    });

    it("les cas 403 du créateur de la clé sont documentés sur les factures, le temps et le PATCH de deal", () => {
      for (const [route, method] of [
        ["/api/v1/invoices", "get"],
        ["/api/v1/invoices/{id}", "get"],
        ["/api/v1/time-entries", "get"],
        ["/api/v1/time-entries", "post"],
        ["/api/v1/deals/{id}", "patch"],
      ]) {
        expect(operation(route, method), `${method} ${route}`).toContain("api.v1.creator_not_member");
      }
      for (const [route, method] of [
        ["/api/v1/time-entries", "post"],
        ["/api/v1/deals/{id}", "patch"],
      ]) {
        expect(operation(route, method), `${method} ${route}`).toContain("api.v1.viewer_creator");
      }
      for (const [route, method] of [
        ["/api/v1/time-entries", "post"],
        ["/api/v1/deals/{id}", "patch"],
      ]) {
        expect(operation(route, method), `${method} ${route}`).toContain("api.v1.legacy_key_no_user");
      }
    });

    it("les bornes documentées sont celles du code", () => {
      type Parameter = { name: string; schema: Record<string, unknown> };
      const paths = readSpec().paths as Record<string, Record<string, { parameters?: Parameter[] }>>;
      const byName = (route: string, name: string): Record<string, unknown> =>
        (paths[route].get.parameters ?? []).find((parameter) => parameter.name === name)!.schema;
      const shared = (readSpec() as unknown as { components: { parameters: Record<string, Parameter> } }).components.parameters;
      expect(shared.Limit.schema).toMatchObject({ minimum: 1, maximum: 100 });
      expect(shared.Page.schema).toMatchObject({ minimum: 1, maximum: 100000 });
      expect(byName("/api/v1/contacts", "q")).toMatchObject({ maxLength: 200, pattern: "^[^\\u0000]*$" });
      expect(byName("/api/v1/invoices", "overdueOnly")).toMatchObject({ enum: ["true", "false"] });
      expect(byName("/api/v1/invoices", "projectId")).toMatchObject({ format: "uuid" });
      expect(byName("/api/v1/time-entries", "userId")).toMatchObject({ maxLength: 64 });
      expect(byName("/api/v1/time-entries", "status")).toMatchObject({ enum: ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED"] });
      expect(byName("/api/v1/time-entries", "from")).toMatchObject({ format: "date" });
      expect(byName("/api/v1/time-entries", "to")).toMatchObject({ format: "date" });
    });

    it("la création de webhook documente les horodatages en millisecondes", () => {
      expect(operation("/api/v1/webhooks", "post")).toContain("Unix time in milliseconds");
    });
  });
  });
});
