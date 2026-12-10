import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Règles de structure de la spec OpenAPI publique (INT-05) : lecture de fichiers et de git seulement, aucun Docker
// ni base. La parité route par route avec le code est un autre test (plan 02.1-08) ; ici on garde la forme.
//
// Chaque règle est une petite fonction pure, essayée d'abord sur un contre-exemple en mémoire : sur un document
// d'une seule route, une règle vide passerait sans que personne le voie.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_FILE = "docs/api/openapi.v1.json";
const SPEC_ROUTE = "/api/v1/openapi.json";
const WEBHOOKS_PREFIX = "/api/v1/webhooks";
const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;
const SUCCESS_ENVELOPES = ["#/components/schemas/SuccessEnvelope", "#/components/schemas/PaginatedEnvelope"];
const UNAUTHORIZED_REF = "#/components/responses/Unauthorized";
const FRENCH_ACCENT = /[éèàùçêâîôû]/i;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Operation {
  operationId?: string;
  summary?: string;
  description?: string;
  security?: Array<Record<string, string[]>>;
  responses?: Record<string, { content?: Record<string, { schema?: Json }> } & Record<string, Json>>;
}
interface Doc {
  openapi?: string;
  security?: Array<Record<string, string[]>>;
  paths?: Record<string, Record<string, Operation>>;
  components?: Record<string, Json>;
  [key: string]: Json | Record<string, Record<string, Operation>> | undefined;
}
interface Found {
  path: string;
  method: string;
  op: Operation;
}

export function operationsOf(doc: Doc): Found[] {
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    HTTP_METHODS.filter((method) => item[method]).map((method) => ({ path, method, op: item[method] })),
  );
}

function isSpecOperation(found: Found): boolean {
  return found.path === SPEC_ROUTE && found.method === "get";
}

function describeOp(found: Found): string {
  return `${found.method.toUpperCase()} ${found.path}`;
}

// Sécurité effective : celle de l'opération, sinon celle de la racine.
function effectiveSecurity(doc: Doc, op: Operation): Array<Record<string, string[]>> {
  return op.security ?? doc.security ?? [];
}

export function operationsWithoutBearer(doc: Doc): string[] {
  return operationsOf(doc)
    .filter((found) => {
      const security = effectiveSecurity(doc, found.op);
      if (isSpecOperation(found)) return JSON.stringify(found.op.security) !== "[]";
      return !security.some((requirement) => "bearerAuth" in requirement);
    })
    .map(describeOp);
}

export function operationsWithoutUnauthorized(doc: Doc): string[] {
  return operationsOf(doc)
    .filter((found) => !isSpecOperation(found))
    .filter((found) => {
      const response = found.op.responses?.["401"] as { $ref?: string } | undefined;
      return response?.$ref !== UNAUTHORIZED_REF;
    })
    .map(describeOp);
}

export function duplicateOperationIds(doc: Doc): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { op } of operationsOf(doc)) {
    if (!op.operationId) continue;
    if (seen.has(op.operationId)) duplicates.add(op.operationId);
    seen.add(op.operationId);
  }
  return [...duplicates];
}

// Succès 2xx application/json : l'enveloppe { success, data, error, meta } décrite par un allOf dont le premier
// élément est l'enveloppe commune. Les routes webhook gardent leurs réponses brutes, la spec elle-même aussi.
export function nonEnvelopeSuccesses(doc: Doc): string[] {
  const offenders: string[] = [];
  for (const found of operationsOf(doc)) {
    if (isSpecOperation(found) || found.path.startsWith(WEBHOOKS_PREFIX)) continue;
    for (const [status, response] of Object.entries(found.op.responses ?? {})) {
      if (!/^2\d\d$/.test(status)) continue;
      const schema = response.content?.["application/json"]?.schema as { allOf?: Array<{ $ref?: string }> } | undefined;
      if (!schema) continue;
      const first = schema.allOf?.[0]?.$ref;
      if (!first || !SUCCESS_ENVELOPES.includes(first)) offenders.push(`${describeOp(found)} ${status}`);
    }
  }
  return offenders;
}

