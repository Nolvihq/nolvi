import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import type { TestApp } from "../test-helpers/time-fixtures";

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

describe("parité des routes Nest et de la spec OpenAPI (Postgres réel)", () => {
  let app: TestApp;
  let nest: string[];

  beforeAll(async () => {
    app = await bootTestApp();
    nest = nestV1Routes(app._nestApp);
  });

  afterAll(async () => {
    await app?.stop();
  });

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