function collectRefs(node: Json | undefined, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") refs.push(value);
      else collectRefs(value, refs);
    }
  }
  return refs;
}

function resolvesInComponents(doc: Doc, ref: string): boolean {
  if (!ref.startsWith("#/components/")) return false;
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    if (!node || typeof node !== "object" || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return true;
}

export function danglingRefs(doc: Doc): string[] {
  return collectRefs(doc as Json).filter((ref) => !resolvesInComponents(doc, ref));
}

export function colonPaths(doc: Doc): string[] {
  return Object.keys(doc.paths ?? {}).filter((path) => /:\w/.test(path));
}

function collectTexts(node: Json | undefined, texts: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectTexts(item, texts);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if ((key === "summary" || key === "description") && typeof value === "string") texts.push(value);
      else collectTexts(value, texts);
    }
  }
  return texts;
}

export function frenchTexts(doc: Doc): string[] {
  return collectTexts(doc as Json).filter((text) => FRENCH_ACCENT.test(text));
}

// .dockerignore : la ligne d'exception doit venir APRÈS toute exclusion de docs, sinon elle est sans effet.
export function dockerignoreKeepsSpec(content: string): boolean {
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  const exception = lines.indexOf(`!${SPEC_FILE}`);
  const exclusions = lines.map((line, index) => (/^docs(\/.*)?$/.test(line) ? index : -1)).filter((index) => index >= 0);
  if (exception < 0 || exclusions.length === 0) return false;
  return exception > Math.max(...exclusions);
}

const bearerScheme = { type: "http", scheme: "bearer" };

// Document minimal valide : sert de base aux contre-exemples.
function validDoc(): Doc {
  return {
    openapi: "3.1.0",
    security: [{ bearerAuth: [] }],
    paths: {
      [SPEC_ROUTE]: { get: { operationId: "getOpenApiDocument", security: [], responses: { "200": { description: "ok" } } } },
      "/api/v1/things/{id}": {
        get: {
          operationId: "getThing",
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { allOf: [{ $ref: SUCCESS_ENVELOPES[0] }] } } },
            },
            "401": { $ref: UNAUTHORIZED_REF },
          },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: bearerScheme },
      schemas: { SuccessEnvelope: { type: "object" }, PaginatedEnvelope: { type: "object" } },
      responses: { Unauthorized: { description: "no" } },
    },
  };
}

function withThing(mutate: (op: Operation) => void): Doc {
  const doc = JSON.parse(JSON.stringify(validDoc())) as Doc;
  mutate(doc.paths!["/api/v1/things/{id}"].get);
  return doc;
}

describe("règles de la spec OpenAPI sur des contre-exemples en mémoire", () => {
  it("le document minimal valide ne déclenche aucune règle", () => {
    const doc = validDoc();
    expect(operationsWithoutBearer(doc)).toEqual([]);
    expect(operationsWithoutUnauthorized(doc)).toEqual([]);
    expect(nonEnvelopeSuccesses(doc)).toEqual([]);
    expect(danglingRefs(doc)).toEqual([]);
    expect(duplicateOperationIds(doc)).toEqual([]);
    expect(colonPaths(doc)).toEqual([]);
    expect(frenchTexts(doc)).toEqual([]);
  });

  it("une opération sans Bearer est détectée", () => {
    const doc = withThing((op) => {
      op.security = [];
    });
    expect(operationsWithoutBearer(doc)).toEqual(["GET /api/v1/things/{id}"]);
  });

  it("la spec elle-même doit déclarer security []", () => {
    const doc = validDoc();
    delete doc.paths![SPEC_ROUTE].get.security;
    expect(operationsWithoutBearer(doc)).toEqual([`GET ${SPEC_ROUTE}`]);
  });

  it("une opération sans réponse 401 partagée est détectée", () => {
    const doc = withThing((op) => {
      delete op.responses!["401"];
    });
    expect(operationsWithoutUnauthorized(doc)).toEqual(["GET /api/v1/things/{id}"]);
  });

  it("un succès hors enveloppe est détecté, un webhook est exempté", () => {
    const doc = withThing((op) => {
      op.responses!["200"] = { content: { "application/json": { schema: { type: "object" } } } };
    });
    expect(nonEnvelopeSuccesses(doc)).toEqual(["GET /api/v1/things/{id} 200"]);
    const webhook = JSON.parse(JSON.stringify(doc)) as Doc;
    webhook.paths![`${WEBHOOKS_PREFIX}/{id}`] = webhook.paths!["/api/v1/things/{id}"];
    delete webhook.paths!["/api/v1/things/{id}"];
    expect(nonEnvelopeSuccesses(webhook)).toEqual([]);
  });

  it("un $ref qui ne se résout pas est détecté", () => {
    const doc = withThing((op) => {
      op.responses!["404"] = { $ref: "#/components/responses/Absent" };
    });
    expect(danglingRefs(doc)).toEqual(["#/components/responses/Absent"]);
  });

  it("un operationId répété est détecté", () => {
    const doc = withThing((op) => {
      op.operationId = "getOpenApiDocument";
    });
    expect(duplicateOperationIds(doc)).toEqual(["getOpenApiDocument"]);
  });

  it("un chemin en :param est détecté", () => {
    const doc = validDoc();
    doc.paths!["/api/v1/things/:id"] = doc.paths!["/api/v1/things/{id}"];
    expect(colonPaths(doc)).toEqual(["/api/v1/things/:id"]);
  });

  it("un texte en français accentué est détecté", () => {
    const doc = withThing((op) => {
      op.summary = "Récupérer une chose";
    });
    expect(frenchTexts(doc)).toEqual(["Récupérer une chose"]);
  });

  it("la garde .dockerignore exige l'exception après l'exclusion de docs", () => {
    expect(dockerignoreKeepsSpec(`docs\n!${SPEC_FILE}\n`)).toBe(true);
    expect(dockerignoreKeepsSpec(`!${SPEC_FILE}\ndocs\n`)).toBe(false);
    expect(dockerignoreKeepsSpec("docs\n")).toBe(false);
    expect(dockerignoreKeepsSpec(`docs/*\n!docs/api\ndocs/api/*\n!${SPEC_FILE}\n`)).toBe(true);
  });
});

describe("docs/api/openapi.v1.json", () => {
  const doc = JSON.parse(readFileSync(resolve(ROOT, SPEC_FILE), "utf8")) as Doc;

  it("est en OpenAPI 3.1 avec un schéma Bearer http", () => {
    expect(doc.openapi).toMatch(/^3\.1\./);
    const schemes = (doc.components as { securitySchemes: Record<string, Record<string, string>> }).securitySchemes;
    expect(schemes.bearerAuth).toMatchObject(bearerScheme);
  });

  it("décrit la route de la spec avec security []", () => {
    expect(doc.paths?.[SPEC_ROUTE]?.get?.security).toEqual([]);
  });

  it("a un operationId unique par opération", () => {
    expect(duplicateOperationIds(doc)).toEqual([]);
    expect(operationsOf(doc).every(({ op }) => typeof op.operationId === "string")).toBe(true);
  });

  it("exige Bearer et la réponse 401 partagée sur chaque opération hors spec", () => {
    expect(operationsWithoutBearer(doc)).toEqual([]);
    expect(operationsWithoutUnauthorized(doc)).toEqual([]);
  });

  it("décrit l'enveloppe sur chaque succès JSON hors webhooks", () => {
    expect(nonEnvelopeSuccesses(doc)).toEqual([]);
  });

  it("n'a aucun $ref qui ne se résout pas, aucun chemin en :param, aucun texte français", () => {
    expect(danglingRefs(doc)).toEqual([]);
    expect(colonPaths(doc)).toEqual([]);
    expect(frenchTexts(doc)).toEqual([]);
  });

  it("est suivi par git", () => {
    const tracked = execFileSync("git", ["ls-files", "--", SPEC_FILE], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(tracked).toBe(SPEC_FILE);
  });

  it("reste dans le contexte de build Docker (.dockerignore)", () => {
    expect(dockerignoreKeepsSpec(readFileSync(resolve(ROOT, ".dockerignore"), "utf8"))).toBe(true);
  });
});
